import type {} from "@/reading/bridge.ts"
import type { browser as Browser } from "wxt/browser"

import { pageScript } from "./page-script.ts"

async function checkCleanCodePdfInBrowser() {
	const readerHost = window.readAloudHost
	const frame = document.querySelector<HTMLIFrameElement>("iframe")
	if (!readerHost || !frame) throw Error("PDF reading host is unavailable")
	const host = readerHost
	const session = new URL(frame.src).hash.slice(1)
	async function text() {
		const response = await host({ session, command: "document" })
		if (!("text" in response) || typeof response.text !== "string") throw Error("PDF reading text is unavailable")
		return { text: response.text, more: response.more }
	}
	const full = (await text()).text
	const canonical = full.replaceAll(/\s+/gu, " ").trim()
	const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)))]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("")
	// Derived from the pinned PDF with only its first numbered margin lines removed.
	// Page 26 stays intact because it contains rotated text. No body text is omitted.
	if (hash !== "ef1b22a2a66c7d209f6eb4a82bc6be2cd8a74f0e77a527468b7eca2ebd6df332")
		throw Error("Clean Code reading text differs from the checked decoration-only extraction: " + hash)
	if (document.querySelectorAll(".pdf-page").length !== 462) throw Error("Clean Code page count changed")
	async function highlight(start: number, end: number) {
		await host({ session, command: "highlight", start, end })
		const range = CSS.highlights?.get("read-aloud-current-word")?.values().next().value
		if (!(range instanceof Range)) throw Error("PDF highlight is unavailable")
		return range
	}
	const body = full.indexOf("I was recently reading")
	if (body < 0) throw Error("Clean Code body anchor is missing")
	const bodyRange = await highlight(body, body + "I was recently reading".length)
	const page = bodyRange.startContainer.parentElement?.closest(".pdf-page")
	if (!page || page !== document.querySelector(".pdf-page:nth-child(34)"))
		throw Error("Clean Code body highlight mapped to the wrong page")
	const layer = page.querySelector(".textLayer")
	if (!layer) throw Error("Clean Code text layer is missing")
	const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
	const number = walker.nextNode()
	const title = walker.nextNode()
	if (!(number instanceof Text) || number.data !== "3" || !(title instanceof Text) || title.data !== "Bad Code")
		throw Error("Clean Code's visible header was changed")
	const selection = window.getSelection()
	if (!selection) throw Error("PDF selection API is unavailable")
	const header = document.createRange()
	header.setStart(number, 0)
	header.setEnd(title, title.length)
	selection.removeAllRanges()
	selection.addRange(header)
	await host({ session, command: "selection" })
	if ((await text()).text !== "3Bad Code") throw Error("Explicit selection filtered the visible running header")
	selection.removeAllRanges()
	// Restore the whole-document scope through the reader's normal entry point.
	const api = globalThis as unknown as { chrome?: typeof Browser; browser?: typeof Browser }
	const browser = api.browser ?? api.chrome
	if (!browser) throw Error("Extension API is unavailable")
	const extension = browser
	const tab = await browser.tabs.getCurrent()
	if (tab?.id === undefined) throw Error("PDF reader tab is unavailable")
	const tabId = tab.id
	async function article() {
		await extension.runtime.sendMessage({
			type: "probe-context-menu",
			tab: { id: tabId },
			info: { menuItemId: "read-page", pageUrl: location.href },
		})
	}
	await article()
	const anchor = full.indexOf("Third Law, of TDD, 122")
	const end = full.indexOf("declaring, 80, 81, 292", anchor) + "declaring, 80, 81, 292".length
	if (anchor < 0 || end <= anchor) throw Error("Clean Code final-page anchors are missing")
	const crossPage = await highlight(anchor, end)
	selection.addRange(crossPage)
	await host({ session, command: "selection" })
	const raw = (await text()).text
	if (!raw.includes("431Index") || !raw.endsWith("declaring, 80, 81, 292"))
		throw Error("Explicit cross-page selection lost its raw header or boundary")
	selection.removeAllRanges()
	await article()
	selection.addRange(await highlight(anchor, anchor + "Third Law, of TDD, 122".length))
	await host({ session, command: "selection" })
	selection.removeAllRanges()
	await host({ session, command: "continue" })
	let continuation = await text()
	while (continuation.more) {
		await host({ session, command: "extend", offset: continuation.text.length })
		continuation = await text()
	}
	const expected = full.slice(anchor + "Third Law, of TDD, 122".length).trim()
	if (continuation.text.replaceAll(/\s+/gu, " ").trim() !== expected.replaceAll(/\s+/gu, " ").trim())
		throw Error("Clean Code continuation reintroduced running headers or lost body text")
	return {
		pages: 462,
		characters: full.length,
		canonicalTextSha256: hash,
		highlighted: bodyRange.toString(),
		rawHeaderSelection: true,
		rawCrossPageSelection: true,
		filteredContinuation: true,
	}
}

export const checkCleanCodePdf = pageScript(checkCleanCodePdfInBrowser)
export type CleanCodePdfResult = Awaited<ReturnType<typeof checkCleanCodePdfInBrowser>>
