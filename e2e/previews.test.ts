import { voices as catalog } from "@/speech/catalog.ts"
import {
	chromeExtensionId,
	closeChromeProbe,
	copyProbeExtension,
	createChromeProbe,
	projectRoot,
	waitFor as poll,
} from "@@/tests/support/browser.ts"
import { pageScript } from "@@/tests/support/page-script.ts"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"

const voices = catalog.filter((voice) => voice.previewUrl)

const root = projectRoot
const extension = `${root}/.cache/preview-probe`
const requests: Array<string> = []
const networkFailures: Array<{ url: string | undefined; errorText: string }> = []
const requestUrls = new Map<string, string>()
const retried: Array<string> = []
const exceptions: Array<string> = []
let view: Bun.WebView

const waitFor = (expression: string, accept: (value: string) => boolean) =>
	poll(() => view.evaluate<string>(expression), accept, 30)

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

describe("voice previews in the packaged extension", () => {
	beforeAll(async () => {
		if (!voices.length) throw new Error("No catalog previews are available to verify")
		await copyProbeExtension("chrome", extension)
		// Disposable fixture profile; this VM cannot launch Chromium's OS sandbox.
		view = await createChromeProbe(extension, ["--headless=new", "--no-sandbox"])
		await view.navigate("about:blank")
		await view.cdp("Network.enable")
		await view.cdp("Page.addScriptToEvaluateOnNewDocument", {
			source: pageScript(installPreviewAudioObservation),
		})
		// Bun types WebView events as plain Event. CDP payloads arrive untyped in event.data.
		view.addEventListener("Runtime.exceptionThrown", (event: any) => {
			exceptions.push(JSON.stringify(event.data.exceptionDetails))
		})
		view.addEventListener("Network.requestWillBeSent", (event: any) => {
			const url = event.data.request.url
			requestUrls.set(event.data.requestId, url)
			if (/^https?:/.test(url)) requests.push(url)
		})
		view.addEventListener("Network.loadingFailed", (event: any) => {
			if (!event.data.canceled)
				networkFailures.push({ url: requestUrls.get(event.data.requestId), errorText: event.data.errorText })
		})
		view.addEventListener("Network.responseReceived", (event: any) => {
			if (event.data.response.status >= 400)
				networkFailures.push({ url: event.data.response.url, errorText: `HTTP ${event.data.response.status}` })
		})
		const id = chromeExtensionId(extension)
		await view.navigate(`chrome-extension://${id}/voices.html`)
		await view.cdp("Page.bringToFront")
		await waitFor("String(document.querySelectorAll('section').length)", (value) => value === String(catalog.length))
	}, 120_000)

	afterAll(async () => {
		if (view) await closeChromeProbe(view)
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
					await view.cdp("Runtime.evaluate", {
						expression: `document.querySelector(${JSON.stringify(selector)}).click()`,
						userGesture: true,
					})
					try {
						await waitFor(pageScript(previewState, selector), (value) => value === "true")
						await waitFor("String(globalThis.__previewAudio?.currentTime ?? 0)", (value) => Number(value) > 0)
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
							if ((await view.evaluate<string>(pageScript(previewState, selector))) !== "false")
								await view.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
							continue
						}
						const detail = await view.evaluate<string>(
							"JSON.stringify({status:document.querySelector('#status').textContent,failures:globalThis.__previewFailures})",
						)
						throw new Error(`Preview failed for ${voice.id}: ${detail}; network: ${JSON.stringify(networkFailures)}`, {
							cause,
						})
					}
				}
				const duration = await view.evaluate<number>("globalThis.__previewAudio.duration")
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
					const unchanged = await view.evaluate<boolean>(pageScript(previewSurvivesFilter, selector))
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
		await view.evaluate(`document.querySelector(${JSON.stringify(lastSelector)}).click()`)
		await waitFor(pageScript(previewState, lastSelector), (value) => value === "false")
		expect(
			requests.some((url) => !voices.some((voice) => voice.previewUrl === url)),
			"A preview fetched something other than its audio",
		).toBe(false)
	}, 60_000)

	it("shows Preview unavailable offline without browser exceptions", async () => {
		await view.cdp("Network.emulateNetworkConditions", {
			offline: true,
			latency: 0,
			downloadThroughput: 0,
			uploadThroughput: 0,
		})
		await view.cdp("Network.setCacheDisabled", { cacheDisabled: true })
		const firstVoice = voices[0]
		if (!firstVoice) throw new Error("No catalog previews are available to verify")
		await view.cdp("Runtime.evaluate", {
			expression: `document.querySelector(${JSON.stringify(`[data-voice="${firstVoice.id}"] [data-action="preview"]`)}).click()`,
			userGesture: true,
		})
		await waitFor("document.querySelector('#status').textContent", (value) => value.includes("Preview unavailable"))
		expect(exceptions, `Browser exceptions: ${exceptions.join("; ")}`).toEqual([])
		console.log(
			`Both packages exclude audio. No preview prefetch. All ${voices.length} catalog samples play; switching, stop, and offline recovery pass. No model requests. Network-change retries: ${retried.length} (${retried.join(", ")}).`,
		)
	}, 60_000)
})
