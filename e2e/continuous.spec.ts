import type { browser as extensionBrowser } from "wxt/browser"

import { checkContinuousEntry, installContinuousEntryProbe } from "@@/e2e/support/checks/continuous-entry.ts"
import { checkContinuousPdf } from "@@/e2e/support/checks/continuous-pdf.ts"
import { observeContextMenu } from "@@/e2e/support/observe-context-menu.ts"
import { observePdfIndexing } from "@@/e2e/support/observe-pdf-indexing.ts"
import { projectRoot, waitFor } from "@@/tools/shared/harness.ts"
import { pageScript } from "@@/tools/shared/page-script.ts"

import { expect, test } from "./fixtures.ts"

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

const browser = "chrome"
const timeoutMs = 120_000

let extensionDirectory = ""

test.use({
	instrumentExtension: {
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

	test.beforeAll(async ({ extensionPage }) => {
		test.setTimeout(timeoutMs)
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
	})

	test("captures continuous web selection incrementally", async ({ extensionPage }) => {
		test.setTimeout(timeoutMs)
		await extensionPage.goto(fixtureServerUrl)
		web = await waitFor(() => extensionPage.evaluate<WebResult>(webResult), Boolean)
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
		const ready = await waitFor(
			() => extensionPage.evaluate(pdfReady),
			(state) => state.ready,
		)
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
