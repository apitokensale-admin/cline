// Child process for the kill -9 crash-safety test
// (provider-selection-crash-safety.test.ts).
//
// Tight-loops provider-selection writes through ClineFileStorage — the exact
// synchronous atomic-write path StateManager's write-through persistence uses
// for globalState.json — until the parent SIGKILLs it mid-write. The parent
// then asserts the on-disk globalState.json is never torn: always valid JSON
// holding one of the value sets written here.
//
// (The full StateManager cannot run here: its static import graph reaches the
// `vscode` module, which only exists inside a VS Code extension host or under
// the bun-test preload stubs.)

import path from "node:path"
import { ClineFileStorage } from "@/shared/storage/ClineFileStorage"

const clineDir = process.argv[2]
if (!clineDir) {
	console.error("usage: selection-write-loop.ts <clineDir>")
	process.exit(2)
}

const storage = new ClineFileStorage(path.join(clineDir, "data", "globalState.json"), "GlobalState")

// Tell the parent we are actively writing before it schedules the SIGKILL.
console.log("WRITING")

let i = 0
const PROVIDERS = ["openrouter", "anthropic", "mistral"] as const
for (;;) {
	const provider = PROVIDERS[i % PROVIDERS.length]
	storage.setBatch({
		planModeApiProvider: provider,
		actModeApiProvider: provider,
		planModeOpenRouterModelId: `model-${i}`,
		planModeApiProviderSelectedAt: Date.now(),
	})
	i += 1
	if (i % 25 === 0) {
		// Yield so stdout flushes and signals get delivered.
		await new Promise((resolve) => setImmediate(resolve))
	}
}
