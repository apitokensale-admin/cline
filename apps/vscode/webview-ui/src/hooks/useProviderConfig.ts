import { StringRequest } from "@shared/proto/cline/common"
import {
	type AwsProviderConfig,
	CommitModelSelectionRequest,
	type GcpProviderConfig,
	type ProviderConfigResponse,
	WriteProviderConfigPatch,
	WriteProviderConfigRequest,
} from "@shared/proto/cline/models"
import {
	type ProviderModelOverrides,
	toProtobufModelOverrides as toProtobufProviderModelOverrides,
} from "@shared/proto-conversions/models/modelOverrides"
import { useCallback, useEffect, useState } from "react"
import type { ProviderId } from "@/context/ExtensionStateContext"
import { ModelsServiceClient } from "@/services/grpc-client"

export type ProviderConfigWritePatch = Partial<Omit<WriteProviderConfigPatch, "headers" | "aws" | "gcp">> & {
	headers?: Record<string, string>
	aws?: Partial<AwsProviderConfig>
	gcp?: Partial<GcpProviderConfig>
}

// The overrides domain type and its proto conversions are shared with the
// host; see the tri-state and normalization semantics documented there.
export {
	fromProtobufModelOverrides as fromProtobufProviderModelOverrides,
	toProtobufModelOverrides as toProtobufProviderModelOverrides,
} from "@shared/proto-conversions/models/modelOverrides"
export type { ProviderModelOverrides }

export interface ProviderModelSelection {
	providerId: ProviderId
	modelId: string
	/**
	 * Tri-state: `undefined` preserves the model's stored overrides, an
	 * explicitly empty object clears them, and a non-empty object replaces
	 * them wholesale.
	 */
	overrides?: ProviderModelOverrides
}

function toWriteProviderConfigPatch(patch: ProviderConfigWritePatch): WriteProviderConfigPatch {
	const headers = patch.headers ?? {}
	const shouldClearHeaders = patch.headers !== undefined && Object.keys(headers).length === 0

	return WriteProviderConfigPatch.create({
		...patch,
		headers,
		clearHeaders: shouldClearHeaders || undefined,
	})
}

const READ_RETRY_LIMIT = 4
const READ_RETRY_BASE_DELAY_MS = 300

export function useProviderConfig(providerId: ProviderId) {
	const [config, setConfig] = useState<ProviderConfigResponse | undefined>(undefined)

	const read = useCallback(async () => {
		const response = await ModelsServiceClient.readProviderConfig(StringRequest.create({ value: providerId }))
		setConfig(response)
		return response
	}, [providerId])

	// The initial read can fail transiently (e.g. the host is still
	// initializing right after a window reload). Without a retry, `config`
	// would stay undefined forever and dependent UI (like the masked API key
	// display) would render as if nothing were stored.
	useEffect(() => {
		let disposed = false
		let retryTimeout: ReturnType<typeof setTimeout> | undefined

		const attempt = (retriesLeft: number, delayMs: number) => {
			read().catch((err) => {
				console.error(`Failed to read ${providerId} provider config:`, err)
				if (!disposed && retriesLeft > 0) {
					retryTimeout = setTimeout(() => attempt(retriesLeft - 1, delayMs * 2), delayMs)
				}
			})
		}

		attempt(READ_RETRY_LIMIT, READ_RETRY_BASE_DELAY_MS)

		return () => {
			disposed = true
			if (retryTimeout !== undefined) {
				clearTimeout(retryTimeout)
			}
		}
	}, [read, providerId])

	const write = useCallback(
		async (patch: ProviderConfigWritePatch) => {
			const response = await ModelsServiceClient.writeProviderConfig(
				WriteProviderConfigRequest.create({
					providerId,
					patch: toWriteProviderConfigPatch(patch),
				}),
			)
			setConfig(response)
			return response
		},
		[providerId],
	)

	const commitSelection = useCallback(
		async (mode: "plan" | "act", selection: ProviderModelSelection) => {
			if (selection.providerId !== providerId) {
				throw new Error(`selection providerId ${selection.providerId} does not match hook providerId ${providerId}`)
			}

			await ModelsServiceClient.commitModelSelection(
				CommitModelSelectionRequest.create({
					providerId,
					mode,
					modelId: selection.modelId,
					overrides:
						selection.overrides !== undefined ? toProtobufProviderModelOverrides(selection.overrides) : undefined,
				}),
			)
			await read()
		},
		[providerId, read],
	)

	return { config, write, commitSelection }
}
