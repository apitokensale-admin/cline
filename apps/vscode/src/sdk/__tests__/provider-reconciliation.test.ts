// Tests for the startup reconciliation guard (provider-reconciliation.ts):
// when globalState.json and providers.json disagree about the selected
// provider for a mode, the newest coherent value must win, the resolution must
// be logged, and a provider the user did not select must never be adopted
// silently.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { StateManager } from "@/core/storage/StateManager"
import { createStorageContext } from "@/shared/storage/storage-context"
import { reconcileProviderSelectionsOnStartup } from "../provider-reconciliation"

vi.mock("@/services/logging/distinctId", () => ({
	initializeDistinctId: vi.fn(async () => undefined),
	getDistinctId: vi.fn(() => "test-distinct-id"),
}))

function resetStateManagerSingleton(): void {
	// biome-ignore lint/suspicious/noExplicitAny: test-only singleton reset
	;(StateManager as any).instance = null
}

describe("reconcileProviderSelectionsOnStartup", () => {
	let clineDir: string
	let dataDir: string
	let originalClineDir: string | undefined
	let originalDataDir: string | undefined

	beforeEach(async () => {
		clineDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cline-reconcile-"))
		dataDir = path.join(clineDir, "data")
		await fs.promises.mkdir(path.join(dataDir, "settings"), { recursive: true })
		originalClineDir = process.env.CLINE_DIR
		originalDataDir = process.env.CLINE_DATA_DIR
		process.env.CLINE_DIR = clineDir
		delete process.env.CLINE_DATA_DIR
		resetStateManagerSingleton()
	})

	afterEach(async () => {
		resetStateManagerSingleton()
		if (originalClineDir === undefined) {
			delete process.env.CLINE_DIR
		} else {
			process.env.CLINE_DIR = originalClineDir
		}
		if (originalDataDir !== undefined) {
			process.env.CLINE_DATA_DIR = originalDataDir
		}
		await fs.promises.rm(clineDir, { recursive: true, force: true })
	})

	function writeGlobalState(state: Record<string, unknown>): void {
		fs.writeFileSync(path.join(dataDir, "globalState.json"), JSON.stringify(state, null, 2))
	}

	function writeProvidersFile(file: Record<string, unknown>): void {
		fs.writeFileSync(path.join(dataDir, "settings", "providers.json"), JSON.stringify(file, null, 2))
	}

	function readProvidersFile(): {
		lastUsedProvider?: string
		providers: Record<string, { settings: Record<string, unknown>; tokenSource: string; updatedAt: string }>
	} {
		return JSON.parse(fs.readFileSync(path.join(dataDir, "settings", "providers.json"), "utf-8"))
	}

	async function initStateManager(): Promise<StateManager> {
		await StateManager.initialize(createStorageContext({ clineDir, workspacePath: clineDir }))
		return StateManager.get()
	}

	it("does nothing when the stores agree", async () => {
		writeGlobalState({ planModeApiProvider: "openrouter", actModeApiProvider: "openrouter" })
		writeProvidersFile({
			version: 1,
			lastUsedProvider: "openrouter",
			providers: {
				openrouter: {
					settings: { provider: "openrouter", model: "z-ai/glm-4.6", apiKey: "k" },
					updatedAt: new Date().toISOString(),
					tokenSource: "manual",
				},
			},
		})

		const stateManager = await initStateManager()
		const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)

		expect(actions).toEqual([])
		expect(stateManager.getApiConfiguration().planModeApiProvider).toBe("openrouter")
	})

	it("restores the last-used provider when an unbacked value has a provably stale selection timestamp", async () => {
		const now = Date.now()
		// The mode provider's timestamp predates providers.json activity and its
		// gesture-time entry no longer exists — provably stale, so the last
		// provider the user demonstrably used wins.
		writeGlobalState({
			planModeApiProvider: "openai-codex",
			planModeApiModelId: "gpt-5.4",
			planModeApiProviderSelectedAt: now - 3_600_000,
			actModeApiProvider: "openrouter",
		})
		writeProvidersFile({
			version: 1,
			lastUsedProvider: "openrouter",
			providers: {
				openrouter: {
					settings: { provider: "openrouter", model: "z-ai/glm-4.6", apiKey: "k" },
					updatedAt: new Date(now).toISOString(),
					tokenSource: "manual",
				},
			},
		})

		const stateManager = await initStateManager()
		const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)

		expect(actions).toEqual([
			{
				mode: "plan",
				globalStateProvider: "openai-codex",
				action: "restored-last-used-provider",
				restoredProvider: "openrouter",
			},
		])
		expect(stateManager.getApiConfiguration().planModeApiProvider).toBe("openrouter")
		// The corrective write must itself be crash-safe (write-through).
		const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, "globalState.json"), "utf-8"))
		expect(onDisk.planModeApiProvider).toBe("openrouter")
		// No entry may be manufactured for the unbacked provider.
		expect(readProvidersFile().providers["openai-codex"]).toBeUndefined()
	})

	it("keeps (and logs) an unbacked value with no selection timestamp — it may be an older build's legitimate selection", async () => {
		// State written by a pre-timestamp build is unrankable: reverting could
		// just as easily discard an explicit user selection, so the guard keeps
		// it and logs the disagreement.
		writeGlobalState({
			planModeApiProvider: "mistral",
			actModeApiProvider: "openrouter",
		})
		writeProvidersFile({
			version: 1,
			lastUsedProvider: "openrouter",
			providers: {
				openrouter: {
					settings: { provider: "openrouter", model: "z-ai/glm-4.6", apiKey: "k" },
					updatedAt: new Date().toISOString(),
					tokenSource: "manual",
				},
			},
		})

		const stateManager = await initStateManager()
		const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)

		expect(actions).toEqual([
			{
				mode: "plan",
				globalStateProvider: "mistral",
				action: "kept-global-state-unverified",
			},
		])
		expect(stateManager.getApiConfiguration().planModeApiProvider).toBe("mistral")
	})

	it("keeps the globalState value and heals providers.json when the selection timestamp is newest", async () => {
		const now = Date.now()
		writeGlobalState({
			planModeApiProvider: "mistral",
			planModeApiProviderSelectedAt: now,
		})
		writeProvidersFile({
			version: 1,
			lastUsedProvider: "openrouter",
			providers: {
				openrouter: {
					settings: { provider: "openrouter", model: "z-ai/glm-4.6", apiKey: "k" },
					updatedAt: new Date(now - 60_000).toISOString(),
					tokenSource: "manual",
				},
			},
		})

		const stateManager = await initStateManager()
		const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)

		expect(actions).toEqual([
			{
				mode: "plan",
				globalStateProvider: "mistral",
				action: "kept-newest-global-state",
			},
		])
		expect(stateManager.getApiConfiguration().planModeApiProvider).toBe("mistral")
		const providersFile = readProvidersFile()
		expect(providersFile.providers.mistral).toBeDefined()
		expect(providersFile.providers.mistral.tokenSource).toBe("manual")
		// Healing must not steal lastUsedProvider.
		expect(providersFile.lastUsedProvider).toBe("openrouter")
	})

	it("keeps an unbacked value (logged, unverified) when no coherent alternative exists", async () => {
		writeGlobalState({ actModeApiProvider: "openai-codex" })
		writeProvidersFile({
			version: 1,
			// No lastUsedProvider, and no entry matching the selection.
			providers: {
				gemini: {
					settings: { provider: "gemini", apiKey: "g" },
					updatedAt: new Date().toISOString(),
					tokenSource: "migration",
				},
			},
		})

		const stateManager = await initStateManager()
		const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)

		expect(actions).toEqual([
			{
				mode: "act",
				globalStateProvider: "openai-codex",
				action: "kept-global-state-unverified",
			},
		])
		expect(stateManager.getApiConfiguration().actModeApiProvider).toBe("openai-codex")
	})

	it("skips reconciliation entirely on a fresh install (no providers.json)", async () => {
		writeGlobalState({ planModeApiProvider: "openrouter" })

		const stateManager = await initStateManager()
		const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)

		expect(actions).toEqual([])
	})
})
