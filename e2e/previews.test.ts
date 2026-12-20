import type { BrowserContext, Page } from "playwright"

import { voices as catalog } from "@/speech/catalog.ts"
import { copyProbeExtension, projectRoot } from "@@/tests/support/browser.ts"
import { extensionServiceWorkerId, launchExtensionContext } from "@@/tests/support/extension-browser.ts"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"

const voices = catalog.filter((voice) => voice.previewUrl)

const root = projectRoot
const extension = `${root}/.cache/preview-probe`
const requests: Array<string> = []
const networkFailures: Array<{ url: string | undefined; errorText: string }> = []
const retried: Array<string> = []
const exceptions: Array<string> = []
let context: BrowserContext
let page: Page

type PreviewAudioObservation = {
	__previewFailures: Array<{ url: string; error: string; media?: string }>
	__previewAudio?: HTMLAudioElement
}

function installPreviewAudioObservation() {
	const probe = globalThis as unknown as typeof globalThis & PreviewAudioObservation
	probe.__previewFailures = []
	probe.Audio = new Proxy(probe.Audio, {
		construct(target, args) {
			const audio = Reflect.construct(target, args) as HTMLAudioElement
			probe.__previewAudio = audio
			const play = audio.play.bind(audio)
			audio.play = () =>
				play().catch((error: unknown) => {
					probe.__previewFailures.push({
						url: audio.currentSrc,
						error: String(error),
						...(audio.error ? { media: audio.error.message } : undefined),
					})
					throw error
				})
			return audio
		},
	})
}

function previewSurvivesFilter(selector: string) {
	const button = document.querySelector<HTMLButtonElement>(selector)
	const search = document.querySelector<HTMLInputElement>("#search")
	const section = button?.closest("section")
	if (!button || !search || !section) throw Error("Preview controls are missing")
	search.value = "no matching voice"
	search.dispatchEvent(new Event("input", { bubbles: true }))
	const filtered = section.hidden && button.getAttribute("aria-pressed") === "true"
	search.value = ""
	search.dispatchEvent(new Event("input", { bubbles: true }))
	return (
		filtered &&
		button === document.querySelector(selector) &&
		!section.hidden &&
		button.getAttribute("aria-pressed") === "true"
	)
}

function previewState(selector: string) {
	const button = document.querySelector(selector)
	return button?.getAttribute("aria-busy") === "true" ? "loading" : button?.getAttribute("aria-pressed")
}

// waitForFunction resolves on any truthy return, so compare the state inside the page.
const waitForPreviewState = (selector: string, expected: string) =>
	page.waitForFunction(
		({ selector: target, expected: want }: { selector: string; expected: string }) => {
			const button = document.querySelector(target)
			const state = button?.getAttribute("aria-busy") === "true" ? "loading" : button?.getAttribute("aria-pressed")
			return state === want
		},
		{ selector, expected },
	)

describe("voice previews in the packaged extension", () => {
	beforeAll(async () => {
		if (!voices.length) throw new Error("No catalog previews are available to verify")
		await copyProbeExtension("chrome", extension)
		context = await launchExtensionContext(extension)
		const id = await extensionServiceWorkerId(context)
		page = await context.newPage()
		page.setDefaultTimeout(30_000)
		page.setDefaultNavigationTimeout(30_000)
		page.on("request", (request) => {
			const url = request.url()
			if (/^https?:/.test(url)) requests.push(url)
		})
		page.on("requestfailed", (request) => {
			const errorText = request.failure()?.errorText
			// Stopping a preview aborts its fetch; CDP reported those failures as canceled.
			if (errorText && errorText !== "net::ERR_ABORTED") networkFailures.push({ url: request.url(), errorText })
		})
		page.on("response", (response) => {
			if (response.status() >= 400)
				networkFailures.push({ url: response.url(), errorText: `HTTP ${response.status()}` })
		})
		page.on("pageerror", (error) => {
			exceptions.push(error.stack ?? String(error))
		})
		await page.addInitScript(installPreviewAudioObservation)
		await page.goto(`chrome-extension://${id}/voices.html`)
		await page.waitForFunction(
			(expected: number) => document.querySelectorAll("section").length === expected,
			catalog.length,
		)
	}, 120_000)

	afterAll(async () => {
		if (context) await context.close()
	})

	it("packaged chrome and firefox builds contain no bundled audio", async () => {
		for (const browser of ["chrome", "firefox"]) {
			const build = `${root}/.output/${browser}-mv3`
			expect(await Bun.file(`${build}/manifest.json`).exists(), `Packaged build is missing: ${build}`).toBe(true)
			const packaged = await Array.fromAsync(new Bun.Glob("**/*.{wav,mp3,ogg,m4a}").scan(build))
			expect(packaged, `Bundled audio remains: ${packaged.join(", ")}`).toEqual([])
		}
	}, 60_000)

	it("requests no preview before Listen is pressed", () => {
		expect(requests, `Unexpected request before Listen: ${requests.join(", ")}`).toEqual([])
	})

	it(
		"streams every catalog preview only after Listen, with a valid duration",
		async () => {
			for (const voice of voices) {
				const selector = `[data-voice="${voice.id}"] [data-action="preview"]`
				for (let attempt = 0; ; attempt++) {
					await page.click(selector)
					try {
						await waitForPreviewState(selector, "true")
						await page.waitForFunction(
							() => ((globalThis as unknown as PreviewAudioObservation).__previewAudio?.currentTime ?? 0) > 0,
						)
						break
					} catch (cause) {
						// The VM network can change during a run. Retry once through the UI. A second failure fails this test.
						if (
							attempt === 0 &&
							networkFailures.some(
								(failure) => failure.url === voice.previewUrl && failure.errorText === "net::ERR_NETWORK_CHANGED",
							)
						) {
							retried.push(voice.id)
							if ((await page.evaluate(previewState, selector)) !== "false") await page.click(selector)
							continue
						}
						const detail = await page.evaluate(() =>
							JSON.stringify({
								status: document.querySelector("#status")?.textContent,
								failures: (globalThis as unknown as PreviewAudioObservation).__previewFailures,
							}),
						)
						throw new Error(`Preview failed for ${voice.id}: ${detail}; network: ${JSON.stringify(networkFailures)}`, {
							cause,
						})
					}
				}
				const duration = await page.evaluate(
					() => (globalThis as unknown as PreviewAudioObservation).__previewAudio?.duration ?? Number.NaN,
				)
				expect(
					Number.isFinite(duration) && duration >= 2 && duration <= 30,
					`Invalid preview duration for ${voice.id}: ${duration}`,
				).toBe(true)
				const previewUrl = voice.previewUrl
				expect(
					previewUrl ? requests.includes(previewUrl) : false,
					"Expected pinned preview URL was not requested",
				).toBe(true)
				if (voice === voices[0]) {
					const unchanged = await page.evaluate(previewSurvivesFilter, selector)
					expect(unchanged, "Filtering interrupted or rebuilt the playing preview").toBe(true)
				}
			}
		},
		voices.length * 60_000,
	)

	it("stops the last preview and fetches nothing but preview audio", async () => {
		const lastVoice = voices.at(-1)
		if (!lastVoice) throw new Error("No catalog previews are available to verify")
		const lastSelector = `[data-voice="${lastVoice.id}"] [data-action="preview"]`
		await page.click(lastSelector)
		await waitForPreviewState(lastSelector, "false")
		expect(
			requests.some((url) => !voices.some((voice) => voice.previewUrl === url)),
			"A preview fetched something other than its audio",
		).toBe(false)
	}, 60_000)

	it("shows Preview unavailable offline without browser exceptions", async () => {
		await context.setOffline(true)
		const cdp = await context.newCDPSession(page)
		await cdp.send("Network.enable")
		await cdp.send("Network.setCacheDisabled", { cacheDisabled: true })
		const firstVoice = voices[0]
		if (!firstVoice) throw new Error("No catalog previews are available to verify")
		await page.click(`[data-voice="${firstVoice.id}"] [data-action="preview"]`)
		await page.waitForFunction(
			() => document.querySelector("#status")?.textContent?.includes("Preview unavailable") ?? false,
		)
		await cdp.detach()
		expect(exceptions, `Browser exceptions: ${exceptions.join("; ")}`).toEqual([])
		console.log(
			`Both packages exclude audio. No preview prefetch. All ${voices.length} catalog samples play; switching, stop, and offline recovery pass. No model requests. Network-change retries: ${retried.length} (${retried.join(", ")}).`,
		)
	}, 60_000)
})
