import { describe, expect, it } from "vitest"
import { getSavedApiKeyMask, sanitizeMaskedApiKeyInput } from "../apiKeyMasking"

describe("getSavedApiKeyMask", () => {
	it("builds a length-matched mask", () => {
		expect(getSavedApiKeyMask(4)).toBe("••••")
	})

	it("returns an empty mask for missing or invalid lengths", () => {
		expect(getSavedApiKeyMask(undefined)).toBe("")
		expect(getSavedApiKeyMask(0)).toBe("")
		expect(getSavedApiKeyMask(-3)).toBe("")
	})
})

describe("sanitizeMaskedApiKeyInput", () => {
	it("treats unchanged input as a no-op", () => {
		expect(sanitizeMaskedApiKeyInput("••••", "••••")).toBeUndefined()
	})

	it("treats empty input over an empty mask as a no-op instead of clearing the stored key", () => {
		expect(sanitizeMaskedApiKeyInput("", "")).toBeUndefined()
	})

	it("passes through a fully replaced key", () => {
		expect(sanitizeMaskedApiKeyInput("sk-new-key", "••••")).toBe("sk-new-key")
	})

	it("clears a stored key when the user empties the field", () => {
		expect(sanitizeMaskedApiKeyInput("", "••••")).toBe("")
	})

	it("strips mask characters from partial edits", () => {
		expect(sanitizeMaskedApiKeyInput("••••x", "••••")).toBe("x")
	})
})
