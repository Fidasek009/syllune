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
import { checkCleanCodePdfInBrowser, type CleanCodePdfResult } from "@@/e2e/support/checks/clean-code-pdf.ts"
import { checkIndexingInBrowser } from "@@/e2e/support/checks/pdf-indexing.ts"
import { checkPdfSelectionInBrowser } from "@@/e2e/support/checks/pdf-selection.ts"
import { checkPdfSpeechInBrowser } from "@@/e2e/support/checks/pdf-speech.ts"
import { observeContextMenu } from "@@/e2e/support/observe-context-menu.ts"
import { observePdfIndexing } from "@@/e2e/support/observe-pdf-indexing.ts"
import { observePlayerAudio } from "@@/e2e/support/observe-player-audio.ts"
import {
	inspectDistantPdf,
	inspectPdf,
	pdfReaderReady,
	type PdfReaderState,
	pdfReaderState,
} from "@@/e2e/support/pdf-page.ts"
import { $ } from "bun"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"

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
					entrypoints: [`${root}/e2e/support/checks/pdf-speech.ts`],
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
