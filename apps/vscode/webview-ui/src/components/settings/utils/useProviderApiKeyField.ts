import { useCallback } from "react"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { getSavedApiKeyMask, sanitizeMaskedApiKeyInput } from "./apiKeyMasking"
import { getLegacyApiKeyLength } from "./legacyApiKeys"

interface UseProviderApiKeyFieldOptions {
	apiKeyLength?: number
	canWrite?: boolean
	onApiKeyChange?: (apiKey: string) => void
	/**
	 * Provider id used to look up the legacy secret slot in the pushed webview
	 * state. When the (async, fallible) provider-config read has not supplied
	 * an `apiKeyLength` yet, the legacy slot length keeps a stored key
	 * rendering as a mask instead of an empty field.
	 */
	providerId?: string
	providerName: string
	write: (patch: { apiKey: string }) => Promise<unknown>
}

export function useProviderApiKeyField({
	apiKeyLength,
	canWrite = true,
	onApiKeyChange,
	providerId,
	providerName,
	write,
}: UseProviderApiKeyFieldOptions) {
	const { apiConfiguration } = useExtensionState()
	// Secrets live in two stores (legacy secrets.json slots and SDK
	// providers.json settings). The provider-config response already merges
	// both, but until it arrives — or if it fails/returns 0 while the legacy
	// state still holds a key — fall back to the legacy slot length so a
	// persisted key is never displayed as empty.
	const effectiveApiKeyLength = apiKeyLength || getLegacyApiKeyLength(apiConfiguration, providerId)
	const savedApiKeyMask = getSavedApiKeyMask(effectiveApiKeyLength)
	const hasStoredApiKey = savedApiKeyMask.length > 0

	const handleApiKeyChange = useCallback(
		(value: string) => {
			if (!canWrite) {
				return
			}

			const apiKey = sanitizeMaskedApiKeyInput(value, savedApiKeyMask)

			if (apiKey === undefined) {
				return
			}

			onApiKeyChange?.(apiKey)
			void write({ apiKey }).catch((err) => console.error(`Failed to update ${providerName} API key:`, err))
		},
		[canWrite, onApiKeyChange, providerName, savedApiKeyMask, write],
	)

	return { savedApiKeyMask, hasStoredApiKey, handleApiKeyChange }
}
