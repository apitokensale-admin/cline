// Keeps providers.json coherent with explicit provider selections made through
// the legacy ApiConfiguration write path (settings webview dropdown, gRPC
// update handlers).
//
// Why this exists (ENG-2332 / qa-fleet-2026-07): the legacy path wrote ONLY to
// globalState.json. The providers.json entry for a newly selected provider was
// manufactured later by the legacy-state migration sweep, which (a) stamped
// user-driven selections with tokenSource:"migration" and (b) could resurrect
// stale/corrupt provider values after a crash. Writing the entry at gesture
// time — BEFORE the globalState write is flushed — keeps the two stores
// ordered and coherent: globalState never references a provider that has no
// providers.json entry.

import type { ApiConfiguration } from "@shared/api"
import { Logger } from "@shared/services/Logger"
import type { Mode } from "@shared/storage/types"
import { resolveApiKey, resolveBaseUrl, resolveModelId } from "./cline-session-factory"
import { toSdkProviderId } from "./model-catalog/sdk-provider-id"
import { getProviderSettingsManager } from "./provider-migration"

const MODES: Mode[] = ["plan", "act"]

/**
 * Mirror explicit provider selections into providers.json.
 *
 * For each mode whose provider changed between `previous` and `next`, ensure
 * providers.json has an entry for the newly selected provider:
 * - New entries are created with tokenSource:"manual" (an explicit user
 *   gesture, not a migration).
 * - Existing entries keep their tokenSource (e.g. "oauth" credentials must not
 *   be relabeled) and their SDK-only fields; only apiKey/model/baseUrl learned
 *   from the current ApiConfiguration are refreshed.
 *
 * Must be called BEFORE the globalState write for the same selection is
 * persisted, so a crash between the two writes leaves globalState pointing at
 * the old provider (stale but coherent) rather than at a provider with no
 * backing entry.
 */
export function syncProviderSelectionToProviderSettings(previous: ApiConfiguration | undefined, next: ApiConfiguration): void {
	for (const mode of MODES) {
		const key = mode === "plan" ? "planModeApiProvider" : "actModeApiProvider"
		const providerId = next[key]
		if (!providerId || previous?.[key] === providerId) {
			continue
		}

		try {
			const sdkProviderId = toSdkProviderId(providerId)
			const manager = getProviderSettingsManager()
			const existingEntry = manager.read().providers[sdkProviderId]

			const apiKey = resolveApiKey(providerId, next)?.trim()
			const model = resolveModelId(providerId, mode, next)?.trim()
			const baseUrl = resolveBaseUrl(providerId, next)?.trim()

			const settings = {
				...(existingEntry?.settings ?? {}),
				provider: sdkProviderId,
				...(apiKey ? { apiKey } : {}),
				...(model ? { model } : {}),
				...(baseUrl ? { baseUrl } : {}),
			}

			manager.saveProviderSettings(settings, {
				setLastUsed: false,
				...(existingEntry ? {} : { tokenSource: "manual" as const }),
			})
			Logger.log(
				`[ProviderSelectionSync] ${mode} provider selection '${providerId}' mirrored to providers.json (${existingEntry ? "updated existing entry" : "created entry, tokenSource=manual"})`,
			)
		} catch (error) {
			// providers.json is the secondary store here; a failed mirror must
			// not block the primary globalState write.
			Logger.warn(`[ProviderSelectionSync] Failed to mirror ${mode} provider '${providerId}' to providers.json:`, error)
		}
	}
}
