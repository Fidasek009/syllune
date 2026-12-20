import type { ReaderHost } from "@/reading/host.ts"
import type { browser } from "wxt/browser"

import { pageScript } from "./page-script.ts"

type ProbeWindow = Window & { browser?: typeof browser; chrome?: typeof browser }

/** Self-contained acceptance assertions serialized into the real extension PDF tab. */
async function checkPdfSelectionInBrowser() {
	function element<T extends Element>(selector: string): T {
		const node = document.querySelector<T>(selector)
		if (!node) throw Error("Missing PDF fixture element: " + selector)
		return node
	}
	function pageSelection(): Selection {
		const selection = window.getSelection()
		if (!selection) throw Error("PDF selection API is unavailable")
		return selection
	}
	function requiredTabId(id: number | undefined): number {
		if (id === undefined) throw Error("PDF fixture tab ID is unavailable")
		return id
	}
	function record(value: unknown): Record<string, unknown> {
		if (!value || typeof value !== "object") throw Error("Invalid PDF probe response")
		return value as Record<string, unknown>
	}
	function highlightRange(): Range {
		const range = CSS.highlights?.get("read-aloud-current-word")?.values().next().value
		if (!(range instanceof Range)) throw Error("PDF range could not be highlighted")
		return range
	}
	const host: ReaderHost | undefined = window.readAloudHost
	if (!host) throw Error("PDF reading host is unavailable")
	const probeWindow = window as ProbeWindow
	const api = probeWindow.browser ?? probeWindow.chrome
	if (!api) throw Error("PDF extension APIs are unavailable")
	const selectedText = async () => {
		const response = await host({ session, command: "selection" })
		if (!("text" in response)) throw Error("PDF selection response has no text")
		return response.text
	}
	const readerMap = async (): Promise<Record<string, number>> => {
		const raw: unknown = (await api.storage.session.get("pdfReaders")).pdfReaders
		if (raw === undefined) return {}
		const values = record(raw)
		const result: Record<string, number> = {}
		for (const [key, value] of Object.entries(values)) {
			if (typeof value !== "number") throw Error("Invalid PDF reader mapping")
			result[key] = value
		}
		return result
	}

	const frame = element<HTMLIFrameElement>("iframe")
	const frameWindow: ProbeWindow | null = frame.contentWindow
	if (!frameWindow) throw Error("PDF player window is unavailable")
	if (frameWindow.location.href !== frame.src || frame.contentDocument?.readyState !== "complete")
		await new Promise<void>((resolve) => {
			frame.addEventListener("load", () => resolve(), { once: true })
		})
	let session = new URL(frame.src).hash.slice(1)
	const invalid = await host({ session, command: "highlight", start: 2, end: 1 })
	if (!("error" in invalid)) throw Error("PDF reader accepted an invalid highlight")
	const extension = frameWindow.browser ?? frameWindow.chrome
	if (!extension) throw Error("PDF player extension APIs are unavailable")
	const { tabs } = extension
	// Keep only parent-owned data: Firefox invalidates objects from a closed iframe.
	const tab = { id: requiredTabId((await tabs.getCurrent())?.id) }
	const read = async (mode: "article" | "selection", allowError = false) => {
		// Use the same background->reader route as the production context menu.
		const result = record(
			await api.runtime.sendMessage({
				type: "probe-context-menu",
				tab,
				info: { menuItemId: mode === "selection" ? "read-selection" : "read-page", pageUrl: location.href },
			}),
		)
		if (!result.ok && !allowError) throw Error(String(result.error))

		const error = element<HTMLParagraphElement>("#status").textContent
		if (error && !allowError) throw Error(error)
		return { error }
	}
	const documentText = async () => {
		const response = await host({ session, command: "document" })
		if (!("text" in response) || typeof response.text !== "string") throw Error("PDF document text is unavailable")
		return response.text
	}
	const full = await documentText()
	const abstract = full.indexOf("Abstract")
	const start = full.indexOf("Molecular dynamics (MD)", abstract)
	const ending = "open-source project."
	const end = full.indexOf(ending, start) + ending.length
	if (abstract < 0 || start < abstract || end < start) throw Error("Abstract fixture not found")
	// Select real lazy-rendered text before any highlight can repair its mappings.
	const abstractPage = element<HTMLElement>(".pdf-page:nth-child(6)")
	abstractPage.scrollIntoView()
	let first: Text | undefined, last: Text | undefined
	const lazyDeadline = performance.now() + 10_000
	do {
		const textLayer = abstractPage.querySelector(".textLayer")
		if (!textLayer) throw Error("The abstract text layer did not render")
		const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node instanceof Text && node.data.includes("Their day-to-day")) first = node
			if (node instanceof Text && node.data.includes("disconnection of analysis")) last = node
		}
		if (first && last) break
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 25)
		})
	} while (performance.now() < lazyDeadline)
	if (!first || !last) throw Error("Visible abstract text layer did not render")
	const freshRange = document.createRange()
	freshRange.setStart(first, first.data.indexOf("Their day-to-day"))
	freshRange.setEnd(last, last.data.indexOf("workflow.") + "workflow.".length)
	const expectedFresh = full.slice(
		full.indexOf("Their day-to-day", start),
		full.indexOf("workflow.", start) + "workflow.".length,
	)
	pageSelection().removeAllRanges()
	pageSelection().addRange(freshRange)
	const fresh = await host({ session, command: "selection" })
	if (!("text" in fresh) || fresh.text !== expectedFresh)
		throw Error("A fresh DOM selection failed without a preceding highlight: " + JSON.stringify(fresh))
	await read("article")
	pageSelection().addRange(freshRange)
	document.dispatchEvent(new Event("selectionchange"))
	pageSelection().removeAllRanges()
	const afterFocus = await host({ session, command: "selection" })
	if (!("text" in afterFocus) || afterFocus.text !== expectedFresh)
		throw Error("Play lost selection when focus moved to controls")
	await read("article")
	element<HTMLDivElement>("#pages").dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }))
	if ((await selectedText()) !== null) throw Error("Consumed selection was reused")
	const select = async (from: number, to: number, fromPlay = false, continuous = false) => {
		await read("article")
		const highlighted = await host({ session, command: "highlight", start: from, end: to })
		if ("error" in highlighted) throw Error(highlighted.error)
		const marked = CSS.highlights.get("read-aloud-current-word")
		if (!marked)
			throw Error(
				"PDF range could not be highlighted: " +
					JSON.stringify({ from, to, first: full.slice(from, from + 30), last: full.slice(to - 30, to) }),
			)
		const range = highlightRange().cloneRange()
		const crossesPages =
			range.startContainer.parentElement?.closest(".pdf-page") !==
			range.endContainer.parentElement?.closest(".pdf-page")
		// A cross-page selection includes raw headers and footers omitted from article mode.
		// Hyphenation and layout spacing have separate exact assertions below.
		const printed = range.toString().replaceAll(/[-\u2010\u2011\u00ad\s]/gu, "")
		pageSelection().removeAllRanges()
		pageSelection().addRange(range)
		if (fromPlay) await host({ session, command: "selection" })
		else await read("selection")
		if (continuous) {
			let scope = await host({ session, command: "document" })
			while ("text" in scope && scope.more) {
				if (typeof scope.text !== "string") throw Error("Continuous PDF scope has no text")
				await host({ session, command: "extend", offset: scope.text.length })
				scope = await host({ session, command: "document" })
			}
		}
		const actual = await documentText()
		// Lazy page joins can differ in whitespace after a leading margin line is removed.
		let mismatch: boolean
		if (continuous)
			mismatch = actual.replaceAll(/\s+/gu, " ").trim() !== full.slice(from).replaceAll(/\s+/gu, " ").trim()
		else if (crossesPages) mismatch = actual.replaceAll(/[-\u2010\u2011\u00ad\s]/gu, "") !== printed
		else mismatch = actual !== full.slice(from, to)
		if (mismatch) throw Error("PDF selection lost text, layout separators, or its reading scope")
		return actual
	}
	for (const fromPlay of [false, true]) {
		await select(start, start + "Molecular".length, fromPlay, true)
		await select(start, start + 1, fromPlay, true)
		await select(start, start + "Molecular dynamics".length, fromPlay)
	}
	const text = await select(start, end)
	const expectedSentence =
		"Their day-to-day use is nevertheless constrained by four limitations: the absence of systematic performance tuning, the command-line nature of the dominant simulation engines, the lack of standardized data stewardship, and the disconnection of analysis from the rest of the workflow."
	if (!text.includes(expectedSentence)) throw Error("The reported abstract sentence is still hyphenated incorrectly")
	for (const word of ["nevertheless", "simulation"]) {
		const from = full.indexOf(word, full.indexOf("Their day-to-day", start))
		await read("article")
		await host({ session, command: "highlight", start: from, end: from + word.length })
		const range = highlightRange()
		if (range.getClientRects().length < 2 || range.toString().replaceAll(/[-\s]/gu, "") !== word)
			throw Error("Reported split word does not map across both lines: " + word)
	}
	await select(start, end)
	if (!text.includes("workflow. This thesis") || !text.includes("metadata. The platform"))
		throw Error("PDF sentence boundaries collapsed into dotted words")
	const word = text.indexOf("This thesis")
	await host({ session, command: "highlight", start: word, end: word + 4 })
	if (highlightRange().toString() !== "This") throw Error("Highlight shifted after preserving PDF whitespace")
	const boundary = full.indexOf("workflow. This thesis", start) + 4
	const partial = await select(boundary, boundary + "flow. This the".length, true)
	if (partial !== "flow. This the") throw Error("Selection extended past its exact boundaries")
	const selection = pageSelection()
	const caret = document.createRange()
	const layer = element<HTMLDivElement>(".pdf-page:nth-child(6) .textLayer")
	caret.selectNodeContents(layer)
	caret.collapse(true)
	selection.removeAllRanges()
	selection.addRange(caret)
	const rejected = await read("selection", true)
	if (!rejected?.error || (await documentText()) !== partial) throw Error("Empty PDF selection started reading")
	const empty = await host({ session, command: "selection" })
	if (!("text" in empty) || empty.text !== null || (await documentText()) !== partial)
		throw Error("Play without a selection replaced the reading scope")
	selection.removeAllRanges()
	const domain = "Consensus.app",
		domainStart = full.indexOf(domain)
	if (domainStart < 0) throw Error("Domain fixture not found")
	if (!(await select(domainStart, domainStart + domain.length, true, true)).startsWith(domain))
		throw Error("PDF selection changed a genuine domain dot")
	const acknowledgements = full.indexOf("Acknowledgements")
	const crossStart = full.indexOf("This work was supported", acknowledgements)
	const crossEnd = full.slice(0, full.indexOf("This thesis", crossStart)).trimEnd().length
	if (crossStart < 0 || crossEnd < crossStart) throw Error("Cross-page fixture not found")
	const crossPage = await select(crossStart, crossEnd, true)
	if (!crossPage.includes("Abstract") || !crossPage.includes("iv"))
		throw Error("Cross-page selection lost a page boundary")
	await read("article")
	await host({ session, command: "highlight", start: full.length - 2000, end: full.trimEnd().length })
	const tail = element<HTMLElement>(".pdf-page:nth-child(59) .textLayer")
	const tailWalker = document.createTreeWalker(tail, NodeFilter.SHOW_TEXT)
	let lastBody: Text | undefined
	for (let node = tailWalker.nextNode(); node; node = tailWalker.nextNode()) {
		if (
			node instanceof Text &&
			node.data.trim().length > 20 &&
			full.indexOf(node.data) >= full.length - 2000 &&
			full.indexOf(node.data) === full.lastIndexOf(node.data)
		)
			lastBody = node
	}
	if (!lastBody) throw Error("The penultimate page has no continuation anchor")
	const anchor = full.lastIndexOf(lastBody.data)
	if (anchor < full.length - 2000) throw Error("The continuation anchor is not in the article's tail")
	const decoratedSelection = await select(anchor, full.trimEnd().length, true)
	if (!decoratedSelection.includes("7. Conclusion") || !decoratedSelection.includes("49"))
		throw Error("Explicit cross-page selection dropped filtered decorations")
	await select(anchor, anchor + lastBody.data.length, true)
	let continued = await host({ session, command: "continue" })
	while ("text" in continued && continued.more) {
		if (typeof continued.text !== "string") throw Error("PDF continuation has no reading text")
		await host({ session, command: "extend", offset: continued.text.length })
		continued = await host({ session, command: "document" })
	}
	if (
		!("text" in continued) ||
		continued.text?.replaceAll(/\s+/gu, " ").trim() !==
			full
				.slice(anchor + lastBody.data.length)
				.replaceAll(/\s+/gu, " ")
				.trim()
	)
		throw Error("Continuation did not use preceding pages to filter the final running headers")
	await read("article")
	const joined = full.indexOf("infrastructure", acknowledgements)
	if (joined < 0) throw Error("PDF line-end hyphenation was not joined")
	await host({ session, command: "highlight", start: joined, end: joined + "infrastructure".length })
	const joinedRange = highlightRange()
	if (joinedRange.toString().replaceAll(/[-\s]/gu, "") !== "infrastructure" || joinedRange.getClientRects().length < 2)
		throw Error("Joined PDF word no longer highlights both printed fragments")
	const compoundText = full.match(/pre-exascale/iu)?.[0] ?? ""
	const compound = compoundText ? full.indexOf(compoundText) : -1
	if (compound < 0) throw Error("Genuine compound hyphen was removed")
	await host({ session, command: "highlight", start: compound, end: compound + "pre-exascale".length })
	if (highlightRange().toString() !== compoundText) throw Error("Full compound highlight was lost")
	await read("article")
	await host({ session, command: "highlight", start, end })
	const restartRange = highlightRange().cloneRange()
	await host({ session, command: "close" })
	if (document.querySelector("iframe")) throw Error("PDF player did not close")
	pageSelection().removeAllRanges()
	pageSelection().addRange(restartRange)
	element<HTMLDivElement>("#pages").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }))
	pageSelection().removeAllRanges()
	const restart = record(
		await api.runtime.sendMessage({
			type: "probe-context-menu",
			omitTabUrl: true,
			tab,
			info: { menuItemId: "read-selection", pageUrl: location.href },
		}),
	)
	const deadline = performance.now() + 5000
	while (!document.querySelector("iframe") && performance.now() < deadline)
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 25)
		})
	if (!document.querySelector("iframe")) throw Error("PDF context-menu command did not reopen the player")
	if (!restart?.omittedUrl) throw Error("PDF restart test did not exercise missing Tab.url")
	const oldSession = session
	session = new URL(element<HTMLIFrameElement>("iframe").src).hash.slice(1)
	if (session === oldSession) throw Error("PDF restart reused a closed session")
	const rejectedSession = "error" in (await host({ session: oldSession, command: "close" }))
	if (!rejectedSession || !document.querySelector("iframe"))
		throw Error("Closed PDF session still controls the new player")
	if ((await documentText()) !== full.slice(start, end)) throw Error("PDF restart lost its exact selection")
	await api.runtime.sendMessage({
		type: "probe-context-menu",
		tab,
		info: { menuItemId: "read-page", pageUrl: location.href },
	})
	const restoreDeadline = performance.now() + 5000
	while ((await documentText()) !== full && performance.now() < restoreDeadline)
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 25)
		})
	if ((await documentText()) !== full) throw Error("PDF context-menu article restart failed")
	const firstPage = element<HTMLElement>(".pdf-page")
	const pageTop = firstPage.getBoundingClientRect().top + scrollY
	const frameHeight = element<HTMLIFrameElement>("iframe").getBoundingClientRect().height
	await host({ session, command: "resize", height: 160 })
	if (Math.abs(firstPage.getBoundingClientRect().top + scrollY - pageTop) > 1)
		throw Error("Floating PDF controls shifted the document")
	await host({ session, command: "resize", height: frameHeight })

	const sourceUrl = new URL(location.href).searchParams.get("src")
	if (!sourceUrl) throw Error("PDF source URL is unavailable")
	const sourceId = Number(new URL(location.href).searchParams.get("source"))
	if (!Number.isSafeInteger(sourceId) || sourceId <= 0) throw Error("The PDF fixture has no preserved source tab")
	const preservedSource = await api.tabs.get(sourceId)
	const sourceTab = { ...preservedSource, id: requiredTabId(preservedSource.id) }
	try {
		const loadDeadline = performance.now() + 30_000
		while ((await api.tabs.get(sourceTab.id)).status !== "complete" && performance.now() < loadDeadline)
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 50)
			})
		// Let the background consume the source tab's initial loading event before mapping it.
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 500)
		})
		await navigator.locks.request("read-aloud-pdf-readers", async () => {
			const previous = await readerMap()
			await api.storage.session.set({ pdfReaders: { ...previous, [tab.id]: sourceTab.id }, readingTab: tab.id })
		})
		await host({ session, command: "close" })
		const action = await api.runtime.sendMessage({
			type: "probe-action-click",
			tab: { id: sourceTab.id, url: sourceUrl },
		})
		const reopenDeadline = performance.now() + 5000
		while (!document.querySelector("iframe") && performance.now() < reopenDeadline)
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 25)
			})
		if (!document.querySelector("iframe"))
			throw Error(
				"Toolbar did not reopen closed PDF controls: " +
					JSON.stringify({
						action,
						source: await api.tabs.get(sourceTab.id),
						reader: await api.tabs.get(tab.id),
						readers: await api.storage.session.get("pdfReaders"),
						badge: await api.action.getBadgeText({ tabId: sourceTab.id }),
						title: await api.action.getTitle({ tabId: sourceTab.id }),
						status: element<HTMLParagraphElement>("#status").textContent,
					}),
			)
	} finally {
		await navigator.locks.request("read-aloud-pdf-readers", async () => {
			const stored = await readerMap()
			stored[tab.id] = sourceTab.id
			await api.storage.session.set({ pdfReaders: stored })
		})
	}
	const createdSecondSource = await api.tabs.create({ url: sourceUrl, active: false })
	const secondSource = { ...createdSecondSource, id: requiredTabId(createdSecondSource.id) }
	let secondReader: number | undefined
	let navigatedReader: number | undefined
	try {
		const loadDeadline = performance.now() + 30_000
		while ((await api.tabs.get(secondSource.id)).status !== "complete" && performance.now() < loadDeadline)
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 50)
			})
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 500)
		})
		const invoke = async () =>
			record(
				await api.runtime.sendMessage({
					type: "probe-context-menu",
					omitReaderUrls: true,
					tab: { id: secondSource.id, url: sourceUrl },
					info: { menuItemId: "read-selection", pageUrl: sourceUrl },
				}),
			)
		const navigation = (result: Record<string, unknown>): URL | undefined => {
			const trace = result.trace
			if (!Array.isArray(trace)) return undefined
			const entry = trace
				.map((value: unknown) => record(value))
				.findLast((value) => value.type === "update-tab" && typeof value.url === "string")
			return typeof entry?.url === "string" ? new URL(entry.url) : undefined
		}
		const firstResult = await invoke()
		if (!firstResult?.ok) throw Error("First native PDF read failed: " + JSON.stringify(firstResult))
		const readers = await readerMap()
		const matching = Object.entries(readers).filter(([, source]) => source === secondSource.id)
		const matchingEntry = matching[0]
		if (matching.length !== 1 || !matchingEntry)
			throw Error(
				"First native PDF read did not create one mapped reader: " +
					JSON.stringify({ first: firstResult, readers, source: await api.tabs.get(secondSource.id), sourceUrl }),
			)
		secondReader = Number(matchingEntry[0])
		// The browser never exposes a native-viewer selection's position, so the
		// reader owns every selection and nothing is staged between tabs.
		if (navigation(firstResult)?.searchParams.has("selection") ?? true)
			throw Error("Native PDF reading staged a selection handoff")
		const beforeRepeat = await api.tabs.get(secondReader).catch(() => null)
		const second = await invoke()
		if (!second?.ok) throw Error("Second native PDF read failed: " + JSON.stringify(second))
		if (!second.omittedReaderUrls) throw Error("PDF reuse did not exercise missing reader Tab.url/pendingUrl")
		if (navigation(second)) throw Error("Repeated PDF reading navigated its reader again")
		const updated = await readerMap()
		const repeated = Object.entries(updated).filter(([, source]) => source === secondSource.id)
		const repeatedEntry = repeated[0]
		if (repeated.length !== 1 || !repeatedEntry || Number(repeatedEntry[0]) !== secondReader)
			throw Error(
				"Repeated PDF reads created another reader: " +
					JSON.stringify({ first: firstResult, second, beforeRepeat, readers, updated }),
			)
		for (let attempt = 0; attempt < 8; attempt++) {
			const before = await api.tabs.get(secondReader).catch(() => null)
			const result = await invoke()
			const current = await readerMap()
			const matches = Object.entries(current).filter(([, source]) => source === secondSource.id)
			const matchEntry = matches[0]
			if (!result?.ok || matches.length !== 1 || !matchEntry || Number(matchEntry[0]) !== secondReader)
				throw Error(
					"PDF reader reuse failed during repetition: " + JSON.stringify({ attempt, result, before, current }),
				)
		}
		const concurrent = await Promise.all([invoke(), invoke()])
		if (concurrent.some((result) => !result?.ok))
			throw Error("Concurrent PDF reads failed: " + JSON.stringify(concurrent))
		const afterConcurrent = await readerMap()
		const remaining = Object.entries(afterConcurrent).filter(([, source]) => source === secondSource.id)
		const remainingEntry = remaining[0]
		if (remaining.length !== 1 || !remainingEntry || Number(remainingEntry[0]) !== secondReader)
			throw Error("Concurrent PDF reads lost their reader mapping")
		// A mapped tab the user has navigated away from belongs to that new page.
		// Missing tab URLs must not cause us to overwrite it or mistake it for a reader.
		navigatedReader = secondReader
		await api.tabs.update(navigatedReader, { url: "about:blank" })
		const navigationDeadline = performance.now() + 5000
		while (
			(await api.runtime.getContexts({ tabIds: [navigatedReader], frameIds: [0] })).length &&
			performance.now() < navigationDeadline
		)
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 25)
			})
		const replacement = await invoke()
		const replacementReaders = Object.entries(await readerMap()).filter(([, source]) => source === secondSource.id)
		const replacementEntry = replacementReaders[0]
		if (
			!replacement.ok ||
			replacementReaders.length !== 1 ||
			!replacementEntry ||
			Number(replacementEntry[0]) === navigatedReader
		)
			throw Error(
				"A PDF command reused a tab that had navigated away: " + JSON.stringify({ replacement, replacementReaders }),
			)
		secondReader = Number(replacementEntry[0])
	} finally {
		if (navigatedReader !== undefined) await api.tabs.remove(navigatedReader).catch(() => {})
		if (secondReader !== undefined) await api.tabs.remove(secondReader).catch(() => {})
		await api.tabs.remove(secondSource.id).catch(() => {})
	}
	await api.runtime.sendMessage({
		type: "probe-context-menu",
		tab,
		info: { menuItemId: "read-page", pageUrl: location.href },
	})
	const restoreReaderDeadline = performance.now() + 5000
	while (
		!document.querySelector<HTMLIFrameElement>("iframe")?.contentDocument?.querySelector("#close") &&
		performance.now() < restoreReaderDeadline
	)
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 25)
		})
	if (!document.querySelector<HTMLIFrameElement>("iframe")?.contentDocument?.querySelector("#close"))
		throw Error("PDF reader did not restore after the reuse check")
	return {
		toolbarReopensClosedControls: true,
		contextMenuRestart: true,
		repeatedNativeReadReusesReader: true,
		missingReaderUrlDiscovery: true,
		navigatedReaderNotReused: true,
		nativeReadRepetitions: 10,
		concurrentNativeReadReusesReader: true,
		noNativeSelectionHandoff: true,
		closedSessionRejected: true,
		floatingControlsDoNotShiftPages: true,
		crossPageCharacters: crossPage.length,
		rawDecorationsSelected: true,
		continuationUsesPrecedingPages: true,
		layoutHyphenation: true,
		compoundHighlight: true,
		abstractCharacters: text.length,
		sentenceSpacing: true,
		exactSelection: true,
		singleWordContinues: true,
		highlighted: "This",
		emptySelectionRejected: true,
		playSelection: true,
		domainPreserved: domain,
	}
}

export const checkPdfSelection = pageScript(checkPdfSelectionInBrowser)
