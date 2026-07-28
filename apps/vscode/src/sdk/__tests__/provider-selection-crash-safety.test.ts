// Crash-safety tests for the plan/act provider selection persistence path
// (ENG-2332 / qa-fleet-2026-07): a window crash (e.g. the code-133 renderer
// crash on "Developer: Reload Window") must never lose or corrupt an explicit
// provider selection, and the three stores (globalState.json, providers.json,
// secrets.json) must never silently disagree.

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { StateManager } from "@/core/storage/StateManager"
import { createStorageContext } from "@/shared/storage/storage-context"

vi.mock("@/services/logging/distinctId", () => ({
	initializeDistinctId: vi.fn(async () => undefined),
	getDistinctId: vi.fn(() => "test-distinct-id"),
}))

const PROJECT_ROOT = path.resolve(__dirname, "..", "..", "..")

function globalStatePath(clineDir: string): string {
	return path.join(clineDir, "data", "globalState.json")
}

function readGlobalStateFile(clineDir: string): Record<string, unknown> {
	return JSON.parse(fs.readFileSync(globalStatePath(clineDir), "utf-8"))
}

/**
 * Reset the StateManager singleton so a fresh instance can be initialized from
 * disk — simulates the state a brand-new extension host (post reload/crash)
 * starts from.
 */
function resetStateManagerSingleton(): void {
	// biome-ignore lint/suspicious/noExplicitAny: test-only singleton reset
	;(StateManager as any).instance = null
}

describe("provider selection crash safety", () => {
	let clineDir: string
	let originalClineDir: string | undefined
	let originalDataDir: string | undefined

	beforeEach(async () => {
		clineDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cline-crash-safety-"))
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

	async function initStateManager(): Promise<StateManager> {
		const storage = createStorageContext({ clineDir, workspacePath: clineDir })
		await StateManager.initialize(storage)
		return StateManager.get()
	}

	it("persists provider selection write-through (no debounce window)", async () => {
		const stateManager = await initStateManager()

		// Use a provider that differs from DEFAULT_API_PROVIDER ("openrouter"):
		// only actual changes are treated as critical selection writes.
		stateManager.setGlobalState("planModeApiProvider", "anthropic")

		// Read the file immediately — no flush, no debounce wait. A crash at
		// this exact moment must not lose the selection.
		const onDisk = readGlobalStateFile(clineDir)
		expect(onDisk.planModeApiProvider).toBe("anthropic")
		expect(typeof onDisk.planModeApiProviderSelectedAt).toBe("number")
	})

	it("persists batched provider+model selection write-through", async () => {
		const stateManager = await initStateManager()

		stateManager.setGlobalStateBatch({
			planModeApiProvider: "mistral",
			planModeApiModelId: "mistral-large-latest",
			actModeApiProvider: "anthropic",
			actModeApiModelId: "claude-sonnet-4-6",
		})

		const onDisk = readGlobalStateFile(clineDir)
		expect(onDisk.planModeApiProvider).toBe("mistral")
		expect(onDisk.planModeApiModelId).toBe("mistral-large-latest")
		expect(onDisk.actModeApiProvider).toBe("anthropic")
		expect(onDisk.actModeApiModelId).toBe("claude-sonnet-4-6")
		expect(typeof onDisk.planModeApiProviderSelectedAt).toBe("number")
		expect(typeof onDisk.actModeApiProviderSelectedAt).toBe("number")
	})

	it("keeps non-critical keys debounced", async () => {
		const stateManager = await initStateManager()

		stateManager.setGlobalState("lastShownAnnouncementId", "test-announcement")

		const exists = fs.existsSync(globalStatePath(clineDir))
		const onDisk = exists ? readGlobalStateFile(clineDir) : {}
		expect(onDisk.lastShownAnnouncementId).toBeUndefined()

		await stateManager.flushPendingState()
		expect(readGlobalStateFile(clineDir).lastShownAnnouncementId).toBe("test-announcement")
	})

	it(
		"survives kill -9 mid-selection-write with intact, coherent state",
		async () => {
			// (120s timeout via the trailing argument: repeated child spawns.)
			const expectedProviders = new Set(["openrouter", "anthropic", "mistral"])
			const helperPath = path.join(__dirname, "helpers", "selection-write-loop.ts")

			for (let attempt = 0; attempt < 3; attempt++) {
				const childDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cline-kill9-"))
				try {
					// Spawn with bun explicitly: the helper is TypeScript and this
					// suite runs under both `bun test` and vitest (node).
					const child = spawn("bun", [helperPath, childDir], {
						cwd: PROJECT_ROOT,
						stdio: ["ignore", "pipe", "pipe"],
					})

					// Wait until the child confirms it is inside the write loop,
					// then let it race for a random slice before SIGKILL.
					await new Promise<void>((resolve, reject) => {
						const timer = setTimeout(() => reject(new Error("child never started writing")), 30000)
						child.stdout.on("data", (chunk: Buffer) => {
							if (chunk.toString().includes("WRITING")) {
								clearTimeout(timer)
								resolve()
							}
						})
						child.on("exit", (code) => {
							clearTimeout(timer)
							reject(new Error(`child exited early with code ${code}`))
						})
					})
					await new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 150))
					child.kill("SIGKILL")
					await new Promise<void>((resolve) => child.on("exit", () => resolve()))

					// The file must be valid JSON (temp-file + rename means a torn
					// write is impossible) and hold one of the values the child
					// actually wrote — never a partial or foreign value.
					const raw = fs.readFileSync(globalStatePath(childDir), "utf-8")
					const parsed = JSON.parse(raw) as Record<string, unknown>
					expect(expectedProviders.has(parsed.planModeApiProvider as string)).toBe(true)
					expect(expectedProviders.has(parsed.actModeApiProvider as string)).toBe(true)
					expect(parsed.planModeOpenRouterModelId).toMatch(/^model-\d+$/)
					// Write-through means the plan/act pair from a single batch is
					// never split across writes.
					expect(parsed.planModeApiProvider).toBe(parsed.actModeApiProvider)
				} finally {
					await fs.promises.rm(childDir, { recursive: true, force: true })
				}
			}
		},
		120000,
	)

	it("plan/act provider+model survive 20 reload cycles", async () => {
		// Seed an explicit selection through a real StateManager write.
		let stateManager = await initStateManager()
		stateManager.setGlobalStateBatch({
			planModeApiProvider: "mistral",
			planModeApiModelId: "mistral-large-latest",
			actModeApiProvider: "anthropic",
			actModeApiModelId: "claude-sonnet-4-6",
			planActSeparateModelsSetting: true,
		})

		const dataDir = path.join(clineDir, "data")
		const { ProviderSettingsManager } = await import("@cline/core")
		const { reconcileProviderSelectionsOnStartup } = await import("../provider-reconciliation")

		for (let cycle = 1; cycle <= 20; cycle++) {
			// Simulate the window dying without a clean deactivate: no flush, no
			// teardown — just a fresh extension host reading state from disk.
			resetStateManagerSingleton()
			stateManager = await initStateManager()

			// The legacy migration sweep runs on every ProviderSettingsManager
			// construction; it must not mutate the selection or manufacture
			// entries for it.
			new ProviderSettingsManager({
				filePath: path.join(dataDir, "settings", "providers.json"),
				dataDir,
			})

			// The startup reconciliation guard must find the stores coherent.
			const actions = reconcileProviderSelectionsOnStartup(stateManager, dataDir)
			expect(actions.filter((a) => a.action === "restored-last-used-provider")).toEqual([])

			const config = stateManager.getApiConfiguration()
			expect(config.planModeApiProvider).toBe("mistral")
			expect(config.planModeApiModelId).toBe("mistral-large-latest")
			expect(config.actModeApiProvider).toBe("anthropic")
			expect(config.actModeApiModelId).toBe("claude-sonnet-4-6")
		}
	})
})
