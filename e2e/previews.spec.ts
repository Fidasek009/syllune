import type { Page } from "@playwright/test"

import { voices as catalog } from "@/speech/catalog.ts"
import { projectRoot } from "@@/tools/shared/harness.ts"

import { expect, test } from "./fixtures.ts"

const voices = catalog.filter((voice) => voice.previewUrl)

const root = projectRoot
const requests: Array<string> = []
const networkFailures: Array<{ url: string | undefined; errorText: string }> = []
const retried: Array<string> = []
const exceptions: Array<string> = []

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
const waitForPreviewState = (page: Page, selector: string, expected: string) =>
	page.waitForFunction(
		({ selector: target, expected: want }: { selector: string; expected: string }) => {
			const button = document.querySelector(target)
			const state = button?.getAttribute("aria-busy") === "true" ? "loading" : button?.getAttribute("aria-pressed")
			return state === want
		},
		{ selector, expected },
	)

test.describe.configure({ mode: "serial" })

test.describe("voice previews in the packaged extension", () => {
	test.beforeAll(async ({ extensionId, extensionPage }) => {
		test.setTimeout(120_000)
		if (!voices.length) throw new Error("No catalog previews are available to verify")
		extensionPage.setDefaultTimeout(30_000)
		extensionPage.setDefaultNavigationTimeout(30_000)
		extensionPage.on("request", (request) => {
			const url = request.url()
			if (/^https?:/.test(url)) requests.push(url)
		})
		extensionPage.on("requestfailed", (request) => {
			const errorText = request.failure()?.errorText
			// Stopping a preview aborts its fetch.
			if (errorText && errorText !== "net::ERR_ABORTED") networkFailures.push({ url: request.url(), errorText })
		})
		extensionPage.on("response", (response) => {
			if (response.status() >= 400)
				networkFailures.push({ url: response.url(), errorText: `HTTP ${response.status()}` })
		})
		extensionPage.on("pageerror", (error) => {
			exceptions.push(error.stack ?? String(error))
		})
		await extensionPage.addInitScript(installPreviewAudioObservation)
		await extensionPage.goto(`chrome-extension://${extensionId}/voices.html`)
		await extensionPage.waitForFunction(
			(expected: number) => document.querySelectorAll("section").length === expected,
			catalog.length,
		)
	})

	test("packaged chrome and firefox builds contain no bundled audio", async () => {
		test.setTimeout(60_000)
		for (const browser of ["chrome", "firefox"]) {
			const build = `${root}/.output/${browser}-mv3`
			expect(await Bun.file(`${build}/manifest.json`).exists(), `Packaged build is missing: ${build}`).toBe(true)
			const packaged = await Array.fromAsync(new Bun.Glob("**/*.{wav,mp3,ogg,m4a}").scan(build))
			expect(packaged, `Bundled audio remains: ${packaged.join(", ")}`).toEqual([])
		}
	})

	test("requests no preview before Listen is pressed", () => {
		expect(requests, `Unexpected request before Listen: ${requests.join(", ")}`).toEqual([])
	})

	test("streams every catalog preview only after Listen, with a valid duration", async ({ extensionPage }) => {
		test.setTimeout(voices.length * 60_000)
		for (const voice of voices) {
			const selector = `[data-voice="${voice.id}"] [data-action="preview"]`
			for (let attempt = 0; ; attempt++) {
				await extensionPage.click(selector)
				try {
					await waitForPreviewState(extensionPage, selector, "true")
					await extensionPage.waitForFunction(
						() => ((globalThis as unknown as PreviewAudioObservation).__previewAudio?.currentTime ?? 0) > 0,
					)
					break
				} catch (cause) {
					// The network can change mid-run; retry once through the UI.
					if (
						attempt === 0 &&
						networkFailures.some(
							(failure) => failure.url === voice.previewUrl && failure.errorText === "net::ERR_NETWORK_CHANGED",
						)
					) {
						retried.push(voice.id)
						if ((await extensionPage.evaluate(previewState, selector)) !== "false") await extensionPage.click(selector)
						continue
					}
					const detail = await extensionPage.evaluate(() =>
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
			const duration = await extensionPage.evaluate(
				() => (globalThis as unknown as PreviewAudioObservation).__previewAudio?.duration ?? Number.NaN,
			)
			expect(
				Number.isFinite(duration) && duration >= 2 && duration <= 30,
				`Invalid preview duration for ${voice.id}: ${duration}`,
			).toBe(true)
			const previewUrl = voice.previewUrl
			expect(previewUrl ? requests.includes(previewUrl) : false, "Expected pinned preview URL was not requested").toBe(
				true,
			)
			if (voice === voices[0]) {
				const unchanged = await extensionPage.evaluate(previewSurvivesFilter, selector)
				expect(unchanged, "Filtering interrupted or rebuilt the playing preview").toBe(true)
			}
		}
	})

	test("stops the last preview and fetches nothing but preview audio", async ({ extensionPage }) => {
		test.setTimeout(60_000)
		const lastVoice = voices.at(-1)
		if (!lastVoice) throw new Error("No catalog previews are available to verify")
		const lastSelector = `[data-voice="${lastVoice.id}"] [data-action="preview"]`
		await extensionPage.click(lastSelector)
		await waitForPreviewState(extensionPage, lastSelector, "false")
		expect(
			requests.some((url) => !voices.some((voice) => voice.previewUrl === url)),
			"A preview fetched something other than its audio",
		).toBe(false)
	})

	test("shows Preview unavailable offline without browser exceptions", async ({ extensionContext, extensionPage }) => {
		test.setTimeout(60_000)
		await extensionContext.setOffline(true)
		try {
			const cdp = await extensionContext.newCDPSession(extensionPage)
			try {
				await cdp.send("Network.enable")
				await cdp.send("Network.setCacheDisabled", { cacheDisabled: true })
				const firstVoice = voices[0]
				if (!firstVoice) throw new Error("No catalog previews are available to verify")
				await extensionPage.click(`[data-voice="${firstVoice.id}"] [data-action="preview"]`)
				await extensionPage.waitForFunction(
					() => document.querySelector("#status")?.textContent?.includes("Preview unavailable") ?? false,
				)
			} finally {
				await cdp.detach()
			}
			expect(exceptions, `Browser exceptions: ${exceptions.join("; ")}`).toEqual([])
			console.log(
				`Both packages exclude audio. No preview prefetch. All ${voices.length} catalog samples play; switching, stop, and offline recovery pass. No model requests. Network-change retries: ${retried.length} (${retried.join(", ")}).`,
			)
		} finally {
			await extensionContext.setOffline(false)
		}
	})
})
