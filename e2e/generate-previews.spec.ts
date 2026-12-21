// Set GENERATE_PREVIEWS=1 to render missing or stale previews. Current previews skip
// unless PREVIEW_FORCE=1. PREVIEW_VOICES (comma-separated ids) limits a run to a subset.
// Set PREVIEW_PACKAGE=1 to stage the delivery files, or PREVIEW_PIN_REVISION to a full
// published 40-hex commit to pin.
import { productName } from "@/extension/brand.ts"
import { catalogVoices, type Voice } from "@/speech/catalog.ts"
import { downloadBytes } from "@/speech/download.ts"
import {
	currentPreview,
	previewLicenseEvidence,
	type PreviewRecord,
	previewText,
	selectPreviewVoices,
} from "@@/tests/support/voice-preview-catalog.ts"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import pLimit from "p-limit"

import { expect, test } from "./fixtures.ts"

const projectRoot = resolve(import.meta.dir, "..")
const supportedVoices = catalogVoices.filter((voice) => !voice.unsupported)
const previewVoiceIds = process.env.PREVIEW_VOICES?.split(",")
	.map((id) => id.trim())
	.filter(Boolean)
const selectedVoices = previewVoiceIds?.length ? selectPreviewVoices(previewVoiceIds) : catalogVoices
const forcePreviews = process.env.PREVIEW_FORCE === "1"
const directory = `${projectRoot}/voice-previews`
const catalogPath = `${directory}/catalog.json`

let records: Record<string, PreviewRecord> = {}
const failures = new Map<string, string>()
let rendererSha: string | undefined

type RenderedPreview = { audio: string; durationSeconds: number; sampleRate: number; peak: number }

// Runs in the extension page. Playwright serializes this function, so it must not reference outer scope.
async function renderVoicePreviewInPage(input: { moduleUrl: string; base: string; id: string; text: string }) {
	const loaded = (await import(input.moduleUrl)) as {
		renderVoicePreview: (base: string, id: string, text: string) => Promise<RenderedPreview>
	}
	return loaded.renderVoicePreview(input.base, input.id, input.text)
}

// Hash the built renderer bytes (not its source) so a change in bundle output invalidates stale previews.
async function rendererSha256() {
	if (rendererSha) return rendererSha
	const hash = new Bun.CryptoHasher("sha256")
	const buildDir = await mkdtemp(join(tmpdir(), "syllune-renderer-hash-"))
	try {
		const built = await Bun.build({
			entrypoints: [`${projectRoot}/e2e/render-voice-preview.page.ts`],
			outdir: buildDir,
			naming: "render-voice-preview.js",
			target: "browser",
			format: "esm",
		})
		if (!built.success) throw new AggregateError(built.logs, "Preview renderer failed to bundle")
		hash.update("render-voice-preview.js\0").update(await Bun.file(`${buildDir}/render-voice-preview.js`).arrayBuffer())
	} finally {
		await rm(buildDir, { recursive: true, force: true })
	}
	const runtimeRoot = `${projectRoot}/.output/chrome-mv3`
	const runtimeFiles = (
		await Array.fromAsync(new Bun.Glob("runtime/**/*").scan({ cwd: runtimeRoot, onlyFiles: true }))
	).toSorted()
	for (const path of runtimeFiles)
		hash.update(`${path}\0`).update(await Bun.file(`${runtimeRoot}/${path}`).arrayBuffer())
	rendererSha = hash.digest("hex")
	return rendererSha
}

async function provisionPreviewModel(voice: Voice) {
	const cache = `${projectRoot}/.cache/own-preview-models/${voice.id}`
	for (const [name, url, sha256, bytes] of [
		["model", voice.url, voice.sha256, voice.bytes],
		["config", voice.configUrl, voice.configHash, undefined],
	] as const) {
		const path = `${cache}/${name}`
		if (!(await Bun.file(path).exists())) {
			const data = await downloadBytes(url, {
				signal: new AbortController().signal,
				...(bytes === undefined ? undefined : { bytes }),
				maxBytes: bytes ?? 1_000_000,
			})
			if (new Bun.CryptoHasher("sha256").update(data).digest("hex") !== sha256)
				throw new Error(`Wrong preview source: ${voice.id} ${name}`)
			await Bun.write(path, data)
		}
		if (new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex") !== sha256)
			throw new Error(`Corrupt preview cache: ${voice.id} ${name}`)
	}
	return cache
}

test.use({
	prepareExtensionDir: {
		install: async (destination: string) => {
			const built = await Bun.build({
				entrypoints: [`${projectRoot}/e2e/render-voice-preview.page.ts`],
				outdir: destination,
				naming: "render-voice-preview.js",
				target: "browser",
				format: "esm",
			})
			if (!built.success) throw new AggregateError(built.logs, "Preview renderer failed to bundle")
		},
	},
})

test.describe("generate voice previews", () => {
	test.beforeAll(async () => {
		records = (await Bun.file(catalogPath).exists())
			? ((await Bun.file(catalogPath).json()) as Record<string, PreviewRecord>)
			: {}
	})

	test.afterAll(async () => {
		if (!process.env.GENERATE_PREVIEWS) return
		const entries = await Promise.all(
			catalogVoices.map(async (voice) => {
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
			languages: new Set(catalogVoices.map((voice) => new Intl.Locale(voice.locale).language)).size,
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
	})

	test.describe("render previews", () => {
		// Describe-level skip keeps the default run from launching any browser.
		test.skip(!process.env.GENERATE_PREVIEWS, "Set GENERATE_PREVIEWS=1 to render voice previews")

		for (const voice of selectedVoices) {
			test(`renders preview ${voice.id}`, async ({ extensionId, extensionPage }) => {
				if (voice.unsupported) test.skip(true, voice.unsupported)
				test.setTimeout(600_000)
				if (!forcePreviews && (await currentPreview(voice, records[voice.id], directory)))
					test.skip(true, "already rendered; set PREVIEW_FORCE=1 to re-render")
				try {
					const cache = await provisionPreviewModel(voice)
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
						extensionPage.setDefaultTimeout(600_000)
						extensionPage.setDefaultNavigationTimeout(60_000)
						await extensionPage.goto(`chrome-extension://${extensionId}/voices.html`)
						const { audio, durationSeconds, sampleRate, peak } = await extensionPage.evaluate(
							renderVoicePreviewInPage,
							{
								moduleUrl: new URL("render-voice-preview.js", extensionPage.url()).href,
								base: server.url.href,
								id: voice.id,
								text: previewText(voice),
							},
						)
						if (!Number.isFinite(durationSeconds) || durationSeconds < 2 || durationSeconds > 30 || !(peak > 0.01))
							throw new Error(`Invalid preview audio: ${voice.id}`)
						const data = Uint8Array.fromBase64(audio)
						await Bun.write(`${directory}/${voice.id}.wav`, data)
						const previous = records[voice.id]?.modelSha256 === voice.sha256 ? records[voice.id] : undefined
						records[voice.id] = {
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
							rendererSha256: await rendererSha256(),
							generatedAt: new Date().toISOString(),
							renderer: "Syllune CPU worker; ONNX graph instrumented for timing; original weights unchanged",
						}
						await Bun.write(catalogPath, `${JSON.stringify(records, null, "\t")}\n`)
						console.log(`Created preview ${voice.id}, ${durationSeconds.toFixed(1)} seconds`)
					} finally {
						await server.stop(true)
					}
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error)
					failures.set(voice.id, message)
					throw error instanceof Error ? error : new Error(message)
				}
			})
		}
	})

	test.describe("package previews", () => {
		// Describe-level skip keeps the default run from staging delivery files.
		test.skip(process.env.PREVIEW_PACKAGE !== "1", "Set PREVIEW_PACKAGE=1 to package voice previews for delivery")

		test("package voice previews for delivery", async () => {
			test.setTimeout(600_000)
			const packaged = (await Bun.file(catalogPath).json()) as Record<string, PreviewRecord>
			for (const voice of supportedVoices) {
				if (!(await currentPreview(voice, packaged[voice.id], directory)))
					throw new Error(`Missing or stale original preview: ${voice.id}; regenerate before publishing`)
			}
			const destination = `${projectRoot}/.cache/preview-delivery`
			await rm(`${destination}/samples`, { recursive: true, force: true })
			await mkdir(`${destination}/samples`, { recursive: true })
			const hashes: Record<string, string> = {}
			for (const voice of supportedVoices) {
				const record = packaged[voice.id]
				if (!record) throw new Error(`Missing voice preview record: ${voice.id}`)
				await Bun.write(`${destination}/samples/${voice.id}.wav`, Bun.file(`${directory}/${voice.id}.wav`))
				hashes[voice.id] = record.audioSha256
			}
			await Bun.write(`${destination}/catalog.json`, JSON.stringify(packaged, null, "\t") + "\n")
			await Bun.write(`${destination}/texts.json`, Bun.file(`${directory}/texts.json`))
			await Bun.write(`${destination}/LICENSE`, Bun.file(`${projectRoot}/LICENSE`))
			await Bun.write(
				`${destination}/README.md`,
				`# ${productName} original voice previews\n\n${supportedVoices.length} locally synthesized recordings of original ${productName} texts.\n\nThese files are delivered separately from the extension and fetched only when you press a voice's play icon. Each released extension pins a specific commit of this branch. No upstream sample recordings or Wikipedia text are copied. No model weights or executable code are hosted here.\n\nOriginal texts and ${productName} contributions are MIT; see LICENSE. Model terms remain separate: catalog.json preserves the exact model/config/audio hashes, speaker zero, speed, original text, renderer and available model-card evidence for each recording. It does not declare every model or output unrestricted. Kasandra medium credits Ondřej Šimek under CC BY 4.0 (https://huggingface.co/rhasspy/piper-voices/discussions/93). Full model/source details: https://github.com/Fidasek009/syllune/blob/main/docs/licensing.md.\n`,
			)
			expect(Object.keys(hashes).length).toBe(supportedVoices.length)
			console.log(`Packaged ${Object.keys(hashes).length} original previews in ${destination}`)
		})
	})

	test.describe("pin previews", () => {
		// Describe-level skip keeps the default run from fetching published previews.
		test.skip(
			!/^[a-f0-9]{40}$/.test(process.env.PREVIEW_PIN_REVISION ?? ""),
			"Set PREVIEW_PIN_REVISION to a full published 40-hex commit to verify and pin voice previews",
		)

		test("verify and pin published voice previews", async () => {
			const revision = process.env.PREVIEW_PIN_REVISION ?? ""
			test.setTimeout(600_000)
			const hashes: Record<string, string> = {}
			for (const voice of supportedVoices) {
				const record = records[voice.id]
				if (!record) throw new Error(`Missing voice preview record: ${voice.id}`)
				hashes[voice.id] = record.audioSha256
			}
			const limit = pLimit(6)
			const entries = Object.entries(hashes)
			await Promise.all(
				entries.map(([id, expected]) =>
					limit(async () => {
						const response = await fetch(
							`https://raw.githubusercontent.com/Fidasek009/syllune/${revision}/samples/${id}.wav`,
							{ signal: AbortSignal.timeout(30_000) },
						)
						if (!response.ok || response.headers.get("access-control-allow-origin") !== "*")
							throw new Error(`Original preview not publicly playable: ${id} (${response.status})`)
						if (new Bun.CryptoHasher("sha256").update(await response.arrayBuffer()).digest("hex") !== expected)
							throw new Error(`Published recording differs from verified original: ${id}`)
					}),
				),
			)
			await Bun.write(
				join(projectRoot, "src/speech/previews.json"),
				JSON.stringify({ revision, recordings: hashes }, null, "\t") + "\n",
			)
			expect(Object.keys(hashes).length).toBe(supportedVoices.length)
			console.log(`Verified and pinned all ${entries.length} original previews to ${revision}`)
		})
	})
})
