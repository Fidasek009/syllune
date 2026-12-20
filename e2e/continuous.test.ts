import type { BrowserContext, Page } from "playwright"
import type { browser as extensionBrowser } from "wxt/browser"

import { copyProbeExtension, projectRoot, waitFor } from "@@/tests/support/browser.ts"
import { checkContinuousEntry, installContinuousEntryProbe } from "@@/tests/support/checks/continuous-entry.ts"
import { checkContinuousPdf } from "@@/tests/support/checks/continuous-pdf.ts"
import { observePdfIndexing } from "@@/tests/support/checks/pdf-indexing.ts"
import { extensionServiceWorkerId, launchExtensionContext } from "@@/tests/support/extension-browser.ts"
import { observeContextMenu } from "@@/tests/support/observe-context-menu.ts"
import { pageScript } from "@@/tests/support/page-script.ts"
import { $ } from "bun"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"

type Navigate = (url: string) => Promise<unknown>
type Evaluate = <T>(expression: string) => Promise<T>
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

// Try both globals: Chrome exposes `chrome` and Firefox exposes `browser`.
// The probe page may provide either name.
async function preparePdfMapping() {
	const globals = globalThis as unknown as { chrome: typeof extensionBrowser; browser?: typeof extensionBrowser }
	const api = globals.browser ?? globals.chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) throw new Error("Fixture tab unavailable")
	await api.storage.session.set({ pdfReaders: { [tab.id]: 0 } })
}

const firefox = Bun.argv.includes("--firefox")
const browser = firefox ? "firefox" : "chrome"
const timeoutMs = 120_000

describe("continuous reading", () => {
	const directory = `${projectRoot}/.cache/continuous-reading-${browser}`
	let server: ReturnType<typeof Bun.serve> | undefined
	let fixtureServerUrl = ""
	let extensionRoot = ""
	let browserVersion = ""
	let navigate: Navigate = async () => {
		throw new Error("Browser probe was not started")
	}
	let evaluate: Evaluate = async () => {
		throw new Error("Browser probe was not started")
	}
	let closeBrowser: () => Promise<void> = async () => {}
	let context: BrowserContext
	let page: Page
	let web: WebResult | undefined
	let entry: EntryResult | undefined
	let continuousPdf: PdfResult | undefined

	beforeAll(async () => {
		await copyProbeExtension(browser, directory)
		await observePdfIndexing(directory)
		await observeContextMenu(directory)
		await Bun.write(`${directory}/probe-continuous-entry.js`, pageScript(installContinuousEntryProbe))
		const playerHtml = Bun.file(`${directory}/player.html`)
		await Bun.write(
			playerHtml,
			(await playerHtml.text()).replace("<head>", '<head><script src="probe-continuous-entry.js"></script>'),
		)
		const built = await Bun.build({
			entrypoints: [`${projectRoot}/tests/support/checks/continuous-web.ts`],
			outdir: directory,
			target: "browser",
		})
		if (!built.success) throw new AggregateError(built.logs, "Web selection fixture bundling failed")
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
		const manifest = await Bun.file(`${directory}/manifest.json`).json()
		manifest.host_permissions = ["http://127.0.0.1/*"]
		await Bun.write(`${directory}/manifest.json`, JSON.stringify(manifest))

		if (!firefox) {
			context = await launchExtensionContext(directory)
			closeBrowser = async () => {
				await context.close()
			}
			try {
				extensionRoot = `chrome-extension://${await extensionServiceWorkerId(context)}`
				page = await context.newPage()
				page.setDefaultTimeout(30_000)
				page.setDefaultNavigationTimeout(30_000)
				const cdp = await context.newCDPSession(page)
				try {
					browserVersion = (await cdp.send("Browser.getVersion")).product
				} finally {
					await cdp.detach()
				}
			} catch (error) {
				await closeBrowser()
				throw error
			}
		} else {
			const profiles = `${directory}/profiles`
			await $`mkdir -p ${profiles}`.quiet()
			const driver = Bun.spawn(
				[
					Bun.env.GECKODRIVER ?? "/snap/bin/geckodriver",
					"--port",
					"0",
					"--profile-root",
					profiles,
					"--allow-system-access",
				],
				{
					stdout: "pipe",
					stderr: "pipe",
				},
			)
			let log = "",
				endpoint = "",
				session = ""
			const consume = async (stream: ReadableStream<Uint8Array>) => {
				for await (const chunk of stream) log += new TextDecoder().decode(chunk)
			}
			const readers = [consume(driver.stdout), consume(driver.stderr)]
			async function command<T>(path: string, body?: unknown, method = "POST"): Promise<T> {
				const response = await fetch(endpoint + path, {
					method,
					headers: { "Content-Type": "application/json" },
					...(body === undefined ? undefined : { body: JSON.stringify(body) }),
					signal: AbortSignal.timeout(30_000),
				})
				const result = (await response.json()) as { value: T }
				if (!response.ok) throw new Error(`WebDriver ${response.status}: ${JSON.stringify(result.value)}`)
				return result.value
			}
			closeBrowser = async () => {
				if (session) await command(`/session/${session}`, undefined, "DELETE").catch(() => {})
				driver.kill()
				await Promise.all(readers)
			}
			try {
				endpoint = await waitFor(async () => {
					if (driver.exitCode !== null) throw new Error(log)
					const match = log.match(/Listening on (127\.0\.0\.1:\d+)/u)
					return match ? `http://${match[1]}` : ""
				}, Boolean)
				const uuid = "eec065b1-d436-410e-b0c8-de2b514f8e98"
				const created = await command<{ sessionId: string; capabilities: { browserVersion: string } }>("/session", {
					capabilities: {
						alwaysMatch: {
							browserName: "firefox",
							"moz:firefoxOptions": {
								binary: Bun.env.FIREFOX_BINARY ?? "/snap/firefox/current/usr/lib/firefox/firefox",
								args: ["-headless"],
								prefs: {
									"extensions.webextensions.uuids": JSON.stringify({
										[manifest.browser_specific_settings.gecko.id]: uuid,
									}),
								},
							},
						},
					},
				})
				session = created.sessionId
				await command(`/session/${session}/moz/addon/install`, { path: directory, temporary: true })
				navigate = (url) => command(`/session/${session}/url`, { url })
				evaluate = <T>(expression: string) =>
					command<T>(`/session/${session}/execute/sync`, { script: `return (${expression});`, args: [] })
				extensionRoot = `moz-extension://${uuid}`
				browserVersion = created.capabilities.browserVersion
			} catch (error) {
				await closeBrowser()
				throw error
			}
		}
	}, timeoutMs)

	afterAll(async () => {
		try {
			await closeBrowser()
		} finally {
			await server?.stop(true)
		}
	}, timeoutMs)

	it(
		"captures continuous web selection incrementally",
		async () => {
			if (firefox) {
				await navigate(fixtureServerUrl)
				web = await waitFor(() => evaluate<WebResult>(pageScript(webResult)), Boolean)
			} else {
				await page.goto(fixtureServerUrl)
				web = await waitFor(() => page.evaluate<WebResult>(webResult), Boolean)
			}
			expect(web.selectedChromePreserved).toBe(true)
			expect(web.exactSelection).toBe(true)
			expect(web.characters).toBeGreaterThan(0)
			expect(web.parts).toBeGreaterThan(1)
			expect(web.initialCaptureMs).toBeGreaterThanOrEqual(0)
		},
		timeoutMs,
	)

	it(
		"enters continuous reading from the initial menu scope and Play selection",
		async () => {
			if (firefox) {
				await navigate(`${extensionRoot}/voices.html`)
				entry = await evaluate<EntryResult>(pageScript(checkContinuousEntry, new URL("entry", fixtureServerUrl).href))
			} else {
				await page.goto(`${extensionRoot}/voices.html`)
				entry = await page.evaluate(checkContinuousEntry, new URL("entry", fixtureServerUrl).href)
			}
			expect(entry).toEqual({ initialMenuScope: true, playSelectionScope: true, scopeTextPreserved: true })
		},
		timeoutMs,
	)

	it(
		"reads continuous PDF text while later-page indexing is held",
		async () => {
			const pdfUrl = `${extensionRoot}/pdf.html?src=${encodeURIComponent(new URL("fixture.pdf", fixtureServerUrl).href)}&source=0&probeIndexing=1`
			if (firefox) {
				await evaluate(pageScript(preparePdfMapping))
				await navigate(pdfUrl)
				const ready = await waitFor(
					() => evaluate<ReturnType<typeof pdfReady>>(pageScript(pdfReady)),
					(state) => state.ready,
				)
				expect(ready.ready).toBe(true)
				expect(ready.pages).toBeGreaterThan(0)
				continuousPdf = await evaluate<PdfResult>(pageScript(checkContinuousPdf))
			} else {
				await page.evaluate(preparePdfMapping)
				await page.goto(pdfUrl)
				const ready = await waitFor(
					() => page.evaluate(pdfReady),
					(state) => state.ready,
				)
				expect(ready.ready).toBe(true)
				expect(ready.pages).toBeGreaterThan(0)
				continuousPdf = await page.evaluate(checkContinuousPdf)
			}
			expect(continuousPdf).toMatchObject({ staleExtractionRejected: true, pagesRead: 3 })
			expect(continuousPdf.heldPages).toBeGreaterThan(0)
			expect(continuousPdf.initialCaptureMs).toBeGreaterThanOrEqual(0)
			expect(continuousPdf.replacementMs).toBeGreaterThanOrEqual(0)
		},
		timeoutMs,
	)

	it(
		"records continuous reading evidence",
		async () => {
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
		},
		timeoutMs,
	)
})
