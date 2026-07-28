import { Mode } from "@shared/storage/types"
import { VSCodeLink } from "@vscode/webview-ui-toolkit/react"
import { useProviderConfig } from "@/hooks/useProviderConfig"
import { DebouncedTextField } from "../common/DebouncedTextField"
import { useProviderApiKeyField } from "../utils/useProviderApiKeyField"
import VercelModelPicker from "../VercelModelPicker"

const PROVIDER_ID = "vercel-ai-gateway"

/**
 * Props for the VercelAIGatewayProvider component
 */
interface VercelAIGatewayProviderProps {
	showModelOptions: boolean
	isPopup?: boolean
	currentMode: Mode
}

/**
 * The Vercel AI Gateway provider configuration component
 */
export const VercelAIGatewayProvider = ({ showModelOptions, isPopup, currentMode }: VercelAIGatewayProviderProps) => {
	const { config, write } = useProviderConfig(PROVIDER_ID)
	const { savedApiKeyMask, hasStoredApiKey, handleApiKeyChange } = useProviderApiKeyField({
		apiKeyLength: config?.apiKeyLength,
		providerId: PROVIDER_ID,
		providerName: "Vercel AI Gateway",
		write,
	})

	return (
		<div>
			<div>
				<DebouncedTextField
					initialValue={savedApiKeyMask}
					onChange={handleApiKeyChange}
					placeholder="Enter API Key..."
					style={{ width: "100%" }}
					type="password">
					<span style={{ fontWeight: 500 }}>Vercel AI Gateway API Key</span>
				</DebouncedTextField>
				<p
					style={{
						fontSize: "12px",
						marginTop: "5px",
						color: "var(--vscode-descriptionForeground)",
					}}>
					This key is stored locally and only used to make API requests from this extension.
					{!hasStoredApiKey && (
						<>
							{" "}
							You can get a Vercel AI Gateway API key by{" "}
							<VSCodeLink
								href="https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai"
								style={{ display: "inline", fontSize: "inherit" }}>
								signing up here.
							</VSCodeLink>
						</>
					)}
				</p>
			</div>

			{showModelOptions && <VercelModelPicker currentMode={currentMode} isPopup={isPopup} />}
		</div>
	)
}
