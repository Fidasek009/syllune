import type { SpeechPerformance } from "@/speech/diagnostics.ts"
import type { BrowserContext, CDPSession, Frame, Page } from "@playwright/test"
import type { browser } from "wxt/browser"

import { readingChunks, sentenceTarget } from "@/reading/chunks.ts"
import { voices } from "@/speech/catalog.ts"
import { voiceStore } from "@/speech/voice-store.ts"
import {
	checkLiveSpeedInBrowser,
	checkSpeedPanelInBrowser,
	checkVolumeInBrowser,
} from "@@/e2e/support/checks/player-controls.ts"
import { checkAbortedVoiceDeletionInBrowser } from "@@/e2e/support/checks/voice-deletion.ts"
import { observeContextMenu } from "@@/e2e/support/observe-context-menu.ts"
import {
	recoverSelectionAfterFailure,
	recoverSelectionFromMenu,
	type RecoveryDriver,
	type SelectionScope,
	verifySelectionContinuation,
} from "@@/e2e/support/reader-scenarios.ts"
import { assert, projectRoot, waitFor } from "@@/tools/shared/harness.ts"
import { observePlayerAudio } from "@@/tools/shared/observe-player-audio.ts"
import { mkdir } from "node:fs/promises"

import { expect, test } from "./fixtures.ts"

// Product probes run real browsers, downloads, audio, and PDF loads. The old
// runner allowed each phase until its internal waits expired; 600s per test
// preserves that budget under Playwright's per-test timeout.
const probeTimeout = 600_000

async function requireBuild(browserName: "chrome") {
	const build = `${projectRoot}/.output/${browserName}-mv3/manifest.json`
	if (!(await Bun.file(build).exists()))
		throw new Error(
			`Missing ${browserName} extension build at ${build}. Run "bun run build" before the product probe; prerequisites are not optional.`,
		)
}

test.use({
	instrumentExtension: {
		install: async (extensionDir: string) => {
			await observePlayerAudio(extensionDir)
			await observeContextMenu(extensionDir)
			const manifest = await Bun.file(`${extensionDir}/manifest.json`).json()
			assert(!manifest.host_permissions?.length, "The product must not request access to all sites")
			manifest.host_permissions = ["http://127.0.0.1/*", "https://filipkrasa.salonek.org/*"]
			await Bun.write(`${extensionDir}/manifest.json`, JSON.stringify(manifest))
		},
	},
})

type HighlightRange = { start: number; end: number }

type ProbeMenuResult = { ok?: boolean; error?: string }

/** Self-contained for page.evaluate; no closure captures. */
function selectAllChildren(selector: string) {
	const element = document.querySelector(selector)
	const selection = window.getSelection()
	if (!element || !selection) throw new Error("Source selection fixture is unavailable")
	selection.selectAllChildren(element)
}

/** Self-contained for page.evaluate. */
function highlightedText() {
	return [...(CSS.highlights?.get("read-aloud-current-word") ?? [])]
		.map((range) => (range instanceof Range ? (range.cloneContents().textContent ?? "") : ""))
		.join("")
}

/** Self-contained for page.evaluate. */
function visibilityState() {
	return document.visibilityState
}

/** Self-contained for page.evaluate. */
function sourceReady() {
	return document.readyState === "complete" && !!document.querySelector("#selection")
}

/** Self-contained for page.evaluate. */
function viewIs(expected: string) {
	return document.querySelector<HTMLElement>("#bar")?.dataset.view === expected
}

/** Self-contained for page.evaluate. */
function setupIsOnlyView() {
	return (
		!!document.querySelector<HTMLElement>("#playback")?.hidden && !document.querySelector<HTMLElement>("#setup")?.hidden
	)
}

/** Self-contained for page.evaluate. */
function activeElementId() {
	return document.activeElement?.id ?? ""
}

/** Self-contained for page.evaluate. */
function barFitsViewport() {
	const bar = document.querySelector<HTMLElement>("#bar")
	return !!bar && Math.abs(innerHeight - bar.getBoundingClientRect().height) < 2
}

/** Self-contained for page.evaluate. */
function narrowBarFitsViewport() {
	const bar = document.querySelector<HTMLElement>("#bar")
	return innerWidth < 360 && !!bar && Math.abs(innerHeight - bar.getBoundingClientRect().height) < 2
}

/** Self-contained for page.evaluate. */
function barLayout() {
	return {
		width: innerWidth,
		content: document.documentElement.scrollWidth,
		height: innerHeight,
		actions: Array.from(document.querySelectorAll("button,a,input,select"))
			.filter((element) => element.getClientRects().length)
			.map((element) => element.id),
		quiet: document.querySelector("#message")?.classList.contains("quiet") ?? false,
		rateWidth: document.querySelector("#rate")?.getBoundingClientRect().width ?? 0,
		barHeight: document.querySelector("#bar")?.getBoundingClientRect().height ?? 0,
	}
}

/** Self-contained for page.evaluate. */
function speedPanelTall() {
	const bar = document.querySelector<HTMLElement>("#bar")
	return !!bar && innerHeight > bar.getBoundingClientRect().height + 50
}

/** Self-contained for page.evaluate. */
function hideSpeedPanel() {
	document.querySelector<HTMLElement>("#speed-panel")?.hidePopover()
}

/** Self-contained for page.evaluate. */
function breakEmbeddedStorage() {
	;(indexedDB as { open: unknown }).open = () => {
		throw Error("Embedded frame storage is unavailable")
	}
}

/** Self-contained for page.evaluate. */
function playerStatus() {
	return document.querySelector("#status")?.textContent ?? ""
}

/** Self-contained for page.evaluate. */
function statusIs(expected: string) {
	return (document.querySelector("#status")?.textContent ?? "") === expected
}

/** Self-contained for page.evaluate. */
function statusReady() {
	const status = document.querySelector("#status")?.textContent ?? ""
	return status.length > 0 && !status.includes("Preparing") && !status.includes("Getting")
}

/** Self-contained for page.evaluate. */
function voicePickerValue() {
	return document.querySelector<HTMLElement>("#voice")?.dataset.value ?? ""
}

/** Self-contained for page.evaluate. */
function readingWithVoice(voiceId: string) {
	return (
		document.querySelector<HTMLElement>("#voice")?.dataset.value === voiceId &&
		document.querySelector("#status")?.textContent === "Reading"
	)
}

/** Self-contained for page.evaluate. */
async function setStoredVoice(voiceId: string) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.storage.local.set({ voice: voiceId })
}

/** Self-contained for page.evaluate. */
async function setVoiceChange(change: { id: string; revision: string }) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.storage.local.set({ voiceChange: { id: change.id, deleted: true, revision: change.revision } })
}

/** Self-contained for page.evaluate. */
async function voiceChangeRevision() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const stored = (await api.storage.local.get("voiceChange")).voiceChange as { revision?: string } | undefined
	return stored?.revision ?? ""
}

/** Self-contained for page.evaluate. */
function restoreVolume() {
	const volume = document.querySelector<HTMLInputElement>("#volume")
	if (!volume) throw new Error("Volume slider is missing")
	volume.value = "100"
	volume.dispatchEvent(new Event("input"))
	volume.dispatchEvent(new Event("change"))
}

/** Self-contained for page.evaluate. */
function volumePanelClosed() {
	return !document.querySelector<HTMLElement>("#volume-panel")?.matches(":popover-open")
}

/** Self-contained for page.evaluate. */
function volumePanelClosedWithBar() {
	return (
		!document.querySelector<HTMLElement>("#volume-panel")?.matches(":popover-open") && !!document.querySelector("#bar")
	)
}

/** Self-contained for page.evaluate. */
function playLabel() {
	return document.querySelector("#play")?.getAttribute("aria-label") ?? ""
}

/** Self-contained for page.evaluate. */
function playEnabled() {
	const play = document.querySelector<HTMLButtonElement>("#play")
	return !!play && !play.disabled
}

/** Self-contained for page.evaluate. */
function messageIsQuiet() {
	return document.querySelector("#message")?.classList.contains("quiet") ?? false
}

/** Self-contained for page.evaluate. */
function countReaderHosts() {
	return document.querySelectorAll("[data-read-aloud]").length
}

/** Self-contained for page.evaluate. */
function readerGone() {
	return document.querySelector("[data-read-aloud]") === null
}

/** Self-contained for page.evaluate. */
function sourcePaddingTop() {
	return document.documentElement.style.paddingTop
}

/** Self-contained for page.evaluate. */
function setHashSection() {
	history.replaceState(null, "", "#section")
}

/** Self-contained for page.evaluate. */
function sourceHash() {
	return location.hash
}

/** Self-contained for page.evaluate (probeHighlights is installed by observeHighlightCommands). */
function highlightsStartedOrPressPlay() {
	const probe = globalThis as unknown as { probeHighlights?: Array<HighlightRange> }
	return (
		(probe.probeHighlights?.length ?? 0) > 1 ||
		(document.querySelector("#status")?.textContent ?? "").includes("Press Play")
	)
}

/** Self-contained for page.evaluate. */
function clearProbeHighlights() {
	const probe = globalThis as unknown as { probeHighlights: Array<HighlightRange> }
	probe.probeHighlights.length = 0
}

/** Self-contained for waitForFunction. */
function highlightSeen(range: HighlightRange) {
	const probe = globalThis as unknown as { probeHighlights?: Array<HighlightRange> }
	return (probe.probeHighlights ?? []).some((word) => word.start === range.start && word.end === range.end)
}

/** Self-contained for page.evaluate. */
function highlightDiagnostics() {
	const probe = globalThis as unknown as { probeHighlights: Array<HighlightRange> }
	return {
		status: document.querySelector("#status")?.textContent,
		messages: probe.probeHighlights,
		visible: document.visibilityState,
	}
}

type ProbeAudioState = {
	sources: number
	elements: Array<{ paused: boolean; currentTime: number; readyState: number }>
}

/** Self-contained for page.evaluate. */
function navigationDiagnostics() {
	const probe = globalThis as unknown as { __probeAudio: ProbeAudioState; probeHighlights: Array<HighlightRange> }
	return {
		status: document.querySelector("#status")?.textContent,
		play: document.querySelector("#play")?.getAttribute("aria-label"),
		disabled: document.querySelector<HTMLButtonElement>("#play")?.disabled,
		sources: probe.__probeAudio.sources,
		elements: probe.__probeAudio.elements.map((element) => ({
			paused: element.paused,
			time: element.currentTime,
			ready: element.readyState,
		})),
		highlights: probe.probeHighlights.slice(-10),
	}
}

/** Self-contained for page.evaluate. */
function resetHighlightProbe() {
	const probe = globalThis as unknown as { probeWords: Array<HighlightRange>; freezeOnHighlight: boolean }
	probe.probeWords.length = 0
	probe.freezeOnHighlight = true
}

/** Self-contained for waitForFunction. */
function lastProbeWordIn(range: HighlightRange) {
	const probe = globalThis as unknown as { probeWords?: Array<HighlightRange> }
	const word = probe.probeWords?.at(-1)
	return !!word && word.start >= range.start && word.end < range.end
}

/** Self-contained for page.evaluate. */
function probeAudioSources() {
	const probe = globalThis as unknown as { __probeAudio?: { sources: number } }
	return probe.__probeAudio?.sources ?? 0
}

/** Self-contained for page.evaluate. */
async function readerDocument() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return await api.runtime.sendMessage({ type: "reader", session: location.hash.slice(1), command: "document" })
}

/** Self-contained for page.evaluate. */
async function chromeReaderContract() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) return { noTab: true }
	const tabId = tab.id
	const send = (session: string, command: object) =>
		api.tabs.sendMessage(tabId, { type: "reader", session, ...command }, { frameId: 0 })
	const session = location.hash.slice(1)
	return {
		tab: tabId,
		document: await send(session, { command: "document" }),
		invalid: await send(session, { command: "highlight", start: 2, end: 1 }),
		stale: await send("stale", { command: "close" }),
	}
}

/** Self-contained for page.evaluate (installed as an init-time probe patch). */
function observeHighlightCommands() {
	const probe = globalThis as unknown as {
		chrome: typeof browser
		probeHighlights: Array<HighlightRange>
	}
	probe.probeHighlights = []
	const send = probe.chrome.tabs.sendMessage.bind(probe.chrome.tabs)
	probe.chrome.tabs.sendMessage = ((...args: Parameters<typeof send>) => {
		const message: unknown = args[1]
		if (
			message &&
			typeof message === "object" &&
			"command" in message &&
			message.command === "highlight" &&
			"start" in message &&
			"end" in message &&
			typeof message.start === "number" &&
			typeof message.end === "number"
		)
			probe.probeHighlights.push({ start: message.start, end: message.end })
		return send(...args)
	}) as typeof send
}

/** Self-contained for page.evaluate (installed as an init-time probe patch). */
function pauseOnFirstHighlight() {
	const probe = globalThis as unknown as {
		chrome: typeof browser
		probeWords: Array<HighlightRange>
		freezeOnHighlight: boolean
	}
	probe.probeWords = []
	probe.freezeOnHighlight = true
	const send = probe.chrome.tabs.sendMessage.bind(probe.chrome.tabs)
	probe.chrome.tabs.sendMessage = ((...args: Parameters<typeof send>) => {
		const message: unknown = args[1]
		if (
			message &&
			typeof message === "object" &&
			"command" in message &&
			message.command === "highlight" &&
			"start" in message &&
			"end" in message &&
			typeof message.start === "number" &&
			typeof message.end === "number" &&
			message.end > message.start
		) {
			probe.probeWords.push({ start: message.start, end: message.end })
			if (probe.freezeOnHighlight) {
				probe.freezeOnHighlight = false
				document.querySelector<HTMLButtonElement>("#play")?.click()
			}
		}
		return send(...args)
	}) as typeof send
}

/** Self-contained for page.evaluate. */
async function sendProbeMessage(message: object) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return await api.runtime.sendMessage<object, ProbeMenuResult | undefined>(message)
}

/** Self-contained for page.evaluate. */
async function injectReaderScript(tabId: number) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.scripting.executeScript({ target: { tabId }, files: ["content-scripts/reader.js"] as never })
}

/** Self-contained for page.evaluate. */
async function removeTabById(tabId: number) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.tabs.remove(tabId)
}

/** Self-contained for page.evaluate. */
async function createTabWithUrl(url: string) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const created = await api.tabs.create({ url, active: true })
	if (created.id === undefined) throw new Error("Created tab has no id")
	return { id: created.id }
}

/** Self-contained for page.evaluate. */
async function readLastSpeechPerformance() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return (await api.storage.local.get("lastSpeechPerformance")).lastSpeechPerformance as SpeechPerformance | undefined
}

test.describe.configure({ mode: "serial" })

test.describe("chrome product probe", () => {
	const root = projectRoot
	// Worker-scoped fixture state captured in beforeAll; the suite is a serial
	// narrative over one page and one extension storage, as before.
	let context!: BrowserContext
	let voicesPage!: Page
	let sourcePage!: Page
	let sourceCdp!: CDPSession
	let server!: ReturnType<typeof Bun.serve>
	let extensionIdValue = ""
	let tabId = 0
	let cold: SpeechPerformance | undefined
	let warm: SpeechPerformance | undefined
	let liveSpeed: unknown
	let recovery!: RecoveryDriver
	let recoveredScope!: SelectionScope
	let selectedText = ""
	let mdCaptureMs = 0
	let mdPlayerFrameForDeletion!: Frame
	const contexts: Array<{ id: number; origin: string; auxData?: { isDefault?: boolean } }> = []

	const findPlayerFrame = (page: Page): Frame | undefined =>
		page.frames().find((frame) => frame.url().startsWith(`chrome-extension://${extensionIdValue}/player.html`))

	const playerFrame = () => {
		const frame = findPlayerFrame(sourcePage)
		if (!frame) throw new Error("The embedded player is missing")
		return frame
	}

	const probeExtension = (message: object) => voicesPage.evaluate(sendProbeMessage, message)

	const injectReader = (id: number) => voicesPage.evaluate(injectReaderScript, id)
	const removeTab = (id: number) => voicesPage.evaluate(removeTabById, id)
	const createTab = (url: string) => voicesPage.evaluate(createTabWithUrl, url)
	const lastSpeechPerformance = () => voicesPage.evaluate(readLastSpeechPerformance)

	const assertSetupView = async (frame: Frame, message: string) => {
		assert(await frame.evaluate(setupIsOnlyView), message)
	}

	const downloadVoice = async (voiceId: string) => {
		await voicesPage.locator(`[data-voice="${voiceId}"] .primary`).click()
		await voicesPage.locator(`[data-voice="${voiceId}"] .danger`).waitFor({ timeout: 120_000 })
		assert((await voicesPage.locator("#status").textContent()) === "", "Download added a page-level success notice")
	}

	const logExceptions = (page: Page) =>
		page.on("pageerror", (error) => console.log("Browser exception:", (error.stack ?? String(error)).slice(0, 1000)))

	test.beforeAll(async ({ extensionContext, extensionPage, extensionId }) => {
		test.setTimeout(probeTimeout)
		await requireBuild("chrome")
		await mkdir(`${root}/.cache/product-probe`, { recursive: true })
		await mkdir(`${root}/.cache/evidence`, { recursive: true })
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () =>
				new Response(
					`<!doctype html><title>Reading fixture</title><nav>Navigation should not be read</nav><main><h1>Local reading</h1><p id="selection">One <em>natural voice</em> on your device. A second sentence keeps reading while you switch tabs. Your text stays private.</p><p id="warm-selection">Fresh words start a new selection. A second sentence keeps reading while you switch tabs. Your text stays private.</p>${"<p>Good design makes listening effortless. We can pause and continue without losing our place.</p>".repeat(12)}</main>`,
					{ headers: { "Content-Type": "text/html" } },
				),
		})
		context = extensionContext
		extensionIdValue = extensionId
		voicesPage = extensionPage
		voicesPage.setDefaultTimeout(30_000)
		voicesPage.setDefaultNavigationTimeout(30_000)
		logExceptions(voicesPage)
		await voicesPage.goto(`chrome-extension://${extensionId}/voices.html`)
		await voicesPage.waitForFunction(
			(expected: number) => document.querySelectorAll("section").length === expected,
			voices.length,
			{ timeout: 60_000 },
		)
		console.log("Voice catalog loaded; no model download requested.")
		await voicesPage.screenshot({ path: `${root}/.cache/product-probe/voices-compact.png` })
		await expect
			.poll(() => voicesPage.locator('#language-menu [role=option][data-value="cs-CZ"]').textContent(), {
				timeout: 60_000,
				message: "Redundant Czech region label remains",
			})
			.toBe("Czech")
		await voicesPage.evaluate(setStoredVoice, "en_US-ljspeech-medium#999")
		tabId = (await createTab(server.url.href)).id
		const foundPage = await waitFor(
			async () => context.pages().find((page) => page.url().startsWith(server.url.href)),
			(page): page is Page => page !== undefined,
			15,
		)
		assert(foundPage, "Fixture tab missing")
		sourcePage = foundPage
		sourcePage.setDefaultTimeout(30_000)
		sourcePage.setDefaultNavigationTimeout(30_000)
		logExceptions(sourcePage)
		await sourcePage.waitForFunction(sourceReady, undefined, { timeout: 60_000 })
		await injectReader(tabId)
		await sourcePage.evaluate(selectAllChildren, "#selection")
		sourceCdp = await context.newCDPSession(sourcePage)
		sourceCdp.on("Runtime.executionContextCreated", (event) => contexts.push(event.context))
		// CDP retained: collecting non-default execution contexts for the highlight
		// diagnostics below has no Playwright equivalent.
		await sourceCdp.send("Runtime.enable")
		const started = await probeExtension({
			type: "probe-context-menu",
			info: { menuItemId: "read-selection" },
			tab: { id: tabId },
		})
		assert(started?.ok, started?.error ?? "Reader did not start")
		const embeddedPlayer = await waitFor(async () => findPlayerFrame(sourcePage), Boolean, 15)
		assert(embeddedPlayer, "The embedded player target is missing")
		await sourcePage.bringToFront()
	})

	test.afterAll(async () => {
		if (server) await server.stop(true)
	})

	test("shows the no-voice setup in dark and narrow layouts", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		await frame.waitForFunction(viewIs, "setup", { timeout: 60_000 })
		await assertSetupView(frame, "No-voice state exposes empty playback controls")
		await frame.evaluate(breakEmbeddedStorage)
		for (const [name, width, dark] of [
			["setup-dark", 1000, true],
			["setup-narrow", 360, false],
		] as const) {
			await sourcePage.setViewportSize({ width, height: 600 })
			await sourcePage.emulateMedia({ colorScheme: dark ? "dark" : "light" })
			await frame.waitForFunction(barFitsViewport, undefined, { timeout: 30_000 })
			const layout = await frame.evaluate(barLayout)
			assert(
				layout.content <= layout.width && layout.height < 100 && layout.actions.join(",") === "setup,close",
				JSON.stringify(layout),
			)
			await sourcePage.screenshot({ path: `${root}/.cache/product-probe/${name}.png` })
		}
		await sourcePage.setViewportSize({ width: 1280, height: 720 })
		await sourcePage.emulateMedia({ colorScheme: "light" })
		await frame.locator("#setup").focus()
		await sourcePage.keyboard.press("Tab")
		await expect
			.poll(() => frame.evaluate(activeElementId), { timeout: 30_000, message: "Setup does not tab directly to Close" })
			.toBe("close")
		console.log("No-voice layout passed in dark and narrow views; only Choose a voice and Close are visible.")
	})

	test("downloads the English voice on explicit click", async () => {
		test.setTimeout(probeTimeout)
		await downloadVoice("en_US-ljspeech-medium")
		console.log("Explicit download passed integrity check and persisted.")
	})

	test("starts reading with the downloaded voice and highlights the source", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		await frame.waitForFunction(viewIs, "playback", { timeout: 60_000 })
		await expect
			.poll(() => frame.evaluate(voicePickerValue), {
				timeout: 60_000,
				message: "Stale preference left the voice picker empty",
			})
			.toBe("en_US-ljspeech-medium")
		const directReader = (await frame.evaluate(chromeReaderContract)) as {
			tab?: number
			document?: { text?: string }
			invalid?: { error?: string }
			stale?: { error?: string }
		}
		assert(
			directReader.tab === tabId &&
				typeof directReader.document?.text === "string" &&
				directReader.invalid?.error &&
				directReader.stale?.error,
			`Direct Chrome reader contract failed: ${JSON.stringify(directReader)}`,
		)
		await frame.evaluate(observeHighlightCommands)
		await frame.waitForFunction(statusReady, undefined, { timeout: 120_000 })
		const status = await frame.evaluate(playerStatus)
		console.log("Player status:", status)
		console.log("Visibility:", await sourcePage.evaluate(visibilityState), await frame.evaluate(visibilityState))
		assert(/Reading|Press Play/.test(status), `Player failed: ${status}`)
		await frame.waitForFunction(highlightsStartedOrPressPlay, undefined, { timeout: 5_000 })
		if ((await frame.evaluate(playerStatus)).includes("Press Play")) {
			console.log("Programmatic entry requires a trusted Play gesture; native context-menu autoplay is not covered.")
			await frame.locator("#play").click()
		}
		let highlight: string
		try {
			await expect.poll(async () => sourcePage.evaluate(highlightedText), { timeout: 10_000 }).not.toBe("")
			highlight = await sourcePage.evaluate(highlightedText)
		} catch (error) {
			console.log("Highlight diagnostics:", await frame.evaluate(highlightDiagnostics), contexts)
			for (const executionContext of contexts.filter((candidate) => !candidate.auxData?.isDefault)) {
				try {
					// CDP retained: evaluating in a non-default (isolated-world) execution
					// context by id has no Playwright API.
					const evaluated = await sourceCdp.send("Runtime.evaluate", {
						expression: "Array.from(CSS.highlights.keys())",
						contextId: executionContext.id,
						returnByValue: true,
					})
					console.log("Isolated world highlights:", evaluated.result?.value)
				} catch {
					// This context may not expose CSS highlights.
				}
			}
			await sourcePage.screenshot({ path: `${root}/.cache/product-probe/reading.png` })
			throw error
		}
		console.log("Highlighted source word:", highlight)
	})

	test("aborted and stale voice deletion retain the voice and reading", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		await voicesPage.evaluate(checkAbortedVoiceDeletionInBrowser, ["en_US-ljspeech-medium", voiceStore] as [
			string,
			typeof voiceStore,
		])
		await frame.waitForFunction(readingWithVoice, "en_US-ljspeech-medium", { timeout: 30_000 })
		assert(
			await frame.evaluate(readingWithVoice, "en_US-ljspeech-medium"),
			"An aborted deletion interrupted the installed voice",
		)
		console.log("Aborted voice deletion retained the voice and active reader without a committed notification.")
		const revision = crypto.randomUUID()
		await frame.evaluate(setVoiceChange, { id: "en_US-ljspeech-medium", revision })
		// Condition wait replacing the old fixed sleep: the stale notification is
		// only observable once its storage write is readable back.
		await expect.poll(() => frame.evaluate(voiceChangeRevision), { timeout: 5_000 }).toBe(revision)
		assert(
			await frame.evaluate(readingWithVoice, "en_US-ljspeech-medium"),
			"A stale deletion notification interrupted an installed voice",
		)
		cold = await lastSpeechPerformance()
		console.log("Cold first-buffer timings:", JSON.stringify(cold))
	})

	test("volume panel dismisses on Escape and outside click; speed changes live", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		const volume = await frame.evaluate(checkVolumeInBrowser)
		console.log("Volume controls:", JSON.stringify(volume))
		await sourcePage.screenshot({ path: `${root}/.cache/product-probe/volume-open.png` })
		await sourcePage.keyboard.press("Escape")
		await expect
			.poll(() => frame.evaluate(volumePanelClosedWithBar), {
				timeout: 30_000,
				message: "Escape closed the player instead of the volume panel",
			})
			.toBe(true)
		await frame.locator("#sound").click()
		await sourcePage.mouse.click(10, 180)
		await expect
			.poll(() => frame.evaluate(volumePanelClosed), {
				timeout: 30_000,
				message: "Clicking the source page left the volume panel open",
			})
			.toBe(true)
		await frame.evaluate(restoreVolume)
		console.log("Speed panel:", JSON.stringify(await frame.evaluate(checkSpeedPanelInBrowser, true)))
		liveSpeed = await frame.evaluate(checkLiveSpeedInBrowser)
		console.log("Live speed:", JSON.stringify(liveSpeed))
	})

	test("keeps playback bar layouts compact in dark and narrow views", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		await frame.locator("#play").click()
		for (const [name, width] of [
			["playback-dark", 1000],
			["playback-narrow", 360],
		] as const) {
			await sourcePage.setViewportSize({ width, height: 600 })
			await sourcePage.emulateMedia({ colorScheme: "dark" })
			await frame.waitForFunction(barFitsViewport, undefined, { timeout: 30_000 })
			const layout = await frame.evaluate(barLayout)
			assert(
				layout.quiet && layout.content <= layout.width && layout.height < (width > 500 ? 55 : 120),
				JSON.stringify(layout),
			)
			await sourcePage.screenshot({ path: `${root}/.cache/product-probe/${name}.png` })
			if (name === "playback-dark") {
				await frame.locator("#rate").click()
				await frame.waitForFunction(speedPanelTall, undefined, { timeout: 30_000 })
				await sourcePage.screenshot({ path: `${root}/.cache/product-probe/speed-dark.png` })
				await frame.evaluate(hideSpeedPanel)
			}
		}
		await sourcePage.setViewportSize({ width: 1280, height: 720 })
		await sourcePage.emulateMedia({ colorScheme: "light" })
		await frame.locator("#play").click()
	})

	test("hash change and toolbar activation do not restart the reader", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		const paddingBefore = await sourcePage.evaluate(sourcePaddingTop)
		const hostCountBefore = await sourcePage.evaluate(countReaderHosts)
		await sourcePage.evaluate(setHashSection)
		// Condition wait replacing the old fixed sleep: replaceState fires no
		// hashchange and the reader installs no hash listener, so wait for the
		// URL itself to take the new value, then assert the reader is intact.
		await expect.poll(() => sourcePage.evaluate(sourceHash), { timeout: 5_000 }).toBe("#section")
		assert((await sourcePage.evaluate(countReaderHosts)) === 1, "A hash change closed the reader")
		await probeExtension({ type: "probe-action-click", tab: { id: tabId } })
		assert((await sourcePage.evaluate(sourcePaddingTop)) === paddingBefore, "Toolbar activation changed page padding")
		assert((await sourcePage.evaluate(countReaderHosts)) === hostCountBefore, "Toolbar activation duplicated controls")
		const barSize = await frame.evaluate(barLayout)
		assert(
			barSize.rateWidth <= 80 && barSize.height < 140,
			`Playback controls grew unexpectedly: ${JSON.stringify(barSize)}`,
		)
		await frame.waitForFunction(playEnabled, undefined, { timeout: 30_000 })
		if ((await frame.evaluate(playLabel)) === "Pause") {
			await frame.locator("#play").click()
			await frame.waitForFunction(statusIs, "Paused", { timeout: 30_000 })
		}
	})

	test("a new selection recovers from a forced playback failure", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		recovery = {
			player: async <T>(operation: () => T | Promise<T>): Promise<T> => playerFrame().evaluate(operation),
			source: async <T>(operation: (selector: string) => T | Promise<T>, selector: string): Promise<T> =>
				sourcePage.evaluate(operation, selector),
			// A locator click is a native trusted gesture, so it supplies the user
			// activation the old CDP Runtime.evaluate userGesture click faked.
			pressPlay: async () => {
				await playerFrame().locator("#play").click()
			},
			readSelectionFromMenu: async () => {
				const result = await probeExtension({
					type: "probe-context-menu",
					tab: { id: tabId },
					info: { menuItemId: "read-selection", pageUrl: server.url.href },
				})
				assert(result?.ok, `Selection menu failed: ${JSON.stringify(result)}`)
			},
		}
		recoveredScope = await recoverSelectionAfterFailure(recovery, "#warm-selection", async () => {
			await sourcePage.setViewportSize({ width: 360, height: 600 })
			await frame.waitForFunction(narrowBarFitsViewport, undefined, { timeout: 30_000 })
			console.log(
				"Narrow error-state speed panel:",
				JSON.stringify(await frame.evaluate(checkSpeedPanelInBrowser, false)),
			)
			await sourcePage.setViewportSize({ width: 1280, height: 720 })
		})
		selectedText = recoveredScope.text
		await expect
			.poll(async () => (await lastSpeechPerformance())?.recordedAt, { timeout: 60_000 })
			.not.toBe(cold?.recordedAt)
		warm = await lastSpeechPerformance()
		console.log("Warm first-buffer timings:", JSON.stringify(warm))
		// Chrome may suspend the paused worker; its death must not evict speech.
		await frame.locator("#play").click()
		// CDP retained: Playwright has no API to stop extension service workers, and
		// serviceWorkers() cannot identify the stopped instance by target id.
		await sourceCdp.send("ServiceWorker.enable")
		const worker = (await sourceCdp.send("Target.getTargets")).targetInfos.find(
			(candidate: { type: string; url: string }) =>
				candidate.type === "service_worker" && candidate.url.startsWith(`chrome-extension://${extensionIdValue}/`),
		)
		assert(worker, "Extension service worker was not found before the restart check")
		await sourceCdp.send("ServiceWorker.stopAllWorkers")
		await expect
			.poll(
				async () =>
					(await sourceCdp.send("Target.getTargets")).targetInfos.some(
						(candidate: { targetId: string }) => candidate.targetId === worker.targetId,
					),
				{ timeout: 15_000 },
			)
			.toBe(false)
		await frame.locator("#next").click()
		await expect
			.poll(async () => (await lastSpeechPerformance())?.recordedAt, { timeout: 60_000 })
			.not.toBe(warm?.recordedAt)
		const resumed = await lastSpeechPerformance()
		assert(resumed?.reusedSession === true, "Worker shutdown evicted the paused reader's speech session")
		if ((await frame.evaluate(playLabel)) === "Play") await frame.locator("#play").click()
		console.log("Paused reader retained its speech session after service-worker termination.")
		assert(await frame.evaluate(messageIsQuiet), "Recovered player retained its error")
		console.log("A new selection recovered from a forced playback failure.")
	})

	test("sentence navigation and Play continuation after a selection finishes", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		const waitWord = async (word: string) => {
			const start = selectedText.indexOf(word)
			try {
				await frame.waitForFunction(highlightSeen, { start, end: start + word.length }, { timeout: 60_000 })
			} catch (error) {
				console.log("Navigation failure:", word, await frame.evaluate(navigationDiagnostics))
				throw error
			}
		}
		await sourcePage.evaluate(selectAllChildren, "#warm-selection")
		await frame.evaluate(clearProbeHighlights)
		const navigationReset = await probeExtension({
			type: "probe-context-menu",
			tab: { id: tabId },
			info: { menuItemId: "read-selection", pageUrl: server.url.href },
		})
		assert(navigationReset?.ok, `Selection restart failed: ${JSON.stringify(navigationReset)}`)
		await waitWord("Fresh")
		await frame.evaluate(clearProbeHighlights)
		await frame.locator("#next").click()
		await waitWord("A")
		await frame.evaluate(clearProbeHighlights)
		await frame.locator("#next").click()
		await waitWord("Your")
		await frame.evaluate(clearProbeHighlights)
		await frame.locator("#previous").click()
		await waitWord("A")
		await frame.locator("#next").click()
		await frame.evaluate(clearProbeHighlights)
		selectedText = await verifySelectionContinuation(recovery, recoveredScope)
		await waitWord("Good")
		await recoverSelectionFromMenu(recovery, "#selection")
		console.log("The context-menu command recovered the existing reader from failure.")
		await sourcePage.screenshot({ path: `${root}/.cache/product-probe/reading.png` })
		await frame.locator("#play").click()
		await expect
			.poll(() => frame.evaluate(playerStatus), { timeout: 30_000, message: "Pause state did not update" })
			.toBe("Paused")
	})

	test("close, reinjection, and tab close remove the reader and player", async () => {
		test.setTimeout(probeTimeout)
		const frame = playerFrame()
		await frame.locator("#close").click()
		await sourcePage.waitForFunction(readerGone, undefined, { timeout: 60_000 })
		for (let n = 0; n < 2; n++) await injectReader(tabId)
		await sourcePage.evaluate(selectAllChildren, "#warm-selection")
		await probeExtension({
			type: "probe-context-menu",
			info: { menuItemId: "read-selection" },
			tab: { id: tabId },
		})
		assert((await sourcePage.evaluate(countReaderHosts)) === 1, "Reinjection left stale message listeners")
		await removeTab(tabId)
		await expect
			.poll(
				() =>
					context
						.pages()
						.some((page) =>
							page
								.frames()
								.some((candidateFrame) =>
									candidateFrame.url().startsWith(`chrome-extension://${extensionIdValue}/player.html`),
								),
						),
				{ timeout: 60_000 },
			)
			.toBe(false)
	})

	test("navigates sentences on the actual MD Dash benchmark", async () => {
		test.setTimeout(probeTimeout)
		console.log("Testing sentence navigation on the actual MD Dash benchmark.")
		const mdTab = await createTab("https://filipkrasa.salonek.org/projects/md-dash/")
		const mdPage = await waitFor(
			async () => context.pages().find((page) => page.url() === "https://filipkrasa.salonek.org/projects/md-dash/"),
			(page): page is Page => page !== undefined,
		)
		assert(mdPage, "MD Dash target is missing")
		mdPage.setDefaultTimeout(30_000)
		mdPage.setDefaultNavigationTimeout(30_000)
		logExceptions(mdPage)
		await mdPage.waitForFunction(
			() =>
				document.readyState === "complete" &&
				location.href === "https://filipkrasa.salonek.org/projects/md-dash/" &&
				!!document.querySelector("main"),
			undefined,
			{ timeout: 60_000 },
		)
		await injectReader(mdTab.id)
		const captureStarted = performance.now()
		const mdStarted = await probeExtension({
			type: "probe-context-menu",
			info: { menuItemId: "read-article" },
			tab: { id: mdTab.id },
		})
		mdCaptureMs = performance.now() - captureStarted
		assert(mdStarted?.ok, mdStarted?.error ?? "MD Dash article capture failed")
		console.log("MD Dash article capture and reader creation:", mdCaptureMs.toFixed(1), "ms")
		const mdFrame = await waitFor(async () => findPlayerFrame(mdPage), Boolean)
		assert(mdFrame, "MD Dash player target is missing")
		await mdPage.bringToFront()
		await mdFrame.evaluate(pauseOnFirstHighlight)
		await mdFrame.waitForFunction(
			() => /Reading|Press Play|Paused|failed/i.test(document.querySelector("#status")?.textContent ?? ""),
			undefined,
			{ timeout: 90_000 },
		)
		const mdStatus = await mdFrame.evaluate(playerStatus)
		if (mdStatus.includes("Press Play")) await mdFrame.locator("#play").click()
		await mdFrame.waitForFunction(statusIs, "Paused", { timeout: 60_000 })
		await expect.poll(() => mdFrame.evaluate(probeAudioSources), { timeout: 90_000 }).toBeGreaterThanOrEqual(2)
		const mdSource = (await mdFrame.evaluate(readerDocument)) as { text: string }
		const mdChunks = readingChunks(mdSource.text, "en-US")
		let mdCursor = 0
		for (let n = 0; n < 5; n++) {
			mdCursor = sentenceTarget(mdChunks, mdCursor, 1)
			assert(mdCursor > 0, "MD Dash must have several sentence boundaries")
			await mdFrame.evaluate(resetHighlightProbe)
			await mdFrame.locator("#next").click()
			await mdFrame.waitForFunction(playEnabled, undefined, { timeout: 60_000 })
			await mdFrame.locator("#play").click()
			const mdChunk = mdChunks[mdCursor]
			assert(mdChunk, "MD Dash target chunk is missing")
			await mdFrame.waitForFunction(lastProbeWordIn, { start: mdChunk.start, end: mdChunk.end }, { timeout: 30_000 })
		}
		mdCursor = sentenceTarget(mdChunks, mdCursor, -1)
		assert(mdCursor > 0, "The previous MD Dash sentence should not be the article start")
		await mdFrame.evaluate(resetHighlightProbe)
		await mdFrame.locator("#previous").click()
		await mdFrame.waitForFunction(playEnabled, undefined, { timeout: 60_000 })
		await mdFrame.locator("#play").click()
		const previousMdChunk = mdChunks[mdCursor]
		assert(previousMdChunk, "MD Dash target chunk is missing")
		await mdFrame.waitForFunction(
			lastProbeWordIn,
			{ start: previousMdChunk.start, end: previousMdChunk.end },
			{ timeout: 30_000 },
		)
		await mdPage.screenshot({ path: `${root}/.cache/product-probe/md-dash.png` })
		console.log("MD Dash next/previous navigation passed without restarting at the article beginning.")
		// The deletion test closes this player through its frame; keep it reachable.
		mdPlayerFrameForDeletion = mdFrame
	})

	test("deleting the last voice restores setup and writes evidence", async ({ browserVersion }) => {
		test.setTimeout(probeTimeout)
		await voicesPage.locator("section .danger").first().click()
		await voicesPage.locator("section .danger").waitFor({ state: "detached" })
		await mdPlayerFrameForDeletion.waitForFunction(viewIs, "setup", { timeout: 60_000 })
		await assertSetupView(mdPlayerFrameForDeletion, "Deleting the last voice did not restore setup")
		await mdPlayerFrameForDeletion.locator("#close").click()
		console.log("Pause, close, and voice deletion passed.")
		await Bun.write(
			`${root}/.cache/evidence/chrome-product.json`,
			JSON.stringify(
				{
					recordedAt: new Date().toISOString(),
					browser: browserVersion,
					voice: "en_US-ljspeech-medium",
					performance: {
						cold,
						warm,
						mdCaptureMs,
						liveSpeed,
						caveat:
							"Development VM first-buffer readiness, not target-hardware audible latency; warm uses a different opening sentence in the same live engine.",
					},
					passed: [
						"no-voice state hides unusable controls",
						"live voice installation and deletion transitions",
						"stale voice preference recovery",
						"extension-owned storage despite unavailable iframe storage",
						"explicit download",
						"integrity",
						"model storage",
						"compact language and voice labels",
						"volume output gain, mute, persistence, no synthesis restart, and keyboard dismissal",
						"floating speed and volume panels leave bar height unchanged",
						"Play and background context-menu commands recover from playback failure",
						"local speech",
						"word highlighting",
						"Play replaces the previous scope with the current selection",
						"selection completion followed by Play continuation into the following text",
						"pause",
						"close",
						"delete",
						"repeat activation without padding changes or duplicate controls",
						"next/previous sentence",
						"actual MD Dash article sentence navigation",
					],
					limitations: [
						"Scripted entry with test-only localhost and MD Dash grants; native activeTab/context-menu activation not tested",
						"Trusted Play gesture supplied if autoplay is blocked",
						"GPU, Windows, target-device performance, and audio quality not tested",
					],
				},
				null,
				2,
			) + "\n",
		)
	})
})
