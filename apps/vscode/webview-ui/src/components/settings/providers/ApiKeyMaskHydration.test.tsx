import type { ProviderConfigResponse } from "@shared/proto/cline/models"
import { fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useProviderConfig } from "@/hooks/useProviderConfig"
import { AnthropicProvider } from "./AnthropicProvider"
import { OpenAINativeProvider } from "./OpenAINative"

// Regression coverage for the "stored key renders as an empty field after a
// window reload" hydration split: provider secrets live in two stores (the
// legacy secrets.json slots pushed to the webview as `apiConfiguration`, and
// the SDK providers.json settings surfaced through the provider-config RPC as
// a redacted `apiKeyLength`). A persisted key must render as a mask whichever
// store backs it — and while the async provider-config read is still pending.

const providerConfig = (config: Partial<ProviderConfigResponse>): ProviderConfigResponse => config as ProviderConfigResponse

const mocks = vi.hoisted(() => ({
	useExtensionState: vi.fn(),
	useProviderConfig: vi.fn(),
	write: vi.fn(),
	commitSelection: vi.fn(),
	handleModeFieldChange: vi.fn(),
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: mocks.useExtensionState,
}))

vi.mock("@/hooks/useProviderConfig", () => ({
	useProviderConfig: mocks.useProviderConfig,
}))

vi.mock("@/hooks/useStaticProviderSelection", () => ({
	useStaticProviderSelection: () => ({
		models: {},
		defaultModelId: "",
		selectedModelId: "",
		selectedModelInfo: { supportsPromptCache: false },
		hideUsageCost: false,
	}),
}))

vi.mock("@/hooks/useProviderModelSelection", () => ({
	useProviderModelSelection: () => ({
		selectedModelId: "",
		selectedModelInfo: { supportsPromptCache: false },
		commitModelSelection: vi.fn(),
	}),
}))

vi.mock("../utils/useApiConfigurationHandlers", () => ({
	useApiConfigurationHandlers: () => ({
		handleFieldChange: vi.fn(),
		handleModeFieldChange: mocks.handleModeFieldChange,
	}),
}))

vi.mock("@/components/ui/tooltip", () => ({
	Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
	TooltipContent: () => null,
	TooltipTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

// Render the toolkit web components as native elements so the real
// ApiKeyField's value/focus/input behavior is observable in jsdom.
vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeTextField: ({
		children,
		value,
		placeholder,
		onInput,
		onBlur,
		onFocus,
	}: {
		children?: ReactNode
		value?: string
		placeholder?: string
		onInput?: (e: unknown) => void
		onBlur?: () => void
		onFocus?: () => void
	}) => (
		<label>
			{children}
			<input onBlur={onBlur} onFocus={onFocus} onInput={onInput} placeholder={placeholder} value={value} readOnly />
		</label>
	),
	VSCodeCheckbox: ({ children }: { children?: ReactNode }) => <label>{children}</label>,
	VSCodeLink: ({ children }: { children?: ReactNode }) => <a href="#link">{children}</a>,
}))

function mockProviderConfig(config: ProviderConfigResponse | undefined) {
	mocks.useProviderConfig.mockReturnValue({
		config,
		write: mocks.write,
		commitSelection: mocks.commitSelection,
	})
}

function apiKeyInput(providerName: string): HTMLInputElement {
	return screen.getByLabelText(`${providerName} API Key`) as HTMLInputElement
}

describe("API key mask hydration after reload", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.write.mockResolvedValue(undefined)
		mocks.useExtensionState.mockReturnValue({ apiConfiguration: {}, remoteConfigSettings: undefined })
	})

	describe("AnthropicProvider (renders from the provider-config mask)", () => {
		it.each(["plan", "act"] as const)("shows the stored key as a mask on the %s tab", (mode) => {
			mockProviderConfig(providerConfig({ providerId: "anthropic", apiKeyLength: 21 }))

			render(<AnthropicProvider currentMode={mode} showModelOptions={false} />)

			expect(apiKeyInput("Anthropic")).toHaveValue("•".repeat(21))
		})

		it.each(["plan", "act"] as const)(
			"falls back to the legacy secret slot while the provider-config read is pending (%s tab)",
			(mode) => {
				mockProviderConfig(undefined)
				mocks.useExtensionState.mockReturnValue({
					apiConfiguration: { apiKey: "sk-ant-test1234567890" },
					remoteConfigSettings: undefined,
				})

				render(<AnthropicProvider currentMode={mode} showModelOptions={false} />)

				expect(apiKeyInput("Anthropic")).toHaveValue("•".repeat("sk-ant-test1234567890".length))
			},
		)

		it("never writes an empty key while the provider config is pending", async () => {
			mockProviderConfig(undefined)

			render(<AnthropicProvider currentMode="plan" showModelOptions={false} />)

			await new Promise((resolve) => setTimeout(resolve, 200))
			expect(mocks.write).not.toHaveBeenCalled()
		})

		it("re-entering a key over the stored mask writes only the new key", async () => {
			mockProviderConfig(providerConfig({ providerId: "anthropic", apiKeyLength: 10 }))

			render(<AnthropicProvider currentMode="plan" showModelOptions={false} />)

			fireEvent.input(apiKeyInput("Anthropic"), { target: { value: "sk-ant-replacement" } })

			await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledWith({ apiKey: "sk-ant-replacement" }))
			expect(mocks.write).toHaveBeenCalledTimes(1)
		})
	})

	describe("OpenAINativeProvider (previously rendered the legacy slot only)", () => {
		it.each(["plan", "act"] as const)(
			"shows a key stored only in providers.json as a mask on the %s tab",
			(mode) => {
				// The reproduced bug: key persisted in providers.json (requests
				// succeed with it) but absent from the legacy webview state.
				mockProviderConfig(providerConfig({ providerId: "openai-native", apiKeyLength: 30 }))

				render(<OpenAINativeProvider currentMode={mode} showModelOptions={false} />)

				expect(apiKeyInput("OpenAI")).toHaveValue("•".repeat(30))
			},
		)

		it.each(["plan", "act"] as const)(
			"shows a key stored only in the legacy slot as a mask while config is pending (%s tab)",
			(mode) => {
				mockProviderConfig(undefined)
				mocks.useExtensionState.mockReturnValue({
					apiConfiguration: { openAiNativeApiKey: "sk-openai-native-legacy-222222" },
					remoteConfigSettings: undefined,
				})

				render(<OpenAINativeProvider currentMode={mode} showModelOptions={false} />)

				expect(apiKeyInput("OpenAI")).toHaveValue("•".repeat("sk-openai-native-legacy-222222".length))
			},
		)
	})

	it("useProviderConfig is queried for the provider id the settings form renders", () => {
		mockProviderConfig(providerConfig({ providerId: "anthropic", apiKeyLength: 5 }))
		render(<AnthropicProvider currentMode="plan" showModelOptions={false} />)
		expect(useProviderConfig).toHaveBeenCalledWith("anthropic")
	})
})
