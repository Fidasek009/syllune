import type { browser as extensionBrowser } from "wxt/browser"

export type WebResult = {
	initialCaptureMs: number
	characters: number
	parts: number
	selectedChromePreserved: boolean
	exactSelection: boolean
}
export type EntryResult = { initialMenuScope: boolean; playSelectionScope: boolean; scopeTextPreserved: boolean }
export type PdfResult = {
	initialCaptureMs: number
	replacementMs: number
	heldPages: number
	staleExtractionRejected: boolean
	pagesRead: number
}

export function fixturePdf() {
	const lines = ["Prefix start here.", "Second page follows.", "Last page ends."]
	const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>"]
	for (const [index, text] of lines.entries()) {
		const stream = `BT /F1 14 Tf 50 750 Td (${text}) Tj ET\n`
		objects.push(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 9 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
			`<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
		)
	}
	objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	let pdf = "%PDF-1.4\n"
	const offsets = [0]
	for (const [index, object] of objects.entries()) {
		offsets.push(pdf.length)
		pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
	}
	const xref = pdf.length
	pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
	for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`
	return `${pdf}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}

export function webResult() {
	const error = document.documentElement.dataset.error
	if (error) throw new Error(error)
	const result = document.documentElement.dataset.result
	return result ? JSON.parse(result) : null
}

export function pdfReady() {
	if (document.documentElement.dataset.probeError) throw new Error(document.documentElement.dataset.probeError)
	const page = window as Window & { __pdfIndexingGate?: { held: number } }
	return {
		ready: !!page.__pdfIndexingGate && !!document.querySelector(".pdf-page .textLayer span"),
		held: page.__pdfIndexingGate?.held,
		status: document.querySelector("#status")?.textContent,
		pages: document.querySelectorAll(".pdf-page").length,
	}
}

// Chrome exposes `chrome`; Firefox exposes `browser`.
export async function preparePdfMapping() {
	const globals = globalThis as unknown as { chrome: typeof extensionBrowser; browser?: typeof extensionBrowser }
	const api = globals.browser ?? globals.chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) throw new Error("Fixture tab unavailable")
	await api.storage.session.set({ pdfReaders: { [tab.id]: 0 } })
}
