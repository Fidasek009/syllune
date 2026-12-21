import { checkContinuousEntry, installContinuousEntryProbe } from "@@/e2e/support/checks/continuous-entry.ts"
import {
	type EntryResult,
	fixturePdf,
	pdfReady,
	type PdfResult,
	preparePdfMapping,
	type WebResult,
	webResult,
} from "@@/e2e/support/checks/continuous-fixture.ts"
import { checkContinuousPdf } from "@@/e2e/support/checks/continuous-pdf.ts"
import { copyProbeExtension, startFirefoxDriver } from "@@/e2e/support/firefox-driver.ts"
import { observeContextMenu } from "@@/e2e/support/observe-context-menu.ts"
import { observePdfIndexing } from "@@/e2e/support/observe-pdf-indexing.ts"
import { pageScript } from "@@/e2e/support/page-script.ts"
import { waitFor } from "@@/e2e/support/poll.ts"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { resolve } from "node:path"

type Navigate = (url: string) => Promise<unknown>
type Evaluate = <T>(expression: string) => Promise<T>

const projectRoot = resolve(import.meta.dir, "..")
const browser = "firefox"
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
			entrypoints: [`${projectRoot}/e2e/support/continuous-web.ts`],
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

		const uuid = "eec065b1-d436-410e-b0c8-de2b514f8e98"
		const firefoxDriver = await startFirefoxDriver({
			extensionDir: directory,
			extensionId: manifest.browser_specific_settings.gecko.id,
			extensionUuid: uuid,
			commandTimeoutMs: 30_000,
			startupTimeoutSeconds: 60,
		})
		closeBrowser = async () => {
			await firefoxDriver.close()
		}
		navigate = firefoxDriver.navigate
		evaluate = <T>(expression: string) => firefoxDriver.script<T>(expression)
		extensionRoot = `moz-extension://${uuid}`
		browserVersion = firefoxDriver.browserVersion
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
			await navigate(fixtureServerUrl)
			web = await waitFor(() => evaluate<WebResult>(pageScript(webResult)), Boolean)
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
			await navigate(`${extensionRoot}/voices.html`)
			entry = await evaluate<EntryResult>(pageScript(checkContinuousEntry, new URL("entry", fixtureServerUrl).href))
			expect(entry).toEqual({ initialMenuScope: true, playSelectionScope: true, scopeTextPreserved: true })
		},
		timeoutMs,
	)

	it(
		"reads continuous PDF text while later-page indexing is held",
		async () => {
			const pdfUrl = `${extensionRoot}/pdf.html?src=${encodeURIComponent(new URL("fixture.pdf", fixtureServerUrl).href)}&source=0&probeIndexing=1`
			await evaluate(pageScript(preparePdfMapping))
			await navigate(pdfUrl)
			const ready = await waitFor(
				() => evaluate<ReturnType<typeof pdfReady>>(pageScript(pdfReady)),
				(state) => state.ready,
			)
			expect(ready.ready).toBe(true)
			expect(ready.pages).toBeGreaterThan(0)
			continuousPdf = await evaluate<PdfResult>(pageScript(checkContinuousPdf))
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
