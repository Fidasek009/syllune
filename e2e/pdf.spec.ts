import type { ReaderHost } from "@/reading/host.ts"
// Suite options, read from Bun.env:
//   PDF_CHECK_ACCESS_ONLY=1  Run only the no-host-grant permission-recovery check (no host grant, no source tab).
//   PDF_SKIP_ACCESS_CHECK=1  Skip the preliminary access-only check. Otherwise a normal run first spawns
//                            this file with PDF_CHECK_ACCESS_ONLY=1 and requires it to pass.
//   PDF_CHECK_SPEECH=1       Also run the cross-page speech check against the cached pinned English model.
//   PDF_BENCHMARK=thesis     Use the MUNI thesis fixture instead of Clean Code. Speech selects it too.
//   PDF_SMOKE=1              Only wait for the first painted page and run the zoom check, then stop.
//   PDF_LOCAL=1              Also open the local benchmark PDF (file picker, or directly when granted).
//   PDF_DIRECT_LOCAL=1       Grant file access so the local PDF opens directly instead of via the picker.
//   PDF_SOURCE_URL           Read the PDF from this remote source instead of the served cached bytes.
//   PDF_SOURCE_PATH          Path appended to the local fixture server origin instead of the default name.
//
// Missing build output, audio bundle prerequisites, or benchmark fixtures fail in beforeAll; nothing is skipped.
import type { BrowserContext, Page } from "@playwright/test"
import type { browser } from "wxt/browser"

import { getVoice } from "@/speech/catalog.ts"
import { $ } from "bun"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"
import { observeContextMenu } from "./observe-context-menu.ts"
import { type IndexingWindow, observePdfIndexing } from "./observe-pdf-indexing.ts"
import { observePlayerAudio } from "./observe-player-audio.ts"

const suiteTimeout = 900_000
const accessOnly = Bun.env.PDF_CHECK_ACCESS_ONLY === "1"
const speechCheck = Bun.env.PDF_CHECK_SPEECH === "1" && !accessOnly
const bookBenchmark = Bun.env.PDF_CHECK_SPEECH !== "1" && Bun.env.PDF_BENCHMARK !== "thesis"
const permissionRecovery = "Verified separately without a host grant"
const root = resolve(import.meta.dir, "..")

test.use({
	prepareExtensionDir: {
		install: async (extensionDir: string) => {
			await observeContextMenu(extensionDir)
			await observePdfIndexing(extensionDir)
			if (speechCheck) {
				await observePlayerAudio(extensionDir)
				const built = await Bun.build({
					entrypoints: [`${root}/e2e/pdf-speech.page.ts`],
					outdir: extensionDir,
					naming: "pdf-speech.js",
					target: "browser",
				})
				if (!built.success)
					throw new Error(
						`Speech probe bundle failed: ${built.logs.map((log) => (log instanceof Error ? log.message : "build log")).join("\n")}`,
					)
			}
			pdfPath = `${root}/.cache/benchmarks/${bookBenchmark ? "clean-code" : "muni-thesis"}.pdf`
			const pdf = Bun.file(pdfPath)
			if (
				!(await pdf.exists()) ||
				new TextDecoder().decode(new Uint8Array(await pdf.slice(0, 5).arrayBuffer())) !== "%PDF-"
			)
				throw new Error("Provision the benchmark PDF in .cache/benchmarks before running this probe")
			pdfSha256 = new Bun.CryptoHasher("sha256").update(await pdf.arrayBuffer()).digest("hex")
			if (
				pdfSha256 !==
				(bookBenchmark
					? "cfa635c52082259b9f126107f3f2275c0574e1d41ce770a6905ca5bb3c9acafb"
					: "30b7977a1a52b029a691ad75b4b425162cf3570f5c94de9858ece7464f494c32")
			)
				throw new Error("The cached PDF does not match the pinned benchmark")
			const modelPathPart = getVoice("en_US-ljspeech-medium").url.split("/resolve/")[1]
			if (!modelPathPart) throw new Error("The pinned voice URL has no model path")
			const model = Bun.file(`${root}/.cache/piper/${modelPathPart}`)
			const config = Bun.file(`${root}/.cache/piper/${modelPathPart}.json`)
			if (speechCheck && (!(await model.exists()) || !(await config.exists())))
				throw new Error("Provision the pinned English model/config in .cache/piper before running the speech probe")
			if (!accessOnly) {
				const manifest = await Bun.file(`${extensionDir}/manifest.json`).json()
				const pdfUrl = Bun.env.PDF_SOURCE_URL ? new URL(Bun.env.PDF_SOURCE_URL) : new URL("http://127.0.0.1/")
				manifest.host_permissions = [
					`${pdfUrl.protocol}//${pdfUrl.hostname}/*`,
					...(Bun.env.PDF_DIRECT_LOCAL === "1" ? ["file:///*"] : []),
				]
				await Bun.write(`${extensionDir}/manifest.json`, JSON.stringify(manifest))
			}
		},
	},
})

type BenchmarkResult = CleanCodePdfResult | Awaited<ReturnType<typeof inspectPdf>>
type DistantResult = Awaited<ReturnType<typeof inspectDistantPdf>>

let server: ReturnType<typeof Bun.serve> | undefined
let serverUrl = ""
let source = ""
let readerUrl = ""
let sourceTab: number | undefined
let pdfPath = ""
let pdfSha256 = ""
let started = 0
let navigationMs = 0
let articleReadyMs = 0
let articleChecksElapsedMs = 0
let returnedToReader = false
let result: BenchmarkResult | undefined
let distant: DistantResult | undefined
let selection: unknown
let speech: unknown
const indexingChecks: Array<unknown> = []
const extensionExceptions: Array<string> = []

const pdfWait = { timeout: 90_000 }

function readPdfIndexingState() {
	const gate = (window as Window & { __pdfIndexingGate?: { held?: number } }).__pdfIndexingGate
	return {
		held: gate?.held ?? 0,
		spans: document.querySelectorAll(".pdf-page:first-child .textLayer span").length,
		status: document.querySelector("#status")?.textContent ?? "",
		pages: document.querySelectorAll(".pdf-page").length,
		scroll: scrollY,
	}
}

async function checkPdfZoomInBrowser() {
	function zoomPage(): HTMLElement {
		const node = document.querySelector<HTMLElement>(".pdf-page")
		if (!node) throw Error("Missing PDF zoom fixture page")
		return node
	}
	function control(id: string): HTMLButtonElement {
		const node = document.querySelector<HTMLButtonElement>(id)
		if (!node) throw Error("Missing PDF zoom fixture control: " + id)
		return node
	}
	const level = document.querySelector<HTMLElement>("#zoom-level")
	if (!level) throw Error("Missing PDF zoom fixture level")
	const width = () => zoomPage().getBoundingClientRect().width
	const before = width()
	control("#zoom-in").click()
	const button = width()
	const buttonLevel = level.textContent
	const event = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true, bubbles: true })
	window.dispatchEvent(event)
	const wheel = width()
	control("#zoom-reset").click()
	return { before, button, level: buttonLevel, wheel, prevented: event.defaultPrevented, reset: width() }
}

type PdfZoomResult = Awaited<ReturnType<typeof checkPdfZoomInBrowser>>

// Extension pages expose chrome as a global. The page types do not declare it.
async function provisionPdfVoice(base: string) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const url = new URL("pdf-speech.js", api.runtime.getURL("/")).href
	const module = (await import(url)) as {
		provisionVoice: (base: string) => Promise<unknown>
	}
	return module.provisionVoice(base)
}

async function createPdfSource(url: string) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const tab = await api.tabs.create({ url, active: false })
	if (tab.id === undefined) throw new Error("The PDF fixture source has no tab ID")
	return tab.id
}

async function pdfSourceReady(id: number) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return (await api.tabs.get(id)).status === "complete"
}

async function mapPdfSource(sourceId: number) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) throw new Error("The PDF fixture reader has no tab ID")
	await api.storage.session.set({ pdfReaders: { [tab.id]: sourceId } })
}

function getPdfPermissions() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return api.permissions.getAll()
}

function pdfLocalRecovery(): "direct" | "choose" | "instead" | "" {
	if (document.querySelector(".pdf-page")) return "direct"
	const button = Array.from(document.querySelectorAll("#status button")).find(
		(candidate) => candidate.textContent === "Choose PDF" || candidate.textContent === "Choose PDF instead",
	)
	if (!button) return ""
	return button.textContent === "Choose PDF instead" ? "instead" : "choose"
}

function clickPdfLocalRecoveryButton() {
	Array.from(document.querySelectorAll<HTMLButtonElement>("#status button"))
		.find((button) => button.textContent === "Choose PDF" || button.textContent === "Choose PDF instead")
		?.click()
}

async function browserVersion(context: BrowserContext, target: Page) {
	const cdp = await context.newCDPSession(target)
	try {
		return await cdp.send("Browser.getVersion")
	} finally {
		await cdp.detach()
	}
}

async function runIndexingScenario(currentPage: Page, scenario: "missing" | "selection") {
	if (sourceTab !== undefined) await currentPage.evaluate(mapPdfSource, sourceTab)
	await currentPage.goto(`${readerUrl}&probeIndexing=${scenario}`)
	await currentPage.bringToFront()
	await currentPage.evaluate(() => window.scrollTo(0, 0))
	await expect
		.poll(
			async () => {
				const value = await currentPage.evaluate(readPdfIndexingState)
				return value.held > 0 && value.spans > 0
			},
			{ timeout: 90_000 },
		)
		.toBe(true)
	const check = await currentPage.evaluate(checkIndexingInBrowser, scenario)
	console.log("PDF indexing scenario passed:", scenario)
	return check
}

async function returnToReader(currentPage: Page) {
	if (sourceTab !== undefined) await currentPage.evaluate(mapPdfSource, sourceTab)
	await currentPage.goto(readerUrl)
	await currentPage.waitForFunction(
		() => document.querySelector("#status")?.textContent === "" && !!document.querySelector("iframe"),
		undefined,
		pdfWait,
	)
	returnedToReader = true
}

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
	const api = globalThis as unknown as { chrome?: typeof browser; browser?: typeof browser }
	const extensionApi = api.browser ?? api.chrome
	if (!extensionApi) throw Error("Extension API is unavailable")
	const extension = extensionApi
	const tab = await extension.tabs.getCurrent()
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

type CleanCodePdfResult = Awaited<ReturnType<typeof checkCleanCodePdfInBrowser>>

async function checkIndexingInBrowser(mode: "missing" | "selection") {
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

type ProbeWindow = Window & { browser?: typeof browser; chrome?: typeof browser }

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
	// Firefox invalidates a closed iframe's objects.
	const tab = { id: requiredTabId((await tabs.getCurrent())?.id) }
	const read = async (mode: "article" | "selection", allowError = false) => {
		// Use the production context-menu route. Direct host calls would bypass it.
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
	// Scrolling renders the page before highlight repairs its mappings.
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
		// Cross-page text includes raw headers/footers; hyphenation is asserted separately.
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
		// Lazy joins can differ in whitespace.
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
	if (!rejected.error || (await documentText()) !== partial) throw Error("Empty PDF selection started reading")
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
	if (!restart.omittedUrl) throw Error("PDF restart test did not exercise missing Tab.url")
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
		// Let the background consume the initial load event first.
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
		if (!firstResult.ok) throw Error("First native PDF read failed: " + JSON.stringify(firstResult))
		const readers = await readerMap()
		const matching = Object.entries(readers).filter(([, source]) => source === secondSource.id)
		const matchingEntry = matching[0]
		if (matching.length !== 1 || !matchingEntry)
			throw Error(
				"First native PDF read did not create one mapped reader: " +
					JSON.stringify({ first: firstResult, readers, source: await api.tabs.get(secondSource.id), sourceUrl }),
			)
		secondReader = Number(matchingEntry[0])
		// Native viewer exposes no selection position; the reader owns it.
		if (navigation(firstResult)?.searchParams.has("selection") ?? true)
			throw Error("Native PDF reading staged a selection handoff")
		const beforeRepeat = await api.tabs.get(secondReader).catch(() => null)
		const second = await invoke()
		if (!second.ok) throw Error("Second native PDF read failed: " + JSON.stringify(second))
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
		if (concurrent.some((result) => !result.ok))
			throw Error("Concurrent PDF reads failed: " + JSON.stringify(concurrent))
		const afterConcurrent = await readerMap()
		const remaining = Object.entries(afterConcurrent).filter(([, source]) => source === secondSource.id)
		const remainingEntry = remaining[0]
		if (remaining.length !== 1 || !remainingEntry || Number(remainingEntry[0]) !== secondReader)
			throw Error("Concurrent PDF reads lost their reader mapping")
		// A navigated-away tab belongs to its new page; missing URLs must not reuse it.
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

type PdfReaderState = { status: string; player: boolean }

function pdfReaderState(): PdfReaderState {
	return {
		status: document.querySelector("#status")?.textContent ?? "",
		player: !!document.querySelector("iframe"),
	}
}

function pdfReaderReady({ status, player }: PdfReaderState) {
	return (player && status === "") || (status.length > 0 && !/^(?:Opening PDF|Preparing text)/u.test(status))
}

// Callers serialize these functions. Define any helpers inside each function.
async function inspectPdf(target: string) {
	const frame = document.querySelector<HTMLIFrameElement>("iframe")
	const host = window.readAloudHost
	if (!frame || !host) throw Error("PDF reading host is unavailable")
	const session = new URL(frame.src).hash.slice(1)
	const response = await host({ session, command: "document" })
	if (!("text" in response) || typeof response.text !== "string") throw Error("PDF document text is unavailable")
	const start = response.text.indexOf(target)
	if (start < 0) throw Error("PDF fixture target is missing: " + target)
	await host({ session, command: "highlight", start, end: start + target.length })
	return {
		pages: document.querySelectorAll(".pdf-page").length,
		characters: response.text.length,
		highlighted: [...(CSS.highlights?.get("read-aloud-current-word") ?? [])]
			.map((range) => (range instanceof Range ? (range.cloneContents().textContent ?? "") : ""))
			.join(""),
		content: response.text.includes("Molecular Dynamics") && response.text.includes("Declaration"),
	}
}

async function inspectDistantPdf(target: string) {
	const frame = document.querySelector<HTMLIFrameElement>("iframe")
	const host = window.readAloudHost
	if (!frame || !host) throw Error("PDF reading host is unavailable")
	const session = new URL(frame.src).hash.slice(1)
	const response = await host({ session, command: "document" })
	if (!("text" in response) || typeof response.text !== "string") throw Error("PDF document text is unavailable")
	const start = response.text.lastIndexOf(target)
	if (start < 10_000) throw Error("Distant-page fixture missing")
	await host({ session, command: "highlight", start, end: start + target.length })
	return {
		highlighted: [...(CSS.highlights?.get("read-aloud-current-word") ?? [])]
			.map((range) => (range instanceof Range ? (range.cloneContents().textContent ?? "") : ""))
			.join(""),
		scroll: scrollY,
		textPages: [...document.querySelectorAll(".textLayer")].filter((layer) => layer.childNodes.length).length,
	}
}

async function checkPdfSpeechInBrowser(base: string) {
	const frame = document.querySelector<HTMLIFrameElement>("iframe")
	if (!frame) throw Error("PDF player is missing")
	const session = new URL(frame.src).hash.slice(1)
	const host = window.readAloudHost
	if (!host) throw Error("PDF reading host is unavailable")
	const documentResponse = await host({ session, command: "document" })
	if (!("text" in documentResponse) || typeof documentResponse.text !== "string")
		throw Error("PDF document text is unavailable")
	const full = documentResponse.text
	const start = full.indexOf("This work was supported", full.indexOf("Acknowledgements"))
	const end = full.slice(0, full.indexOf("This thesis", start)).trimEnd().length
	if (start < 0 || end <= start) throw Error("Cross-page speech fixture missing")
	await host({ session, command: "highlight", start, end })
	const range = CSS.highlights?.get("read-aloud-current-word")?.values().next().value
	if (!(range instanceof Range)) throw Error("Cross-page range could not be highlighted")
	const selection = getSelection()
	selection?.removeAllRanges()
	selection?.addRange(range)
	await host({ session, command: "selection" })
	const selectedResponse = await host({ session, command: "document" })
	if (!("text" in selectedResponse) || typeof selectedResponse.text !== "string")
		throw Error("PDF selection text is unavailable")
	const selected = selectedResponse.text
	frame.contentDocument?.querySelector<HTMLButtonElement>("#close")?.click()
	// Serialized copies cannot use imports. Read the page global instead.
	const extension = (globalThis as unknown as { chrome: typeof browser }).chrome
	const scriptUrl = new URL("pdf-speech.js", extension.runtime.getURL("/")).href
	// The generated script has no types in this file. Cast the import to the check it exports.
	const module = (await import(/* @vite-ignore */ scriptUrl)) as {
		checkSpeech: (text: string, base: string) => Promise<unknown>
	}
	return module.checkSpeech(selected, base)
}

test.describe.configure({ mode: "serial" })

test.describe("PDF probe", () => {
	test.beforeAll(async ({ extensionPage, extensionId }) => {
		test.setTimeout(suiteTimeout)
		extensionPage.on("pageerror", (error) => {
			const text = `${error.message}\n${error.stack ?? String(error)}`
			if (text.includes("chrome-extension://")) extensionExceptions.push(text)
		})
		if (!accessOnly && Bun.env.PDF_SKIP_ACCESS_CHECK !== "1") {
			const child = Bun.spawn(["bun", "--bun", "run", "playwright", "test", "e2e/pdf.spec.ts"], {
				env: { ...(Bun.env as Record<string, string | undefined>), PDF_CHECK_ACCESS_ONLY: "1" },
				stdout: "inherit",
				stderr: "inherit",
			})
			if ((await child.exited) !== 0) throw new Error("PDF permission recovery check failed")
		}
		const modelPathPart = getVoice("en_US-ljspeech-medium").url.split("/resolve/")[1]
		if (!modelPathPart) throw new Error("The pinned voice URL has no model path")
		const modelPath = modelPathPart
		const model = Bun.file(`${root}/.cache/piper/${modelPath}`)
		const config = Bun.file(`${root}/.cache/piper/${modelPath}.json`)
		const pdf = Bun.file(pdfPath)
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (request) => {
				const path = new URL(request.url).pathname
				if (speechCheck && path === "/model") return new Response(model)
				if (speechCheck && path === "/config") return new Response(config)
				return new Response(pdf, {
					headers: {
						"Content-Type": "application/pdf",
					},
				})
			},
		})
		serverUrl = server.url.href
		source =
			Bun.env.PDF_SOURCE_URL ??
			server.url.href + (Bun.env.PDF_SOURCE_PATH ?? (bookBenchmark ? "clean-code.pdf" : "thesis.pdf"))
		extensionPage.setDefaultTimeout(90_000)
		extensionPage.setDefaultNavigationTimeout(90_000)
		await extensionPage.goto("about:blank")
		readerUrl = `chrome-extension://${extensionId}/pdf.html?src=${encodeURIComponent(source)}`
		if (!accessOnly) {
			// Routing needs the source-tab id preserved in the URL.
			await extensionPage.goto(`chrome-extension://${extensionId}/voices.html`)
			const createdSource = await extensionPage.evaluate(createPdfSource, source)
			sourceTab = createdSource
			await expect.poll(() => extensionPage.evaluate(pdfSourceReady, createdSource), { timeout: 90_000 }).toBe(true)
			await extensionPage.evaluate(mapPdfSource, sourceTab)
			readerUrl += `&source=${sourceTab}`
		}
		started = performance.now()
		await extensionPage.goto(readerUrl)
		if (!accessOnly) console.log("PDF test grant:", JSON.stringify(await extensionPage.evaluate(getPdfPermissions)))
		navigationMs = performance.now() - started
		if (!accessOnly) await extensionPage.bringToFront()
	})

	test.afterAll(async () => {
		if (server) await server.stop(true)
		server = undefined
		expect(extensionExceptions, `Browser exceptions: ${extensionExceptions.join("; ")}`).toEqual([])
	})

	if (accessOnly) {
		test("PDF without site access offers an explicit permission request", async ({ extensionPage }) => {
			test.setTimeout(suiteTimeout)
			await extensionPage.waitForFunction(
				() => document.querySelector("#status")?.textContent?.startsWith("Allow access") ?? false,
				undefined,
				pdfWait,
			)
			const control = await extensionPage.evaluate(() => document.querySelector("#status button")?.textContent ?? "")
			expect(control).toBe("Allow access and open PDF")
			console.log("PDF without site access offers an explicit permission request.")
		})
	} else if (Bun.env.PDF_SMOKE === "1") {
		test("PDF smoke: first page paints and zoom works", async ({ extensionPage }) => {
			test.setTimeout(suiteTimeout)
			await extensionPage.waitForFunction(() => !!document.querySelector(".pdf-page[data-painted]"), undefined, pdfWait)
			const pages = await extensionPage.evaluate(() => document.querySelectorAll(".pdf-page").length)
			if (pages < 1) throw new Error("The PDF has no pages")
			const firstPageMs = performance.now() - started
			const zoom: PdfZoomResult = await extensionPage.evaluate(checkPdfZoomInBrowser)
			if (
				!(zoom.button > zoom.before && zoom.level === "125%") ||
				!(zoom.wheel > zoom.button) ||
				!zoom.prevented ||
				Math.abs(zoom.reset - zoom.before) > 1
			)
				throw new Error(`PDF zoom failed: ${JSON.stringify(zoom)}`)
			console.log(JSON.stringify({ source, pages, firstPageMs, zoom }))
		})
	} else {
		test("PDF player opens for the benchmark article", async ({ extensionPage }) => {
			test.setTimeout(suiteTimeout)
			let ready: PdfReaderState | undefined
			await expect
				.poll(
					async () => {
						ready = await extensionPage.evaluate<PdfReaderState>(pdfReaderState)
						return pdfReaderReady(ready)
					},
					{ timeout: 90_000 },
				)
				.toBe(true)
			if (!ready) throw new Error("The PDF player did not open")
			if (!ready.player || ready.status) throw new Error(ready.status || "The PDF player did not open")
			articleReadyMs = performance.now() - started
			console.log("PDF article ready:", JSON.stringify({ articleReadyMs }))
			expect(ready.player).toBe(true)
			expect(ready.status).toBe("")
		})

		test("Clean Code benchmark PDF text, page count, and highlight mapping", async ({ extensionPage }) => {
			test.skip(
				!bookBenchmark,
				"Clean Code benchmark only; set PDF_BENCHMARK=thesis or PDF_CHECK_SPEECH=1 for the thesis fixture",
			)
			test.setTimeout(suiteTimeout)
			result = await extensionPage.evaluate<CleanCodePdfResult>(checkCleanCodePdfInBrowser)
		})

		test("thesis benchmark PDF text, page count, and highlight mapping", async ({ extensionPage }) => {
			test.skip(bookBenchmark, "Thesis benchmark only; set PDF_BENCHMARK=thesis or PDF_CHECK_SPEECH=1")
			test.setTimeout(suiteTimeout)
			result = await extensionPage.evaluate<Awaited<ReturnType<typeof inspectPdf>>, string>(
				inspectPdf,
				"Virtual Research Environment",
			)
			if (
				result.pages !== 60 ||
				!("content" in result && result.content) ||
				result.characters < 50_000 ||
				result.highlighted !== "Virtual Research Environment"
			)
				throw new Error(`PDF benchmark failed: ${JSON.stringify(result)}`)
		})

		test("PDF paints a page and captures the reading screenshot", async ({ extensionPage }) => {
			test.setTimeout(suiteTimeout)
			await extensionPage.waitForFunction(
				() => document.querySelectorAll(".pdf-page[data-painted]").length > 0,
				undefined,
				pdfWait,
			)
			// Viewport-only screenshot, matching the evidence shape.
			await extensionPage.screenshot({ path: `${root}/.cache/product-probe/pdf-reading.png`, fullPage: false })
		})

		test("thesis distant-page PDF text maps lazily", async ({ extensionPage }) => {
			test.skip(bookBenchmark, "Thesis-only regression; set PDF_BENCHMARK=thesis or PDF_CHECK_SPEECH=1")
			test.setTimeout(suiteTimeout)
			distant = await extensionPage.evaluate<Awaited<ReturnType<typeof inspectDistantPdf>>, string>(
				inspectDistantPdf,
				"Bibliography",
			)
			if (distant && (distant.highlighted !== "Bibliography" || distant.scroll < 1000 || distant.textPages >= 60))
				throw new Error(`Lazy PDF mapping failed: ${JSON.stringify(distant)}`)
		})

		test("thesis PDF selection regressions", async ({ extensionPage }) => {
			test.skip(bookBenchmark, "Thesis-only regression; set PDF_BENCHMARK=thesis or PDF_CHECK_SPEECH=1")
			test.setTimeout(suiteTimeout)
			console.log("PDF selection regressions starting.")
			selection = await extensionPage.evaluate(checkPdfSelectionInBrowser)
			console.log("PDF selection regressions complete.")
		})

		test("thesis PDF indexing holds selection scope: missing selection", async ({ extensionPage }) => {
			test.skip(bookBenchmark, "Thesis-only regression; set PDF_BENCHMARK=thesis or PDF_CHECK_SPEECH=1")
			test.setTimeout(suiteTimeout)
			indexingChecks.push(await runIndexingScenario(extensionPage, "missing"))
		})

		test("thesis PDF indexing holds selection scope: selection during indexing", async ({ extensionPage }) => {
			test.skip(bookBenchmark, "Thesis-only regression; set PDF_BENCHMARK=thesis or PDF_CHECK_SPEECH=1")
			test.setTimeout(suiteTimeout)
			indexingChecks.push(await runIndexingScenario(extensionPage, "selection"))
		})

		test("cross-page PDF speech synthesizes and provisions the voice", async ({ extensionPage }) => {
			test.skip(!speechCheck, "Cross-page speech only with PDF_CHECK_SPEECH=1")
			test.setTimeout(suiteTimeout)
			await returnToReader(extensionPage)
			speech = await extensionPage.evaluate(checkPdfSpeechInBrowser, serverUrl)
			console.log("Cross-page neural speech:", JSON.stringify(speech))
			await extensionPage.evaluate(provisionPdfVoice, serverUrl)
			articleChecksElapsedMs = performance.now() - started
		})

		test("PDF evidence record is written", async ({ extensionContext, extensionPage }) => {
			test.skip(!result, "Benchmark PDF tests did not produce a result")
			test.setTimeout(suiteTimeout)
			if (!returnedToReader) {
				await returnToReader(extensionPage)
				articleChecksElapsedMs = performance.now() - started
			}
			if (!result) throw new Error("The PDF benchmark result is unavailable")
			let limits: string
			if (bookBenchmark)
				limits =
					"Test-only origin grant; checks full reading-text digest, body highlighting, unchanged visible header, explicit header/cross-page selections, and filtered continuation. Does not cover native menu UI, permission-dialog activation, speech quality or target-device latency."
			else if (speechCheck)
				limits =
					"Test-only host grant, cached MUNI PDF and pinned cached English model; actual CPU worker PCM and word timing validation across the acknowledgement/abstract page boundary. Does not validate physical audio quality, hardware GPU behavior, or target-device latency."
			else
				limits =
					"Checks missing-permission recovery, privileged fetch without CORS, rendering, text mapping, and the installed context-menu handler's close/reopen path with Tab.url omitted. Uses a test-only origin grant; native menu UI, activeTab grant, permission dialog, and speech are not covered."
			const record = {
				recordedAt: new Date().toISOString(),
				browser: await browserVersion(extensionContext, extensionPage),
				pdfSha256,
				...result,
				permissionRecovery,
				source: Bun.env.PDF_SOURCE_URL
					? "remote PDF source"
					: `cached ${bookBenchmark ? "Clean Code" : "MUNI thesis"} bytes served without CORS`,
				distant,
				selection,
				indexingChecks,
				speech,
				navigationMs,
				articleReadyMs,
				articleChecksElapsedMs,
				timingScope:
					"articleReadyMs measures the whole-PDF reading scope opening the player; articleChecksElapsedMs includes article/selection regression checks and is not startup latency.",
				limits,
			}
			await $`mkdir -p ${root + "/.cache/evidence"}`.quiet()
			const evidencePath = `${root}/.cache/evidence/${speechCheck ? "pdf-cross-page-speech" : "pdf-rendering"}.json`
			await Bun.write(evidencePath, JSON.stringify(record, null, 2) + "\n")
			console.log(JSON.stringify(record, null, 2))
			expect(await Bun.file(evidencePath).exists()).toBe(true)
		})

		test("local PDF opens directly or through the file picker", async ({ extensionPage, extensionId }) => {
			test.skip(Bun.env.PDF_LOCAL !== "1", "Local PDF only with PDF_LOCAL=1")
			test.skip(!result, "Benchmark PDF tests did not produce a result")
			test.setTimeout(suiteTimeout)
			if (!result) throw new Error("The PDF benchmark result is unavailable")
			const benchmarkResult = result
			await extensionPage.goto(
				`chrome-extension://${extensionId}/pdf.html?src=${encodeURIComponent(Bun.pathToFileURL(pdfPath).href)}`,
			)
			if (Bun.env.PDF_DIRECT_LOCAL !== "1") {
				let recovery: ReturnType<typeof pdfLocalRecovery> | undefined
				await expect
					.poll(
						async () => {
							recovery = await extensionPage.evaluate(pdfLocalRecovery)
							return recovery !== ""
						},
						{ timeout: 90_000 },
					)
					.toBe(true)
				if (recovery === "choose") {
					// "Choose PDF" clicks the hidden input, so Playwright intercepts its file chooser.
					const chooser = extensionPage.waitForEvent("filechooser")
					await extensionPage.evaluate(clickPdfLocalRecoveryButton)
					await (await chooser).setFiles(pdfPath)
				} else if (recovery === "instead") {
					// "Choose PDF instead" only creates the input; no chooser opens until it is clicked.
					await extensionPage.evaluate(clickPdfLocalRecoveryButton)
					await extensionPage.waitForFunction(
						() => !!document.querySelector("#status input[type=file]"),
						undefined,
						pdfWait,
					)
					await extensionPage.setInputFiles("#status input[type=file]", pdfPath)
				}
			}
			await extensionPage.waitForFunction(
				({ pages }: { pages: number }) =>
					document.querySelector("#status")?.textContent === "" &&
					document.querySelectorAll(".pdf-page").length === pages &&
					!!document.querySelector("iframe"),
				{ pages: benchmarkResult.pages },
				pdfWait,
			)
			console.log(
				Bun.env.PDF_DIRECT_LOCAL === "1"
					? "Local PDF opened directly without a file chooser."
					: "Local PDF fallback opened from a user-selected File or a direct grant.",
			)
		})
	}
})
