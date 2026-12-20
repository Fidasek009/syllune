// Publisher viewers wrap PDFs in iframes; only .pdf URLs can be promoted.
export function isEmbeddedPdfUrl(value: string | undefined): boolean {
	if (!value) return false
	try {
		const url = new URL(value)
		return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.toLowerCase().endsWith(".pdf")
	} catch {
		return false
	}
}
