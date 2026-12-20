import type { IndexingWindow } from "@@/e2e/support/observe-pdf-indexing.ts"
import type { browser } from "wxt/browser"

import { pageScript } from "@@/tools/shared/page-script.ts"

export async function checkIndexingInBrowser(mode: "missing" | "selection") {
	const gate = (window as IndexingWindow).__pdfIndexingGate
	if (!gate?.held) throw new Error("The PDF indexing fixture did not hold later pages")
	const globals = globalThis as unknown as {
		chrome: typeof browser
		browser?: typeof browser
	}
	const api = globals.browser ?? globals.chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) throw new Error("The PDF indexing fixture has no tab")
	const invoke = (selection: boolean): Promise<{ ok: boolean; error?: string }> =>
		api.runtime.sendMessage({
			type: "probe-context-menu",
			tab,
			info: { menuItemId: selection ? "read-selection" : "read-page", pageUrl: location.href },
		})
	const selection = getSelection()
	if (!selection) throw new Error("The PDF selection API is unavailable")
	selection.removeAllRanges()
	let expected: string | undefined
	if (mode === "missing") {
		const result = await invoke(true)
		if (result.ok || !result.error?.includes("Select some PDF text first."))
			throw new Error("An empty selection during indexing was not rejected")
	} else {
		// Routing must resolve before release. Selection must not wait behind indexing.
		const article = await Promise.race([
			invoke(false),
			new Promise<never>((_, reject) => {
				setTimeout(() => reject(new Error("Article preparation blocked selection routing")), 2000)
			}),
		])
		if (!article.ok) throw new Error("Article preparation was not accepted")
		const layer = document.querySelector(".pdf-page .textLayer")
		if (!layer) throw new Error("The first PDF page has no text layer")
		const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
		let selected: Text | undefined
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node instanceof Text && node.data.trim().length >= 10) {
				selected = node
				break
			}
		}
		if (!selected) throw new Error("No readable text on the first PDF page")
		const range = document.createRange()
		range.selectNodeContents(selected)
		selection.addRange(range)
		expected = selected.data
		const result = await invoke(true)
		if (!result.ok) throw new Error("An indexed-page selection failed during extraction: " + result.error)
		const frame = document.querySelector<HTMLIFrameElement>("iframe")
		if (!frame) throw new Error("Selection did not open the player before indexing completed")
		const reply = await window.readAloudHost?.({ session: new URL(frame.src).hash.slice(1), command: "document" })
		if (!reply || !("text" in reply) || reply.text !== expected)
			throw new Error("Reading scope does not match the selected text during indexing")
	}
	gate.release()
	await new Promise<void>((resolve) => {
		setTimeout(resolve, 100)
	})
	if (document.querySelectorAll(".pdf-page").length === 60)
		throw new Error("Superseded PDF indexing kept preparing pages")
	const frame = document.querySelector<HTMLIFrameElement>("iframe")
	if (mode === "missing") {
		if (frame) throw new Error("A rejected selection silently started the whole PDF after indexing")
	} else {
		if (!frame) throw new Error("The selected scope disappeared after indexing")
		const reply = await window.readAloudHost?.({ session: new URL(frame.src).hash.slice(1), command: "document" })
		if (!reply || !("text" in reply) || reply.text !== expected)
			throw new Error("Indexing completion replaced the selected scope with the whole PDF")
	}
	return {
		duringIndexing: mode,
		scopePreserved: true,
		...(mode === "missing" ? { rejectedSelectionDoesNotAutostart: true } : undefined),
	}
}

export const checkPdfIndexing = (mode: "missing" | "selection") => pageScript(checkIndexingInBrowser, mode)
