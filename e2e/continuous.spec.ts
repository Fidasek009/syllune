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
import { observeContextMenu } from "@@/e2e/support/observe-context-menu.ts"
import { observePdfIndexing } from "@@/e2e/support/observe-pdf-indexing.ts"
import { pageScript } from "@@/e2e/support/page-script.ts"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"

const projectRoot = resolve(import.meta.dir, "..")
const browser = "chrome"
const timeoutMs = 120_000

let extensionDirectory = ""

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
				entrypoints: [`${projectRoot}/e2e/support/continuous-web.ts`],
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
