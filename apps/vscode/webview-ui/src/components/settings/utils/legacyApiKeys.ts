import type { ApiConfiguration } from "@shared/api"

/**
 * Legacy secret slot for each provider in the `ApiConfiguration` pushed to the
 * webview. Mirrors the host-side mapping in
 * `apps/vscode/src/sdk/model-catalog/effective-config.ts` (`apiKeyFields`).
 *
 * Provider secrets live in two stores that can diverge (legacy
 * `secrets.json` slots vs SDK `providers.json` settings). The settings form
 * masks keys using the redacted `apiKeyLength` from the provider-config RPC,
 * which merges both stores — but that read is asynchronous and can fail after
 * a window reload. This map lets the form fall back to the legacy slot length
 * already present in the pushed webview state, so a stored key never renders
 * as an empty field while (or because) the config read is unavailable.
 */
const LEGACY_API_KEY_FIELDS: Partial<Record<string, keyof ApiConfiguration>> = {
	anthropic: "apiKey",
	openrouter: "openRouterApiKey",
	openai: "openAiApiKey",
	"openai-native": "openAiNativeApiKey",
	"openai-codex": "openAiNativeApiKey",
	bedrock: "awsBedrockApiKey",
	gemini: "geminiApiKey",
	deepseek: "deepSeekApiKey",
	ollama: "ollamaApiKey",
	requesty: "requestyApiKey",
	together: "togetherApiKey",
	fireworks: "fireworksApiKey",
	qwen: "qwenApiKey",
	"qwen-code": "qwenApiKey",
	doubao: "doubaoApiKey",
	mistral: "mistralApiKey",
	litellm: "liteLlmApiKey",
	asksage: "asksageApiKey",
	xai: "xaiApiKey",
	moonshot: "moonshotApiKey",
	zai: "zaiApiKey",
	huggingface: "huggingFaceApiKey",
	nebius: "nebiusApiKey",
	sambanova: "sambanovaApiKey",
	cerebras: "cerebrasApiKey",
	groq: "groqApiKey",
	baseten: "basetenApiKey",
	"huawei-cloud-maas": "huaweiCloudMaasApiKey",
	dify: "difyApiKey",
	minimax: "minimaxApiKey",
	hicap: "hicapApiKey",
	aihubmix: "aihubmixApiKey",
	nousresearch: "nousResearchApiKey",
	nousResearch: "nousResearchApiKey",
	"vercel-ai-gateway": "vercelAiGatewayApiKey",
	wandb: "wandbApiKey",
	oca: "ocaApiKey",
	cline: "clineApiKey",
}

/**
 * Length of the provider's API key in the legacy webview state, or 0 when the
 * provider has no legacy slot or the slot is empty. Only the length is
 * exposed so callers can build a mask without handling the plaintext secret.
 */
export function getLegacyApiKeyLength(apiConfiguration: ApiConfiguration | undefined, providerId: string | undefined): number {
	if (!providerId) {
		return 0
	}
	const field = LEGACY_API_KEY_FIELDS[providerId]
	const value = field ? apiConfiguration?.[field] : undefined
	return typeof value === "string" ? value.length : 0
}
