import type { browser as extensionBrowser } from "wxt/browser"

import { $ } from "bun"

import { checkContinuousEntry, installContinuousEntryProbe } from "./check-continuous-entry.ts"
import { checkContinuousPdf } from "./check-continuous-pdf.ts"
import { observePdfIndexing } from "./check-pdf-indexing.ts"
import { observeContextMenu } from "./observe-context-menu.ts"
import { pageScript } from "./page-script.ts"
import {
	chromeExtensionId,
	closeChromeProbe,
	copyProbeExtension,
	createChromeProbe,
	projectRoot,
	waitFor,
} from "./probe-helpers.ts"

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
const directory = `${projectRoot}/.cache/continuous-reading-${browser}`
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
	entrypoints: [`${projectRoot}/scripts/check-continuous-web.ts`],
	outdir: directory,
	target: "browser",
})
if (!built.success) throw new AggregateError(built.logs, "Web selection fixture bundling failed")
const pdf = fixturePdf()
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		const path = new URL(request.url).pathname
		if (path === "/fixture.pdf") return new Response(pdf, { headers: { "Content-Type": "application/pdf" } })
		if (path === "/checks.js") return new Response(Bun.file(`${directory}/check-continuous-web.js`))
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
const manifest = await Bun.file(`${directory}/manifest.json`).json()
manifest.host_permissions = ["http://127.0.0.1/*"]
await Bun.write(`${directory}/manifest.json`, JSON.stringify(manifest))

async function check(
	navigate: (url: string) => Promise<unknown>,
	evaluate: <T>(expression: string) => Promise<T>,
	extensionRoot: string,
	browserVersion: string,
) {
	await navigate(server.url.href)
	const web = await waitFor(() => evaluate(pageScript(webResult)), Boolean)
	await navigate(`${extensionRoot}/voices.html`)
	const entry = await evaluate(pageScript(checkContinuousEntry, new URL("entry", server.url).href))
	await evaluate(pageScript(preparePdfMapping))
	await navigate(
		`${extensionRoot}/pdf.html?src=${encodeURIComponent(new URL("fixture.pdf", server.url).href)}&source=0&probeIndexing=1`,
	)
	await waitFor(
		() => evaluate<ReturnType<typeof pdfReady>>(pageScript(pdfReady)),
		(state) => state.ready,
	)
	const continuousPdf = await evaluate(pageScript(checkContinuousPdf))
	const evidence = {
		checkedAt: new Date().toISOString(),
		browser,
		browserVersion,
		web,
		entry,
		pdf: continuousPdf,
		limitations: "Fixture extraction and routing, not synthesis or target-device latency.",
	}
	await Bun.write(
		`${projectRoot}/.cache/evidence/continuous-reading-${browser}.json`,
		`${JSON.stringify(evidence, null, "\t")}\n`,
	)
	console.log(JSON.stringify(evidence))
}

try {
	if (!firefox) {
		const view = await createChromeProbe(directory, ["--no-sandbox"])
		try {
			await view.navigate("about:blank")
			const version = await view.cdp<{ product: string }>("Browser.getVersion")
			await check(
				(url) => view.navigate(url),
				(expression) => view.evaluate(expression),
				`chrome-extension://${chromeExtensionId(directory)}`,
				version.product,
			)
		} finally {
			await closeChromeProbe(view)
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
			await check(
				(url) => command(`/session/${session}/url`, { url }),
				<T>(expression: string) =>
					command<T>(`/session/${session}/execute/sync`, { script: `return (${expression});`, args: [] }),
				`moz-extension://${uuid}`,
				created.capabilities.browserVersion,
			)
		} finally {
			if (session) await command(`/session/${session}`, undefined, "DELETE").catch(() => {})
			driver.kill()
			await Promise.all(readers)
		}
	}
} finally {
	await server.stop(true)
}
