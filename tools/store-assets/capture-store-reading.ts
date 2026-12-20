import type { Frame, Page } from "playwright-core"
import type { browser } from "wxt/browser"

import { extensionServiceWorker, launchExtensionContext } from "@@/tools/shared/extension-browser.ts"
import { assert, copyProbeExtension, projectRoot, waitFor } from "@@/tools/shared/harness.ts"
import { observePlayerAudio } from "@@/tools/shared/observe-player-audio.ts"
import { rm } from "node:fs/promises"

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

export async function captureStoreReading(): Promise<void> {
	const extension = `${projectRoot}/.cache/store-reading-${crypto.randomUUID()}`
	await copyProbeExtension("chrome", extension)
	await observePlayerAudio(extension)
	const manifest: unknown = await Bun.file(`${extension}/manifest.json`).json()
	assert(
		manifest && typeof manifest === "object" && "manifest_version" in manifest && manifest.manifest_version === 3,
		"Invalid capture manifest",
	)
	await Bun.write(
		`${extension}/manifest.json`,
		JSON.stringify({ ...manifest, host_permissions: ["http://127.0.0.1/*"] }),
	)
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response(article, { headers: { "Content-Type": "text/html;charset=utf-8" } }),
	})
	const context = await launchExtensionContext(extension, [], { width: 1280, height: 800 })
	try {
		const serviceWorker = await extensionServiceWorker(context)
		const id = new URL(serviceWorker.url()).host
		const page: Page = await context.newPage()
		page.setDefaultTimeout(120_000)
		page.setDefaultNavigationTimeout(60_000)
		const voice = "en_US-ljspeech-medium"
		await page.goto(`chrome-extension://${id}/voices.html`)
		await page.emulateMedia({ colorScheme: "light" })
		await waitFor(
			() => page.evaluate((name: string) => !!document.querySelector(`[data-voice="${name}"] .primary`), voice),
			Boolean,
		)
		await page.click(`[data-voice="${voice}"] .primary`)
		console.log(`Store reading capture: downloading ${voice} through the product control.`)
		await waitFor(() => page.evaluate(downloadState, voice), Boolean, 180)
		console.log("Store reading capture: voice installed; starting the selected demo passage.")
		await page.goto(server.url.href)
		await page.bringToFront()
		await page.emulateMedia({ colorScheme: "light" })
		await serviceWorker.evaluate(startSelection, { url: server.url.href, voice })
		const player: Frame | undefined = await waitFor(
			async () => page.frames().find((frame) => frame.url().startsWith(`chrome-extension://${id}/player.html`)),
			Boolean,
			20,
		)
		assert(player, "Missing capture player target")
		await waitFor(() => player.evaluate(() => !!document.querySelector("#bar")), Boolean, 20)
		// Playwright's trusted click supplies the user activation the old CDP userGesture evaluate provided.
		const advancePlayer = async (action: "play" | "pause") => {
			const state = await player.evaluate(readPlayerState, passage)
			const shouldClick =
				!state.playDisabled &&
				((action === "play" && state.playLabel === "Play") || (action === "pause" && state.playLabel === "Pause"))
			if (shouldClick) await player.click("#play")
			return state
		}
		console.log("Store reading capture: waiting for the local audio clock.")
		await waitFor(() => advancePlayer("play"), hasVisiblePlayback, 180)
		await waitFor(
			() => page.evaluate(highlightedText),
			(word) => word.length > 0,
		)
		assert(hasVisiblePlayback(await advancePlayer("pause")), "The demo did not play real audio in a visible tab")
		assert(await page.evaluate(highlightedText), "The paused demo has no word highlight")
		await Bun.write(`${projectRoot}/store/assets/reading-selection.png`, await page.screenshot())
		console.log(
			"Captured real local speech and highlighting on an original demo article; scripted entry with a localhost-only test grant.",
		)
	} finally {
		await context.close()
		await server.stop(true)
		await rm(extension, { recursive: true, force: true })
	}
}
