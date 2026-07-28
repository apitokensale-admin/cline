// Startup reconciliation guard for the plan/act provider selection.
//
// Three stores can disagree about the selected provider after a crash
// (ENG-2332, qa-fleet-2026-07): globalState.json (per-mode selection),
// settings/providers.json (per-provider settings + lastUsedProvider), and
// secrets.json. Historically nothing reconciled them: a stale or corrupt
// globalState value silently won, and the legacy migration sweep then
// manufactured a matching providers.json entry — making the corruption look
// legitimate ("openai-codex" appearing as the plan provider with a
// tokenSource:"migration" entry the user never created).
//
// This guard runs once at startup, BEFORE any session uses the selection:
// - If the mode's provider in globalState has a providers.json entry, the
//   stores agree — nothing to do.
// - If it has NO entry, the stores disagree. The newest coherent value wins:
//   - When the globalState selection timestamp (stamped by StateManager on
//     every explicit provider change) is newer than every providers.json
//     entry, globalState IS the newest value: keep it and heal providers.json
//     with a tokenSource:"manual" entry.
//   - When the timestamp exists but is OLDER than providers.json activity,
//     the value is provably stale (its gesture-time entry has since been
//     removed/replaced): restore the last provider the user demonstrably used
//     (providers.json lastUsedProvider).
//   - When NO timestamp exists the value cannot be ranked (it may be a
//     legitimate selection written by an older build), so it is kept — but
//     the disagreement is logged loudly every startup until the user commits
//     a selection through the current build.
// - Every disagreement and resolution is LOGGED. A provider the user did not
//   select is never adopted silently, and an explicit selection is never
//   reverted unless a newer coherent value provably exists.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { toLegacyApiProvider } from "@shared/model-catalog/provider-helpers"
import { Logger } from "@shared/services/Logger"
import type { Mode } from "@shared/storage/types"
import type { StateManager } from "@/core/storage/StateManager"
import { resolveDataDir } from "./legacy-state-reader"
import { toSdkProviderId } from "./model-catalog/sdk-provider-id"
import { getProviderSettingsManager } from "./provider-migration"

interface RawProviderEntry {
	updatedAt?: string
	tokenSource?: string
}

interface RawProvidersFile {
	lastUsedProvider?: string
	providers?: Record<string, RawProviderEntry>
}

export interface ProviderReconciliationAction {
	mode: Mode
	globalStateProvider: string
	action: "kept-newest-global-state" | "restored-last-used-provider" | "kept-global-state-unverified"
	restoredProvider?: string
}

function readJsonFile<T>(filePath: string): T | undefined {
	try {
		if (!existsSync(filePath)) {
			return undefined
		}
		const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as unknown
		return parsed && typeof parsed === "object" ? (parsed as T) : undefined
	} catch {
		return undefined
	}
}

function newestEntryTimestamp(providers: Record<string, RawProviderEntry>): number {
	let newest = 0
	for (const entry of Object.values(providers)) {
		const ts = entry.updatedAt ? Date.parse(entry.updatedAt) : Number.NaN
		if (Number.isFinite(ts) && ts > newest) {
			newest = ts
		}
	}
	return newest
}

/**
 * Reconcile the plan/act provider selections in globalState.json against
 * providers.json. Call once at startup, after StateManager initialization and
 * before any session config is built.
 *
 * Returns the corrective actions taken (empty when the stores agree), mainly
 * for tests.
 */
export function reconcileProviderSelectionsOnStartup(
	stateManager: StateManager,
	dataDir?: string,
): ProviderReconciliationAction[] {
	const actions: ProviderReconciliationAction[] = []
	const resolvedDataDir = dataDir ?? resolveDataDir()

	const providersFile = readJsonFile<RawProvidersFile>(join(resolvedDataDir, "settings", "providers.json"))
	if (!providersFile?.providers || Object.keys(providersFile.providers).length === 0) {
		// First run (nothing migrated/configured yet) — nothing to reconcile.
		return actions
	}
	// Only reconcile values the user (or a previous build) actually persisted;
	// in-memory defaults for absent keys must not trigger healing writes.
	const rawGlobalState = readJsonFile<Record<string, unknown>>(join(resolvedDataDir, "globalState.json")) ?? {}

	const providers = providersFile.providers
	const newestProvidersTs = newestEntryTimestamp(providers)

	for (const mode of ["plan", "act"] as Mode[]) {
		const providerKey = `${mode}ModeApiProvider`
		const rawProvider = rawGlobalState[providerKey]
		if (typeof rawProvider !== "string" || !rawProvider.trim()) {
			continue
		}
		const globalStateProvider = rawProvider.trim()
		const sdkProviderId = toSdkProviderId(globalStateProvider)
		if (providers[sdkProviderId]) {
			continue // Stores agree.
		}

		const selectedAtRaw = rawGlobalState[`${providerKey}SelectedAt`]
		const selectedAt = typeof selectedAtRaw === "number" && Number.isFinite(selectedAtRaw) ? selectedAtRaw : undefined

		if (selectedAt !== undefined && selectedAt >= newestProvidersTs) {
			// globalState holds the newest value — it was explicitly selected
			// after every providers.json write. Keep it and heal the missing
			// entry so the stores agree going forward.
			try {
				getProviderSettingsManager(resolvedDataDir).saveProviderSettings(
					{ provider: sdkProviderId },
					{ setLastUsed: false, tokenSource: "manual" },
				)
			} catch (error) {
				Logger.warn(`[ProviderReconciliation] Failed to heal providers.json entry for '${sdkProviderId}':`, error)
			}
			Logger.warn(
				`[ProviderReconciliation] ${mode} mode provider '${globalStateProvider}' (selected at ${new Date(selectedAt).toISOString()}) had no providers.json entry; kept the globalState selection (newest) and created the entry.`,
			)
			actions.push({ mode, globalStateProvider, action: "kept-newest-global-state" })
			continue
		}

		const lastUsed = providersFile.lastUsedProvider
		const lastUsedEntry = lastUsed ? providers[lastUsed] : undefined
		if (selectedAt !== undefined && lastUsed && lastUsedEntry) {
			// The selection timestamp exists but is older than providers.json
			// activity: the value is provably stale (a current-build selection
			// would have created its entry at gesture time). Restore the last
			// provider the user demonstrably used instead of silently adopting
			// an unbacked value.
			const restoredProvider = toLegacyApiProvider(lastUsed)
			Logger.error(
				`[ProviderReconciliation] Store disagreement for ${mode} mode: globalState says '${globalStateProvider}' (selected at ${new Date(selectedAt).toISOString()}) but providers.json has no such entry and newer coherent state exists ('${lastUsed}', updatedAt ${lastUsedEntry.updatedAt ?? "unknown"}). Restoring '${restoredProvider}'.`,
			)
			stateManager.setGlobalState(providerKey as "planModeApiProvider" | "actModeApiProvider", restoredProvider)
			actions.push({ mode, globalStateProvider, action: "restored-last-used-provider", restoredProvider })
			continue
		}

		// No timestamp (state written by an older build) or no coherent
		// alternative: the value cannot be ranked against providers.json, so
		// keep it — reverting could just as easily discard a legitimate
		// selection. Log the disagreement loudly instead.
		Logger.warn(
			`[ProviderReconciliation] ${mode} mode provider '${globalStateProvider}' has no providers.json entry and cannot be verified (no selection timestamp${lastUsed ? `; last used provider is '${lastUsed}'` : ""}); keeping it. If this provider was not explicitly selected, re-select the intended provider in settings.`,
		)
		actions.push({ mode, globalStateProvider, action: "kept-global-state-unverified" })
	}

	return actions
}
