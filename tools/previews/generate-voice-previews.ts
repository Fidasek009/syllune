import type { BrowserContext, Page } from "playwright-core"

import { catalogVoices as voices } from "@/speech/catalog.ts"
import { downloadBytes } from "@/speech/download.ts"
import {
	currentPreview,
	previewLicenseEvidence,
	type PreviewRecord,
	previewText,
	selectPreviewVoices,
} from "@@/tools/previews/voice-preview-catalog.ts"
import { extensionServiceWorkerId, launchExtensionContext } from "@@/tools/shared/extension-browser.ts"
import { copyExtension, projectRoot } from "@@/tools/shared/harness.ts"

type RenderedPreview = { audio: string; durationSeconds: number; sampleRate: number; peak: number }

// Runs in the extension page. Playwright serializes this function, so it must not reference outer scope.
async function renderVoicePreviewInPage(input: { moduleUrl: string; base: string; id: string; text: string }) {
	const loaded = (await import(input.moduleUrl)) as {
		renderVoicePreview: (base: string, id: string, text: string) => Promise<RenderedPreview>
	}
	return loaded.renderVoicePreview(input.base, input.id, input.text)
}

export async function main() {
	const args = process.argv.slice(2)
	const planOnly = args.includes("--plan")
	const recheck = args.includes("--recheck")
	const regenerate = args.includes("--regenerate")
	const ids = args.filter((arg) => !["--plan", "--recheck", "--regenerate"].includes(arg))
	const selected = selectPreviewVoices(ids.length || !planOnly ? ids : ["--all"])
	for (const voice of selected) previewText(voice)
	const directory = `${projectRoot}/voice-previews`
	const output = `${directory}/catalog.json`
	const records: Record<string, PreviewRecord> = (await Bun.file(output).exists())
		? ((await Bun.file(output).json()) as Record<string, PreviewRecord>)
		: {}
	const failures = new Map<string, string>()
	async function report() {
		const entries = await Promise.all(
			voices.map(async (voice) => {
				let status: string
				if (voice.unsupported) status = "unsupported-runtime"
				else if (failures.has(voice.id)) status = "failed"
				else status = (await currentPreview(voice, records[voice.id], directory)) ? "recorded" : "missing-or-stale"
				return {
					id: voice.id,
					locale: voice.locale,
					speaker: 0,
					modelSha256: voice.sha256,
					status,
					detail: voice.unsupported ?? failures.get(voice.id) ?? null,
				}
			}),
		)
		const summary = {
			models: entries.length,
			languages: new Set(voices.map((voice) => new Intl.Locale(voice.locale).language)).size,
			recorded: entries.filter((entry) => entry.status === "recorded").length,
			unsupported: entries.filter((entry) => entry.status === "unsupported-runtime").length,
			failed: entries.filter((entry) => entry.status === "failed").length,
			missingOrStale: entries.filter((entry) => entry.status === "missing-or-stale").length,
		}
		const path = `${projectRoot}/.cache/evidence/voice-preview-coverage.json`
		await Bun.write(
			path,
			JSON.stringify({ generatedAt: new Date().toISOString(), summary, entries }, null, "\t") + "\n",
		)
		console.log(JSON.stringify(summary))
		console.log(`Coverage: ${path}`)
	}
	if (planOnly) {
		await report()
		process.exit(0)
	}

	const extension = `${projectRoot}/.cache/own-preview-renderer`
	await copyExtension("chrome", extension)
	const build = await Bun.build({
		entrypoints: [`${projectRoot}/tools/previews/render-voice-preview.ts`],
		outdir: extension,
		naming: "render-voice-preview.js",
		target: "browser",
		format: "esm",
	})
	if (!build.success) throw new AggregateError(build.logs, "Preview renderer failed to bundle")
	const rendererHash = new Bun.CryptoHasher("sha256")
	for (const path of [
		"render-voice-preview.js",
		...(await Array.fromAsync(new Bun.Glob("runtime/**/*").scan({ cwd: extension, onlyFiles: true }))).toSorted(),
	]) {
		rendererHash.update(`${path}\0`).update(await Bun.file(`${extension}/${path}`).arrayBuffer())
	}
	const rendererSha256 = rendererHash.digest("hex")

	// Reuse one browser for the whole run because startup dominates. Each render disposes its own engine.
	let context: BrowserContext | undefined
	let page: Page | undefined
	try {
		for (const [index, voice] of selected.entries()) {
			const { id } = voice
			if (voice.unsupported && !recheck) {
				console.error(`Unsupported ${id}: ${voice.unsupported}`)
				continue
			}
			// Bundle changes alone do not invalidate a recording, so this call omits the renderer hash. Pass --regenerate to re-render.
			if (!regenerate && (await currentPreview(voice, records[id], directory))) {
				console.log(`Verified existing preview (${index + 1}/${selected.length}): ${id}`)
				continue
			}
			try {
				const cache = `${projectRoot}/.cache/own-preview-models/${id}`
				for (const [name, url, sha256, bytes] of [
					["model", voice.url, voice.sha256, voice.bytes],
					["config", voice.configUrl, voice.configHash, undefined],
				] as const) {
					const path = `${cache}/${name}`
					if (!(await Bun.file(path).exists())) {
						console.log(`Provisioning (${index + 1}/${selected.length}): ${id} ${name}`)
						const data = await downloadBytes(url, {
							signal: new AbortController().signal,
							...(bytes === undefined ? undefined : { bytes }),
							maxBytes: bytes ?? 1_000_000,
						})
						if (new Bun.CryptoHasher("sha256").update(data).digest("hex") !== sha256)
							throw new Error(`Wrong preview source: ${id} ${name}`)
						await Bun.write(path, data)
					}
					if (new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex") !== sha256)
						throw new Error(`Corrupt preview cache: ${id} ${name}`)
				}
				const server = Bun.serve({
					hostname: "127.0.0.1",
					port: 0,
					fetch(request) {
						const path = new URL(request.url).pathname
						return new Response(path === "/model" || path === "/config" ? Bun.file(`${cache}${path}`) : null, {
							status: path === "/model" || path === "/config" ? 200 : 404,
							headers: { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" },
						})
					},
				})
				try {
					if (!context || !page) {
						context = await launchExtensionContext(extension)
						page = await context.newPage()
						// Synthesis and engine load can take far longer than a click timeout.
						page.setDefaultTimeout(600_000)
						page.setDefaultNavigationTimeout(60_000)
						await page.goto(`chrome-extension://${await extensionServiceWorkerId(context)}/voices.html`)
					}
					const { audio, durationSeconds, sampleRate, peak } = await page.evaluate(renderVoicePreviewInPage, {
						moduleUrl: new URL("render-voice-preview.js", page.url()).href,
						base: server.url.href,
						id,
						text: previewText(voice),
					})
					if (!Number.isFinite(durationSeconds) || durationSeconds < 2 || durationSeconds > 30 || !(peak > 0.01))
						throw new Error(`Invalid preview audio: ${id}`)
					const data = Uint8Array.fromBase64(audio)
					await Bun.write(`${directory}/${id}.wav`, data)
					const previous = records[id]?.modelSha256 === voice.sha256 ? records[id] : undefined
					records[id] = {
						text: previewText(voice),
						...(previous?.modelTerms ? { modelTerms: previous.modelTerms } : undefined),
						...(previous?.grantUrl ? { grantUrl: previous.grantUrl } : undefined),
						licenseEvidence: previewLicenseEvidence(voice),
						modelUrl: voice.url,
						modelSha256: voice.sha256,
						configSha256: voice.configHash,
						speaker: 0,
						speed: 1,
						sampleRate,
						durationSeconds,
						audioSha256: new Bun.CryptoHasher("sha256").update(data).digest("hex"),
						rendererSha256,
						generatedAt: new Date().toISOString(),
						renderer: "Syllune CPU worker; ONNX graph instrumented for timing; original weights unchanged",
					}
					await Bun.write(output, `${JSON.stringify(records, null, "\t")}\n`)
					console.log(`Created (${index + 1}/${selected.length}): ${id}, ${durationSeconds.toFixed(1)} seconds`)
				} finally {
					await server.stop(true)
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				failures.set(id, message)
				console.error(`Failed ${id}: ${message}`)
				if (context) {
					await context.close()
					context = undefined
					page = undefined
				}
			}
		}
	} finally {
		if (context) await context.close()
	}
	await report()
	if (failures.size || (!recheck && selected.some((voice) => voice.unsupported))) process.exitCode = 1
}

if (import.meta.main) await main()
