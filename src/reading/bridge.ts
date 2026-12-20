import type { ReaderHost } from "./host.ts"

declare global {
	// eslint-disable-next-line typescript/consistent-type-definitions -- Global augmentation requires interface
	interface Window {
		readAloudHost?: ReaderHost
		readAloudInstalled?: boolean
	}
}

// Only the PDF reader exposes a host; ordinary parents are cross-origin.
export function parentReaderHost(): ReaderHost | undefined {
	try {
		return window.parent !== window ? window.parent.readAloudHost : undefined
	} catch {
		return undefined
	}
}
