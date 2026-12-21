// web-ext ships no types for this module. This declaration covers only the fields the release script passes.
// The "./util/submit-addon" subpath is listed in web-ext's package "exports", so importing it is supported upstream.
declare module "web-ext/util/submit-addon" {
	export class JwtApiAuth {
		constructor(options: { apiKey: string; apiSecret: string })
		getAuthHeader(): Promise<string>
	}
	export function signAddon(options: {
		apiKey: string
		apiSecret: string
		amoBaseUrl: string
		id: string
		xpiPath: string
		downloadDir: string
		channel: "listed"
		savedUploadUuidPath: string
		metaDataJson: Record<string, unknown>
		submissionSource: string
		validationCheckTimeout: number
		approvalCheckTimeout: number
		userAgentString: string
	}): Promise<{ id: string; downloadedFiles?: Array<string> }>
}
