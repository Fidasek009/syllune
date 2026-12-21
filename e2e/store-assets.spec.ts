import type { Frame, Page } from "@playwright/test"
import type { browser } from "wxt/browser"

import { productName, productTagline } from "@/extension/brand.ts"
import { ok as assert } from "node:assert/strict"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"
import { observePlayerAudio } from "./observe-player-audio.ts"

const projectRoot = resolve(import.meta.dir, "..")
const brandOnly = process.env.STORE_ASSETS_BRAND_ONLY === "1"
let extensionSkipReason = ""
if (!process.env.GENERATE_STORE_ASSETS) extensionSkipReason = "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork"
else if (brandOnly) extensionSkipReason = "Brand-only run: unset STORE_ASSETS_BRAND_ONLY to capture extension screens"

const passage =
	"The train leaves the city behind. Beyond the window, the houses give way to fields and a narrow river. A reader folds the corner of a page, puts the book down and watches the water. There is time to finish the chapter before the next station."

const article = `<!doctype html><html lang="en"><meta charset="utf-8"><title>A seat by the window</title><style>
*{box-sizing:border-box}body{margin:0;background:#faf7f1;color:#24211e}header{padding:26px 56px;border-bottom:1px solid #dfd7ca;font:14px system-ui,sans-serif;letter-spacing:1px}main{max-width:780px;margin:65px auto;padding:0 30px}h1{font:52px Georgia,serif;letter-spacing:-1.5px;margin:16px 0 24px}p{font:23px/1.75 Georgia,serif}.note{font:14px/1.5 system-ui,sans-serif;color:#685e50}hr{border:0;border-top:1px solid #dfd7ca;margin:28px 0}
</style><header>SYLLUNE DEMO ARTICLE</header><main><p class="note">Original text for this demonstration</p><h1>A seat by the window</h1><p id="passage">${passage}</p><hr><p class="note">This paragraph is outside the selected passage.</p><p>The next stop is still a few miles away. Someone opens a notebook and writes down the name of the river.</p></main></html>`

// Playwright serializes these page functions. Keep each function self-contained.
async function startSelection(input: { url: string; voice: string }): Promise<void> {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const [tab] = await api.tabs.query({ url: input.url })
	if (tab?.id === undefined) throw new Error("Demo article tab is missing")
	await api.storage.local.set({ voice: input.voice })
	await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["/content-scripts/reader.js"] })
	await api.scripting.executeScript({
		target: { tabId: tab.id },
		func: () => {
			const paragraph = document.querySelector("#passage")
			if (!paragraph) throw new Error("Demo passage is missing")
			window.getSelection()?.selectAllChildren(paragraph)
		},
	})
	const result: unknown = await api.tabs.sendMessage(tab.id, {
		type: "start-reading",
		mode: "selection",
		reveal: false,
	})
	if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true)
		throw new Error(`Demo reader did not start: ${JSON.stringify(result)}`)
}

function downloadState(voice: string): boolean {
	const card = document.querySelector(`[data-voice="${voice}"]`)
	const error = card?.querySelector(".download-status.error")?.textContent
	if (error) throw new Error(error)
	return !!card?.querySelector(".danger")
}

function highlightedText() {
	return [...(CSS.highlights?.get("read-aloud-current-word") ?? [])]
		.map((range) => (range instanceof Range ? (range.cloneContents().textContent ?? "") : ""))
		.join("")
}

type PlaybackState = {
	played: boolean
	visibility: DocumentVisibilityState
	playLabel: string | null
	playDisabled: boolean
}

async function readPlayerState(expected: string): Promise<PlaybackState> {
	const probe = window as unknown as { __probeAudio: { elements: Array<HTMLAudioElement> } }
	const error = document.documentElement.dataset.probeError ?? document.documentElement.dataset.probeRejection
	if (error) throw new Error(error)
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const source: unknown = await api.runtime.sendMessage({
		type: "reader",
		session: location.hash.slice(1),
		command: "document",
	})
	if (!source || typeof source !== "object" || !("text" in source) || source.text !== expected)
		throw new Error("The demo reader escaped the selected passage")
	const play = document.querySelector<HTMLButtonElement>("#play")
	return {
		played: probe.__probeAudio.elements.some((audio) => audio.currentTime > 0),
		visibility: document.visibilityState,
		playLabel: play?.getAttribute("aria-label") ?? null,
		playDisabled: play?.disabled ?? true,
	}
}

function hasVisiblePlayback(value: unknown): boolean {
	return (
		!!value &&
		typeof value === "object" &&
		"played" in value &&
		value.played === true &&
		"visibility" in value &&
		value.visibility === "visible"
	)
}

// The audio probe and the localhost host grant are installed by prepareExtensionDir
// above; this helper only drives the fixture page.
async function captureStoreReading(page: Page, extensionId: string, outputPath: string): Promise<void> {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response(article, { headers: { "Content-Type": "text/html;charset=utf-8" } }),
	})
	try {
		const context = page.context()
		const serviceWorker =
			context.serviceWorkers().find((worker) => new URL(worker.url()).host === extensionId) ??
			(await context.waitForEvent("serviceworker"))
		page.setDefaultTimeout(120_000)
		page.setDefaultNavigationTimeout(60_000)
		await page.setViewportSize({ width: 1280, height: 800 })
		const voice = "en_US-ljspeech-medium"
		await page.goto(`chrome-extension://${extensionId}/voices.html`)
		await page.emulateMedia({ colorScheme: "light" })
		await expect
			.poll(() => page.evaluate((name: string) => !!document.querySelector(`[data-voice="${name}"] .primary`), voice), {
				timeout: 60_000,
			})
			.toBe(true)
		await page.locator(`[data-voice="${voice}"] .primary`).click()
		console.log(`Store reading capture: downloading ${voice} through the product control.`)
		await expect.poll(() => page.evaluate(downloadState, voice), { timeout: 180_000 }).toBe(true)
		console.log("Store reading capture: voice installed; starting the selected demo passage.")
		await page.goto(server.url.href)
		await page.bringToFront()
		await page.emulateMedia({ colorScheme: "light" })
		await serviceWorker.evaluate(startSelection, { url: server.url.href, voice })
		let foundPlayer: Frame | undefined
		await expect
			.poll(
				async () => {
					foundPlayer = page
						.frames()
						.find((frame) => frame.url().startsWith(`chrome-extension://${extensionId}/player.html`))
					return foundPlayer
				},
				{ timeout: 20_000 },
			)
			.toBeDefined()
		assert(foundPlayer, "Missing capture player target")
		const player = foundPlayer
		await expect.poll(() => player.evaluate(() => !!document.querySelector("#bar")), { timeout: 20_000 }).toBe(true)
		// A trusted click supplies user activation.
		const advancePlayer = async (action: "play" | "pause") => {
			const state = await player.evaluate(readPlayerState, passage)
			const shouldClick =
				!state.playDisabled &&
				((action === "play" && state.playLabel === "Play") || (action === "pause" && state.playLabel === "Pause"))
			if (shouldClick) await player.locator("#play").click()
			return state
		}
		console.log("Store reading capture: waiting for the local audio clock.")
		await expect.poll(async () => hasVisiblePlayback(await advancePlayer("play")), { timeout: 180_000 }).toBe(true)
		await expect.poll(async () => (await page.evaluate(highlightedText)).length > 0, { timeout: 60_000 }).toBe(true)
		assert(hasVisiblePlayback(await advancePlayer("pause")), "The demo did not play real audio in a visible tab")
		assert(await page.evaluate(highlightedText), "The paused demo has no word highlight")
		await page.screenshot({ path: outputPath })
		console.log(
			"Captured real local speech and highlighting on an original demo article; scripted entry with a localhost-only test grant.",
		)
	} finally {
		await server.stop(true)
	}
}

const brandPage = (body: string, style = "") =>
	`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}body{font-family:Arial,sans-serif}${style}</style>${body}`

// The reading capture needs the audio probe and a localhost-only host grant on
// its extension copy. The fixture installs both before launching the context.
test.use({
	prepareExtensionDir: {
		install: async (extensionDir: string) => {
			await observePlayerAudio(extensionDir)
			const manifest = await Bun.file(`${extensionDir}/manifest.json`).json()
			assert(manifest.manifest_version === 3, "Invalid capture manifest")
			manifest.host_permissions = ["http://127.0.0.1/*"]
			await Bun.write(`${extensionDir}/manifest.json`, JSON.stringify(manifest))
		},
	},
})

test.describe.configure({ mode: "serial" })

test.describe("store assets", () => {
	test.describe("brand artwork", () => {
		// Describe-level skip keeps the default run from launching any browser.
		test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")

		test("generates toolbar icons", async ({ page }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			const logo = await Bun.file(resolve(projectRoot, "assets/brand/syllune.svg")).text()
			let html = ""
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
			})
			try {
				for (const size of [16, 32, 48, 64, 96, 128]) {
					html = brandPage(logo, "svg{display:block;width:100%;height:100%}")
					await page.goto(server.url.href)
					await page.setViewportSize({ width: size, height: size })
					// omitBackground: the icons need transparency.
					await page.screenshot({
						path: resolve(projectRoot, `public/icons/icon-${size}.png`),
						omitBackground: true,
					})
				}
				await Bun.write(
					resolve(projectRoot, "store/assets/icon-128.png"),
					Bun.file(resolve(projectRoot, "public/icons/icon-128.png")),
				)
			} finally {
				await server.stop(true)
			}
		})

		test("generates promo tiles", async ({ page }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			const logo = await Bun.file(resolve(projectRoot, "assets/brand/syllune.svg")).text()
			let html = ""
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
			})
			try {
				for (const [width, height, file] of [
					[440, 280, "promo-small.png"],
					[1400, 560, "promo-marquee.png"],
				] as const) {
					const large = width > 500
					html = brandPage(
						`<div class="brand">${logo}<b>${productName}</b></div><div class="copy"><h1>${productTagline.replace(". ", ".<br>")}</h1><p>Download a voice once. Speech runs offline.</p><span>Text to speech for Chrome &amp; Firefox</span></div>${large ? `<div class="mark" aria-hidden="true">${logo}</div>` : ""}`,
						`body{background:#f5efe4;color:#24211e;padding:${large ? "40px 64px" : "22px 26px"}}.brand{display:flex;align-items:center;gap:10px;font-size:${large ? 30 : 22}px;letter-spacing:-.8px}.brand svg{width:${large ? 56 : 40}px;height:${large ? 56 : 40}px}.copy{margin-top:${large ? 64 : 28}px;position:relative;z-index:1}h1{font-family:Georgia,serif;font-size:${large ? 80 : 34}px;font-weight:400;letter-spacing:${large ? -3 : -1.1}px;line-height:1.12;margin:0 0 ${large ? 40 : 26}px}p{font-size:${large ? 23 : 13}px;margin:0 0 ${large ? 16 : 10}px}span{font-size:${large ? 16 : 11}px;color:#62594e}.mark{position:absolute;right:70px;top:108px;width:350px;transform:rotate(-8deg)}.mark svg{width:100%;height:100%}`,
					)
					await page.goto(server.url.href)
					await page.setViewportSize({ width, height })
					await page.screenshot({ path: resolve(projectRoot, `store/assets/${file}`) })
				}
			} finally {
				await server.stop(true)
			}
		})
	})

	test.describe("extension captures", () => {
		// Describe-level skip keeps the default run from launching any browser.
		test.skip(!!extensionSkipReason, extensionSkipReason)

		test("captures voices screens", async ({ extensionId, extensionPage }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			test.skip(
				process.env.STORE_ASSETS_BRAND_ONLY === "1",
				"Brand-only run: unset STORE_ASSETS_BRAND_ONLY to capture extension screens",
			)
			await extensionPage.setViewportSize({ width: 1280, height: 800 })
			await extensionPage.emulateMedia({ colorScheme: "light" })
			await extensionPage.goto(`chrome-extension://${extensionId}/voices.html`)
			await expect
				.poll(() => extensionPage.evaluate(() => document.querySelectorAll("#voices section").length), {
					timeout: 60_000,
				})
				.toBeGreaterThan(0)
			for (const [language, file] of [
				["en-US", "voices-english.png"],
				["cs-CZ", "voices-czech.png"],
			] as const) {
				await extensionPage.locator("#language").click()
				await extensionPage.locator(`#language-menu [role=option][data-value="${language}"]`).click()
				await extensionPage.evaluate(async () => {
					await document.fonts.ready
				})
				await extensionPage.screenshot({ path: resolve(projectRoot, `store/assets/${file}`) })
			}
			console.log("Captured actual voice management UI; no voices or samples downloaded.")
		})

		test("captures reading screenshot", async ({ extensionId, extensionPage }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			test.skip(
				process.env.STORE_ASSETS_BRAND_ONLY === "1",
				"Brand-only run: unset STORE_ASSETS_BRAND_ONLY to capture extension screens",
			)
			// The voice download and local synthesis exceed the default timeout.
			test.setTimeout(600_000)
			await captureStoreReading(extensionPage, extensionId, resolve(projectRoot, "store/assets/reading-selection.png"))
		})
	})
})
