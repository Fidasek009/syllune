import type { ReaderCommand, ReaderResponse } from "@/reading/host.ts"
import type { browser as extensionBrowser } from "wxt/browser"

import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"
import { observeContextMenu } from "./observe-context-menu.ts"
import { observePdfIndexing } from "./observe-pdf-indexing.ts"
import { pageScript } from "./page-script.ts"

const projectRoot = resolve(import.meta.dir, "..")
const browser = "chrome"
const timeoutMs = 120_000

let extensionDirectory = ""

type WebResult = {
	initialCaptureMs: number
	characters: number
	parts: number
	selectedChromePreserved: boolean
	exactSelection: boolean
}
type EntryResult = { initialMenuScope: boolean; playSelectionScope: boolean; scopeTextPreserved: boolean }
type PdfResult = {
	initialCaptureMs: number
	replacementMs: number
	heldPages: number
	staleExtractionRejected: boolean
	pagesRead: number
}

function fixturePdf() {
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

function webResult() {
	const error = document.documentElement.dataset.error
	if (error) throw new Error(error)
	const result = document.documentElement.dataset.result
	return result ? JSON.parse(result) : null
}

function pdfReady() {
	if (document.documentElement.dataset.probeError) throw new Error(document.documentElement.dataset.probeError)
	const page = window as Window & { __pdfIndexingGate?: { held: number } }
	return {
		ready: !!page.__pdfIndexingGate && !!document.querySelector(".pdf-page .textLayer span"),
		held: page.__pdfIndexingGate?.held,
		status: document.querySelector("#status")?.textContent,
		pages: document.querySelectorAll(".pdf-page").length,
	}
}

async function preparePdfMapping() {
	const globals = globalThis as unknown as { chrome: typeof extensionBrowser; browser?: typeof extensionBrowser }
	const api = globals.browser ?? globals.chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) throw new Error("Fixture tab unavailable")
	await api.storage.session.set({ pdfReaders: { [tab.id]: 0 } })
}

function installContinuousEntryProbe() {
	const globals = globalThis as unknown as { chrome: typeof extensionBrowser; browser?: typeof extensionBrowser }
	const api = globals.browser ?? globals.chrome
	const session = location.hash.slice(1)
	const expected = "Entry word. " + "Following sentence. ".repeat(600) + "End."
	const send = (command: ReaderCommand) => api.runtime.sendMessage({ type: "reader", session, ...command })
	const errorText = (error: unknown): string => {
		if (error instanceof Error) return error.message
		return typeof error === "string" ? error : "Unknown probe error"
	}
	const report = (phase: string, error?: unknown) =>
		parent.postMessage(
			{
				type: "probe-continuous-entry",
				phase,
				...(error ? { error: errorText(error) } : undefined),
			},
			"*",
		)
	async function read(phase: string, wanted: string, command: "document" | "selection") {
		let scope = await send({ command })
		if (!scope || typeof scope.text !== "string" || !scope.text.startsWith(wanted.slice(0, 10))) return
		if (!scope.more || scope.text.length > 4001) throw new Error("Initial entry was not a bounded continuous scope")
		while (scope.more) {
			const next = await send({ command: "extend", offset: scope.text.length })
			if (next.error) throw new Error(next.error)
			scope = await send({ command: "document" })
		}
		if (scope.text !== wanted) throw new Error("The installed reader lost text after first open or Play selection")
		if ((await send({ command: "continue" })).text !== null)
			throw new Error("A completed continuous scope repeated its remainder")
		report(phase)
	}
	window.addEventListener("message", (event) => {
		if (event.source === parent && event.data?.type === "probe-continuous-play") {
			void read("selection", expected.slice(6), "selection").catch((error: unknown) => report("selection", error))
		}
	})
	void read("initial", expected, "document").catch((error: unknown) => report("initial", error))
}

async function checkContinuousEntry(sourceUrl: string) {
	const globals = globalThis as unknown as { chrome: typeof extensionBrowser; browser?: typeof extensionBrowser }
	const api = globals.browser ?? globals.chrome
	const tab = await api.tabs.create({ url: sourceUrl, active: true })
	if (tab.id === undefined) throw new Error("Source fixture tab unavailable")
	const tabId = tab.id
	const wait = () =>
		new Promise<void>((resolve) => {
			setTimeout(resolve, 25)
		})
	try {
		const deadline = performance.now() + 10_000
		while (performance.now() < deadline) {
			const current = await api.tabs.get(tabId)
			if (current.status === "complete" && current.url === sourceUrl) break
			await wait()
		}
		await api.scripting.executeScript({ target: { tabId }, files: ["/content-scripts/reader.js"] })
		const [selection] = await api.scripting.executeScript({
			target: { tabId },
			world: "MAIN",
			func: () => {
				window.addEventListener("error", (event) => {
					document.documentElement.dataset.entryError = event.message
				})
				const paragraph = document.querySelector("p")
				const node = paragraph?.firstChild
				if (!(node instanceof Text)) throw new Error("Source text unavailable")
				const select = (start: number, end: number) => {
					const range = document.createRange()
					range.setStart(node, start)
					range.setEnd(node, end)
					window.getSelection()?.removeAllRanges()
					window.getSelection()?.addRange(range)
				}
				window.addEventListener("message", (event) => {
					try {
						const frame = document.querySelector("[data-read-aloud]")?.shadowRoot?.querySelector("iframe")
						if (event.data?.type !== "probe-continuous-entry") return
						if (event.source !== frame?.contentWindow) return
						if (event.data.error) {
							document.documentElement.dataset.entryError = String(event.data.error)
							return
						}
						if (event.data.phase === "initial") {
							select(6, 10)
							frame.contentWindow?.postMessage({ type: "probe-continuous-play" }, "*")
						} else document.documentElement.dataset.entryDone = "true"
					} catch (error) {
						document.documentElement.dataset.entryError = error instanceof Error ? error.message : String(error)
					}
				})
				select(0, 5)
				return window.getSelection()?.toString()
			},
		})
		if (selection?.result !== "Entry") throw new Error("Entry selection unavailable")
		const started = await api.runtime.sendMessage({
			type: "probe-context-menu",
			tab,
			info: { menuItemId: "read-selection", pageUrl: sourceUrl },
		})
		if (!started?.ok) throw new Error(`Initial web entry failed: ${JSON.stringify(started)}`)
		const began = performance.now()
		let lastState: unknown
		while (performance.now() - began < 10_000) {
			const [state] = await api.scripting.executeScript({
				target: { tabId },
				func: () => ({
					error: document.documentElement.dataset.entryError,
					done: document.documentElement.dataset.entryDone,
					frame: !!document.querySelector("[data-read-aloud]")?.shadowRoot?.querySelector("iframe"),
				}),
			})
			lastState = state?.result
			if (state?.result?.error) throw new Error(state.result.error)
			if (state?.result?.done) return { initialMenuScope: true, playSelectionScope: true, scopeTextPreserved: true }
			await wait()
		}
		throw new Error(`Installed continuous entry did not complete: ${JSON.stringify(lastState)}`)
	} finally {
		await api.tabs.remove(tabId)
	}
}

async function checkContinuousPdf() {
	const globals = globalThis as unknown as {
		chrome: typeof extensionBrowser
		browser?: typeof extensionBrowser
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

test.use({
	prepareExtensionDir: {
		install: async (directory: string) => {
			extensionDirectory = directory
			await observePdfIndexing(directory)
			await observeContextMenu(directory)
			await Bun.write(`${directory}/probe-continuous-entry.js`, pageScript(installContinuousEntryProbe))
			const playerHtml = Bun.file(`${directory}/player.html`)
			await Bun.write(
				playerHtml,
				(await playerHtml.text()).replace("<head>", '<head><script src="probe-continuous-entry.js"></script>'),
			)
			const built = await Bun.build({
				entrypoints: [`${projectRoot}/e2e/continuous-web.page.ts`],
				outdir: directory,
				target: "browser",
			})
			if (!built.success) throw new AggregateError(built.logs, "Web selection fixture bundling failed")
			const manifest = await Bun.file(`${directory}/manifest.json`).json()
			manifest.host_permissions = ["http://127.0.0.1/*"]
			await Bun.write(`${directory}/manifest.json`, JSON.stringify(manifest))
		},
	},
})

test.describe.configure({ mode: "serial" })

test.describe("continuous reading", () => {
	let server: ReturnType<typeof Bun.serve> | undefined
	let fixtureServerUrl = ""
	let web: WebResult | undefined
	let entry: EntryResult | undefined
	let continuousPdf: PdfResult | undefined
	const extensionExceptions: Array<string> = []

	test.beforeAll(async ({ extensionPage }) => {
		test.setTimeout(timeoutMs)
		extensionPage.on("pageerror", (error) => {
			const text = error.stack ?? String(error)
			if (text.includes("chrome-extension://")) extensionExceptions.push(text)
			else console.log(`Non-extension pageerror: ${text}`)
		})
		const directory = extensionDirectory
		const pdf = fixturePdf()
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(request) {
				const path = new URL(request.url).pathname
				if (path === "/fixture.pdf") return new Response(pdf, { headers: { "Content-Type": "application/pdf" } })
				if (path === "/checks.js") return new Response(Bun.file(`${directory}/continuous-web.js`))
				if (path === "/entry")
					return new Response(
						`<!doctype html><main><p>${"Entry word. " + "Following sentence. ".repeat(600) + "End."}</p></main>`,
						{
							headers: { "Content-Type": "text/html;charset=utf-8" },
						},
					)
				return new Response('<!doctype html><body><script type="module" src="/checks.js"></script>', {
					headers: { "Content-Type": "text/html;charset=utf-8" },
				})
			},
		})
		fixtureServerUrl = server.url.href
		extensionPage.setDefaultTimeout(30_000)
		extensionPage.setDefaultNavigationTimeout(30_000)
	})

	test.afterAll(async () => {
		await server?.stop(true)
		expect(extensionExceptions, `Browser exceptions: ${extensionExceptions.join("; ")}`).toEqual([])
	})

	test("captures continuous web selection incrementally", async ({ extensionPage }) => {
		test.setTimeout(timeoutMs)
		await extensionPage.goto(fixtureServerUrl)
		await expect
			.poll(
				async () => {
					web = await extensionPage.evaluate<WebResult>(webResult)
					return web
				},
				{ timeout: 60_000 },
			)
			.toBeTruthy()
		if (!web) throw new Error("Continuous web capture did not produce a result")
		expect(web.selectedChromePreserved).toBe(true)
		expect(web.exactSelection).toBe(true)
		expect(web.characters).toBeGreaterThan(0)
		expect(web.parts).toBeGreaterThan(1)
		expect(web.initialCaptureMs).toBeGreaterThanOrEqual(0)
	})

	test("enters continuous reading from the initial menu scope and Play selection", async ({
		extensionPage,
		extensionId,
	}) => {
		test.setTimeout(timeoutMs)
		const extensionRoot = `chrome-extension://${extensionId}`
		await extensionPage.goto(`${extensionRoot}/voices.html`)
		entry = await extensionPage.evaluate(checkContinuousEntry, new URL("entry", fixtureServerUrl).href)
		expect(entry).toEqual({ initialMenuScope: true, playSelectionScope: true, scopeTextPreserved: true })
	})

	test("reads continuous PDF text while later-page indexing is held", async ({ extensionPage, extensionId }) => {
		test.setTimeout(timeoutMs)
		const extensionRoot = `chrome-extension://${extensionId}`
		const pdfUrl = `${extensionRoot}/pdf.html?src=${encodeURIComponent(new URL("fixture.pdf", fixtureServerUrl).href)}&source=0&probeIndexing=1`
		await extensionPage.evaluate(preparePdfMapping)
		await extensionPage.goto(pdfUrl)
		let ready: ReturnType<typeof pdfReady> | undefined
		await expect
			.poll(
				async () => {
					ready = await extensionPage.evaluate(pdfReady)
					return ready.ready
				},
				{ timeout: 60_000 },
			)
			.toBe(true)
		if (!ready) throw new Error("Continuous PDF fixture did not become ready")
		expect(ready.ready).toBe(true)
		expect(ready.pages).toBeGreaterThan(0)
		continuousPdf = await extensionPage.evaluate(checkContinuousPdf)
		expect(continuousPdf).toMatchObject({ staleExtractionRejected: true, pagesRead: 3 })
		expect(continuousPdf.heldPages).toBeGreaterThan(0)
		expect(continuousPdf.initialCaptureMs).toBeGreaterThanOrEqual(0)
		expect(continuousPdf.replacementMs).toBeGreaterThanOrEqual(0)
	})

	test("records continuous reading evidence", async ({ browserVersion }) => {
		test.setTimeout(timeoutMs)
		if (!web || !entry || !continuousPdf) throw new Error("Continuous reading phases did not complete")
		const evidence = {
			checkedAt: new Date().toISOString(),
			browser,
			browserVersion,
			web,
			entry,
			pdf: continuousPdf,
			limitations: "Fixture extraction and routing, not synthesis or target-device latency.",
		}
		const evidencePath = `${projectRoot}/.cache/evidence/continuous-reading-${browser}.json`
		await Bun.write(evidencePath, `${JSON.stringify(evidence, null, "\t")}\n`)
		console.log(JSON.stringify(evidence))
		expect(await Bun.file(evidencePath).json()).toEqual(evidence)
	})
})
