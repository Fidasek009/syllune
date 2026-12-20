import type {} from "@/reading/bridge.ts"
import type { ReaderResponse } from "@/reading/host.ts"
import type { browser } from "wxt/browser"

/** Serialized into the extension reader, with later PDF worker requests held by the test gate. */
export async function checkContinuousPdf() {
	const globals = globalThis as unknown as {
		chrome: typeof browser
		browser?: typeof browser
		__pdfIndexingGate?: { held: number; release(): void }
	}
	const api = globals.browser ?? globals.chrome
	const gate = globals.__pdfIndexingGate
	if (!gate) throw new Error("PDF indexing gate unavailable")
	const host = window.readAloudHost
	if (!host) throw new Error("PDF host unavailable")
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) throw new Error("PDF tab unavailable")
	await api.runtime.sendMessage({
		type: "probe-context-menu",
		tab,
		info: { menuItemId: "read-page", pageUrl: location.href },
	})
	const deadline = performance.now() + 2000
	while (!gate.held && performance.now() < deadline)
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 25)
		})
	if (!gate.held) throw new Error("Later PDF pages were not held")
	function text(response: ReaderResponse) {
		if (!("text" in response) || typeof response.text !== "string") throw new Error("PDF text response unavailable")
		return response
	}
	const select = async (word: string, session?: string) => {
		const layer = document.querySelector(".pdf-page .textLayer")
		if (!layer) throw new Error("First PDF page unavailable")
		const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (!(node instanceof Text)) continue
			const start = node.data.indexOf(word)
			if (start < 0) continue
			const range = document.createRange()
			range.setStart(node, start)
			range.setEnd(node, start + word.length)
			const selection = getSelection()
			if (!selection) throw new Error("PDF selection API unavailable")
			selection.removeAllRanges()
			selection.addRange(range)
			if (session) {
				const response = await host({ session, command: "selection" })
				if (!("text" in response) || typeof response.text !== "string")
					throw new Error("Play selection failed while extraction was held")
				return session
			}
			const result: unknown = await api.runtime.sendMessage({
				type: "probe-context-menu",
				tab,
				info: { menuItemId: "read-selection", pageUrl: location.href },
			})
			if (!result || typeof result !== "object" || !("ok" in result) || !result.ok)
				throw new Error("PDF selection routing failed")
			const frame = document.querySelector<HTMLIFrameElement>("iframe")
			if (!frame)
				throw new Error(
					`PDF controls did not open: ${JSON.stringify({ result, status: document.querySelector("#status")?.textContent })}`,
				)
			return new URL(frame.src).hash.slice(1)
		}
		throw new Error("The selected PDF word was not found")
	}
	const began = performance.now()
	const session = await select("start")
	const initial = text(await host({ session, command: "document" }))
	const initialCaptureMs = performance.now() - began
	if (initial.text !== "start here.\n\n" || !initial.more)
		throw new Error("The first PDF scope did not preserve the word and defer later pages")
	const pending = host({ session, command: "extend", offset: initial.text.length })
	const replacementBegan = performance.now()
	const replacement = await select("here", session)
	const replacementMs = performance.now() - replacementBegan
	const fresh = text(await host({ session: replacement, command: "document" }))
	if (fresh.text !== "here.\n\n") throw new Error("A newer selection did not supersede pending extraction")
	gate.release()
	if (!("error" in (await pending))) throw new Error("Stale PDF extraction appended to the new scope")
	let full: string = fresh.text
	let more = fresh.more
	while (more) {
		const next = await host({ session: replacement, command: "extend", offset: full.length })
		if (!("text" in next)) throw new Error("PDF extension failed")
		full += next.text ?? ""
		more = next.more
	}
	if (full !== "here.\n\nSecond page follows.\n\nLast page ends.\n\n")
		throw new Error("Continuous PDF reading skipped or duplicated a page")
	await host({ session: replacement, command: "highlight", start: full.indexOf("Last"), end: full.indexOf("Last") + 4 })
	const marked = CSS.highlights?.get("read-aloud-current-word")?.values().next().value
	if (!(marked instanceof Range) || marked.toString() !== "Last")
		throw new Error("Highlight offsets did not survive PDF extension")
	await host({ session: replacement, command: "close" })
	return { initialCaptureMs, replacementMs, heldPages: gate.held, staleExtractionRejected: true, pagesRead: 3 }
}
