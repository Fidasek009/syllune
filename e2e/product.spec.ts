import type { SpeechPerformance } from "@/speech/diagnostics.ts"
import type { BrowserContext, CDPSession, Frame, Page } from "@playwright/test"
import type { browser } from "wxt/browser"

import { playbackCopy } from "@/playback/copy.ts"
import { readingChunks, sentenceTarget } from "@/reading/chunks.ts"
import { voices } from "@/speech/catalog.ts"
import { voiceStore } from "@/speech/voice-store.ts"
import { ok as assert } from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"
import { observeContextMenu } from "./observe-context-menu.ts"
import { observePlayerAudio, type ProbeWindow } from "./observe-player-audio.ts"

// Real downloads, audio and PDF loads exceed Playwright's default timeout.
const probeTimeout = 600_000
const projectRoot = resolve(import.meta.dir, "..")

async function requireBuild(browserName: "chrome") {
	const build = `${projectRoot}/.output/${browserName}-mv3/manifest.json`
	if (!(await Bun.file(build).exists()))
		throw new Error(
			`Missing ${browserName} extension build at ${build}. Run "bun run build" before the product probe; prerequisites are not optional.`,
		)
}

test.use({
	prepareExtensionDir: {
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

type SelectionScope = { text: string; session: string }

type ProbeMenuResult = { ok?: boolean; error?: string }

/** Self-contained for page.evaluate; no closure captures. */
function selectAllChildren(selector: string) {
	const element = document.querySelector(selector)
	const selection = window.getSelection()
	if (!element || !selection) throw new Error("Source selection fixture is unavailable")
	selection.selectAllChildren(element)
}

function highlightedText() {
	return [...(CSS.highlights?.get("read-aloud-current-word") ?? [])]
		.map((range) => (range instanceof Range ? (range.cloneContents().textContent ?? "") : ""))
		.join("")
}

function visibilityState() {
	return document.visibilityState
}

function sourceReady() {
	return document.readyState === "complete" && !!document.querySelector("#selection")
}

function viewIs(expected: string) {
	return document.querySelector<HTMLElement>("#bar")?.dataset.view === expected
}

function setupIsOnlyView() {
	return (
		!!document.querySelector<HTMLElement>("#playback")?.hidden && !document.querySelector<HTMLElement>("#setup")?.hidden
	)
}

function activeElementId() {
	return document.activeElement?.id ?? ""
}

function barFitsViewport() {
	const bar = document.querySelector<HTMLElement>("#bar")
	return !!bar && Math.abs(innerHeight - bar.getBoundingClientRect().height) < 2
}

function narrowBarFitsViewport() {
	const bar = document.querySelector<HTMLElement>("#bar")
	return innerWidth < 360 && !!bar && Math.abs(innerHeight - bar.getBoundingClientRect().height) < 2
}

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

function speedPanelTall() {
	const bar = document.querySelector<HTMLElement>("#bar")
	return !!bar && innerHeight > bar.getBoundingClientRect().height + 50
}

function hideSpeedPanel() {
	document.querySelector<HTMLElement>("#speed-panel")?.hidePopover()
}

function breakEmbeddedStorage() {
	;(indexedDB as { open: unknown }).open = () => {
		throw Error("Embedded frame storage is unavailable")
	}
}

function playerStatus() {
	return document.querySelector("#status")?.textContent ?? ""
}

function statusIs(expected: string) {
	return (document.querySelector("#status")?.textContent ?? "") === expected
}

function statusReady() {
	const status = document.querySelector("#status")?.textContent ?? ""
	return status.length > 0 && !status.includes("Preparing") && !status.includes("Getting")
}

function voicePickerValue() {
	return document.querySelector<HTMLElement>("#voice")?.dataset.value ?? ""
}

function readingWithVoice(voiceId: string) {
	return (
		document.querySelector<HTMLElement>("#voice")?.dataset.value === voiceId &&
		document.querySelector("#status")?.textContent === "Reading"
	)
}

async function setStoredVoice(voiceId: string) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.storage.local.set({ voice: voiceId })
}

async function setVoiceChange(change: { id: string; revision: string }) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.storage.local.set({ voiceChange: { id: change.id, deleted: true, revision: change.revision } })
}

async function voiceChangeRevision() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const stored = (await api.storage.local.get("voiceChange")).voiceChange as { revision?: string } | undefined
	return stored?.revision ?? ""
}

function restoreVolume() {
	const volume = document.querySelector<HTMLInputElement>("#volume")
	if (!volume) throw new Error("Volume slider is missing")
	volume.value = "100"
	volume.dispatchEvent(new Event("input"))
	volume.dispatchEvent(new Event("change"))
}

function volumePanelClosed() {
	return !document.querySelector<HTMLElement>("#volume-panel")?.matches(":popover-open")
}

function volumePanelClosedWithBar() {
	return (
		!document.querySelector<HTMLElement>("#volume-panel")?.matches(":popover-open") && !!document.querySelector("#bar")
	)
}

function playLabel() {
	return document.querySelector("#play")?.getAttribute("aria-label") ?? ""
}

function playEnabled() {
	const play = document.querySelector<HTMLButtonElement>("#play")
	return !!play && !play.disabled
}

function messageIsQuiet() {
	return document.querySelector("#message")?.classList.contains("quiet") ?? false
}

function countReaderHosts() {
	return document.querySelectorAll("[data-read-aloud]").length
}

function readerGone() {
	return document.querySelector("[data-read-aloud]") === null
}

function sourcePaddingTop() {
	return document.documentElement.style.paddingTop
}

function setHashSection() {
	history.replaceState(null, "", "#section")
}

function sourceHash() {
	return location.hash
}

/** probeHighlights is installed by observeHighlightCommands. */
function highlightsStartedOrPressPlay() {
	const probe = globalThis as unknown as { probeHighlights?: Array<HighlightRange> }
	return (
		(probe.probeHighlights?.length ?? 0) > 1 ||
		(document.querySelector("#status")?.textContent ?? "").includes("Press Play")
	)
}

function clearProbeHighlights() {
	const probe = globalThis as unknown as { probeHighlights: Array<HighlightRange> }
	probe.probeHighlights.length = 0
}

function highlightSeen(range: HighlightRange) {
	const probe = globalThis as unknown as { probeHighlights?: Array<HighlightRange> }
	return (probe.probeHighlights ?? []).some((word) => word.start === range.start && word.end === range.end)
}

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

function resetHighlightProbe() {
	const probe = globalThis as unknown as { probeWords: Array<HighlightRange>; freezeOnHighlight: boolean }
	probe.probeWords.length = 0
	probe.freezeOnHighlight = true
}

function lastProbeWordIn(range: HighlightRange) {
	const probe = globalThis as unknown as { probeWords?: Array<HighlightRange> }
	const word = probe.probeWords?.at(-1)
	return !!word && word.start >= range.start && word.end < range.end
}

function probeAudioSources() {
	const probe = globalThis as unknown as { __probeAudio?: { sources: number } }
	return probe.__probeAudio?.sources ?? 0
}

async function readerDocument() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return await api.runtime.sendMessage({ type: "reader", session: location.hash.slice(1), command: "document" })
}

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

async function sendProbeMessage(message: object) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return await api.runtime.sendMessage<object, ProbeMenuResult | undefined>(message)
}

async function injectReaderScript(tabId: number) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.scripting.executeScript({ target: { tabId }, files: ["content-scripts/reader.js"] as never })
}

async function removeTabById(tabId: number) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	await api.tabs.remove(tabId)
}

async function createTabWithUrl(url: string) {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const created = await api.tabs.create({ url, active: true })
	if (created.id === undefined) throw new Error("Created tab has no id")
	return { id: created.id }
}

async function readLastSpeechPerformance() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	return (await api.storage.local.get("lastSpeechPerformance")).lastSpeechPerformance as SpeechPerformance | undefined
}

// Requires active playback; drivers check keyboard dismissal.
async function verifyVolume() {
	const probeWindow = window as ProbeWindow
	const settle = async (predicate: () => boolean) => {
		const deadline = performance.now() + 1500
		while (!predicate() && performance.now() < deadline)
			await new Promise((resolve) => {
				setTimeout(resolve, 25)
			})
	}
	const recordedAt = (stored: unknown) => {
		if (stored && typeof stored === "object" && "lastSpeechPerformance" in stored) {
			const measurement = stored.lastSpeechPerformance
			if (measurement && typeof measurement === "object" && "recordedAt" in measurement)
				if (typeof measurement.recordedAt === "string") return measurement.recordedAt
		}
		throw new Error("Playback has no performance measurement")
	}
	const extension = probeWindow.browser ?? probeWindow.chrome
	if (!extension) throw new Error("Extension storage API is unavailable")
	const audio = probeWindow.__probeAudio
	// Call the real MediaSession handlers. Synthetic DOM keys would test the wrong path.
	const play = document.querySelector<HTMLButtonElement>("#play")
	if (!play) throw new Error("Playback controls are missing")
	for (const action of ["pause", "pause"] as const) audio.mediaActions.get(action)?.({ action })
	await settle(() => play.getAttribute("aria-label") === "Play" && !play.disabled)
	if (navigator.mediaSession.playbackState !== "paused" || play.disabled)
		throw new Error("Media pause did not pause playback")
	const initialStops = audio.stops
	for (const action of ["play", "play"] as const) audio.mediaActions.get(action)?.({ action })
	await settle(() => navigator.mediaSession.playbackState === "playing" && !play.disabled)
	// Read-ahead may buffer while paused, but duplicate play/pause must not restart audio.
	if (play.getAttribute("aria-label") !== "Pause" || audio.stops !== initialStops)
		throw new Error("Media play did not resume existing audio idempotently")
	for (const action of ["previoustrack", "nexttrack", "stop"] as const)
		if (!audio.mediaActions.get(action)) throw new Error(`Missing media action: ${action}`)
	const currentVolume = () => audio.elements.find((element) => !element.paused)?.volume ?? Number.NaN
	if (!Number.isFinite(currentVolume())) throw new Error("Playback has no active output element")
	const bar = document.querySelector<HTMLElement>("#bar")
	const volume = document.querySelector<HTMLInputElement>("#volume")
	const sound = document.querySelector<HTMLButtonElement>("#sound")
	const panel = document.querySelector<HTMLElement>("#volume-panel")
	const voice = document.querySelector<HTMLButtonElement>("#voice")
	if (!bar || !volume || !sound || !panel || !voice) throw new Error("Playback controls are missing")
	const before = audio.stops
	const barHeight = bar.getBoundingClientRect().height
	const previous = recordedAt(await extension.storage.local.get("lastSpeechPerformance"))
	sound.click()
	await new Promise((resolve) => {
		setTimeout(resolve, 150)
	})
	if (!panel.matches(":popover-open") || document.activeElement !== volume)
		throw new Error("Volume did not open and focus its native slider")
	const rect = panel.getBoundingClientRect()
	if (
		rect.bottom > innerHeight ||
		rect.top < barHeight + 7 ||
		bar.getBoundingClientRect().height !== barHeight ||
		voice.getBoundingClientRect().width > 148
	)
		throw new Error("Volume panel clipped or voice selector is too wide")
	volume.value = "50"
	volume.dispatchEvent(new Event("input"))
	volume.dispatchEvent(new Event("change"))
	await settle(() => Math.abs(currentVolume() - 0.25) <= 0.01)
	const gain = currentVolume()
	if (Math.abs(gain - 0.25) > 0.01) throw new Error(`Output gain did not follow volume: ${gain}`)
	const stored: unknown = await extension.storage.local.get(["volume", "lastSpeechPerformance"])
	if (
		!stored ||
		typeof stored !== "object" ||
		!("volume" in stored) ||
		stored.volume !== 50 ||
		recordedAt(stored) !== previous ||
		audio.stops !== before
	)
		throw new Error("Volume restarted synthesis/audio or did not persist")
	volume.value = "0"
	volume.dispatchEvent(new Event("input"))
	await settle(() => currentVolume() <= 0.001)
	if (currentVolume() > 0.001)
		throw new Error(
			`Zero volume did not mute output: ${JSON.stringify({ gain: currentVolume(), playing: audio.elements.filter((element) => !element.paused).length })}`,
		)
	volume.value = "75"
	volume.dispatchEvent(new Event("input"))
	volume.dispatchEvent(new Event("change"))
	return {
		mediaPlayPause: true,
		perceptualGain: gain,
		muted: true,
		persisted: true,
		sourceUnchanged: true,
		sliderFocused: true,
		voiceWidth: voice.getBoundingClientRect().width,
	}
}

async function verifySpeedPanel(verifyLiveAdjustment = false) {
	const bar = document.querySelector<HTMLElement>("#bar")
	const rate = document.querySelector<HTMLButtonElement>("#rate")
	const panel = document.querySelector<HTMLElement>("#speed-panel")
	const volumePanel = document.querySelector<HTMLElement>("#volume-panel")
	if (!bar || !rate || !panel || !volumePanel) throw new Error("Playback controls are missing")
	const barHeight = bar.getBoundingClientRect().height
	rate.click()
	const deadline = performance.now() + 1500
	while (performance.now() < deadline) {
		const rect = panel.getBoundingClientRect()
		if (
			panel.matches(":popover-open") &&
			document.activeElement?.id === "speed" &&
			rect.bottom <= innerHeight &&
			rect.top >= barHeight + 7
		)
			break
		await new Promise((resolve) => {
			setTimeout(resolve, 25)
		})
	}
	if (!panel.matches(":popover-open") || document.activeElement?.id !== "speed" || volumePanel.matches(":popover-open"))
		throw new Error("Speed panel did not replace volume and focus its slider")
	const rect = panel.getBoundingClientRect()
	if (rect.top < barHeight + 7 || rect.bottom > innerHeight || bar.getBoundingClientRect().height !== barHeight)
		throw new Error("Speed panel enlarged the bar or clipped")
	if (verifyLiveAdjustment) {
		const speed = document.querySelector<HTMLInputElement>("#speed")
		if (!speed) throw new Error("Playback controls are missing")
		speed.dispatchEvent(new Event("input"))
		speed.dispatchEvent(new Event("change"))
		await new Promise((resolve) => {
			setTimeout(resolve, 150)
		})
		if (!panel.matches(":popover-open") || document.activeElement !== speed || speed.disabled || rate.disabled)
			throw new Error("Speed adjustment dismissed or disabled the live slider")
	}
	panel.hidePopover()
	return { focusPreserved: verifyLiveAdjustment, floating: true, barHeightUnchanged: true, sliderFocused: true }
}

function failPlayback() {
	const voice = document.querySelector<HTMLButtonElement>("#voice")
	const selected = document.querySelector<HTMLElement>('#voice-menu [aria-selected="true"]')
	if (!voice || voice.disabled || !selected) throw new Error("Playback voice control is unavailable")
	document.body.setAttribute("data-probe-fail-buffer", "")
	// Reselecting makes paused buffered clips fail next.
	selected.click()
}

const checkVolumeInBrowser = verifyVolume
const checkSpeedPanelInBrowser = verifySpeedPanel
const failNextPlaybackInBrowser = failPlayback

async function verifyLiveSpeed() {
	const observation = (window as ProbeWindow).__probeAudio
	const audio = observation.elements.find((element) => !element.paused)
	if (!audio) throw new Error("Speed check requires active playback")
	const starts = observation.starts.length
	const stops = observation.stops
	const time = audio.currentTime
	const slider = document.querySelector<HTMLInputElement>("#speed")
	if (!slider) throw new Error("Speed check requires the speed slider")
	slider.value = "1.1"
	slider.dispatchEvent(new Event("input"))
	if (audio.playbackRate !== 1.1 || !audio.preservesPitch) throw new Error("Live speed must preserve pitch")
	slider.dispatchEvent(new Event("change"))
	const deadline = performance.now() + 1500
	while (performance.now() < deadline) {
		if (
			!audio.paused &&
			audio.currentTime > time &&
			observation.starts.length === starts &&
			observation.stops === stops
		)
			break
		await new Promise((resolve) => {
			setTimeout(resolve, 25)
		})
	}
	if (audio.paused || audio.currentTime <= time || observation.starts.length !== starts || observation.stops !== stops)
		throw new Error("Speed change interrupted playback")
	return { playbackRate: audio.playbackRate, preservesPitch: audio.preservesPitch }
}
const checkLiveSpeedInBrowser = verifyLiveSpeed

// Test copies only. Abort the real IndexedDB delete.
async function abortVoiceDeletion([id, schema]: [string, typeof voiceStore]) {
	const page = window as Window & { browser?: typeof browser; chrome?: typeof browser }
	const api = page.browser ?? page.chrome
	if (!api) throw new Error("Extension API is unavailable")
	const card = document.querySelector<HTMLElement>(`[data-voice="${CSS.escape(id)}"]`)
	const button = card?.querySelector<HTMLButtonElement>(".danger")
	if (!card || !button) throw new Error("Installed voice is missing from the catalog")
	let notifications = 0
	const changed: Parameters<typeof api.storage.onChanged.addListener>[0] = (changes, area) => {
		const change: unknown = changes.voiceChange?.newValue
		if (
			area === "local" &&
			change &&
			typeof change === "object" &&
			"id" in change &&
			change.id === id &&
			"deleted" in change &&
			change.deleted === true
		)
			notifications++
	}
	api.storage.onChanged.addListener(changed)
	const nativeTransaction = IDBDatabase.prototype.transaction
	let aborted = false
	IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof nativeTransaction>) {
		const transaction = nativeTransaction.apply(this, args)
		if (
			!aborted &&
			this.name === schema.database &&
			args[1] === "readwrite" &&
			transaction.objectStoreNames.contains(schema.store)
		) {
			aborted = true
			queueMicrotask(() => transaction.abort())
		}
		return transaction
	}
	try {
		button.click()
		const deadline = performance.now() + 5000
		for (;;) {
			if (aborted && !button.disabled && card.textContent?.includes("could not be deleted")) break
			if (performance.now() >= deadline) break
			await new Promise((resolve) => {
				setTimeout(resolve, 25)
			})
		}
		if (!aborted || button.disabled || !card.textContent?.includes("could not be deleted"))
			throw new Error("Failed deletion did not recover its inline action")
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(schema.database, schema.databaseVersion)
			request.addEventListener("success", () => resolve(request.result))
			request.addEventListener("error", () => reject(request.error))
		})
		try {
			const retained = await new Promise<IDBValidKey | undefined>((resolve, reject) => {
				const request = db.transaction(schema.store).objectStore(schema.store).getKey(id)
				request.addEventListener("success", () => resolve(request.result))
				request.addEventListener("error", () => reject(request.error))
			})
			if (retained !== id || notifications !== 0)
				throw new Error("Aborted deletion removed the voice or published a committed change")
		} finally {
			db.close()
		}
		return { retained: true, committedNotifications: notifications }
	} finally {
		IDBDatabase.prototype.transaction = nativeTransaction
		api.storage.onChanged.removeListener(changed)
	}
}

const checkAbortedVoiceDeletionInBrowser = abortVoiceDeletion

function playerState() {
	const play = document.querySelector<HTMLButtonElement>("#play")
	const next = document.querySelector<HTMLButtonElement>("#next")
	const status = document.querySelector<HTMLElement>("#status")
	if (!play || !next || !status) throw new Error("Playback controls are missing")
	return {
		status: status.textContent,
		canRetry: !play.disabled,
		playLabel: play.getAttribute("aria-label"),
		nextDisabled: next.disabled,
		session: location.hash,
	}
}

async function currentScope() {
	const fixture = window as Window & typeof globalThis & { browser?: typeof browser; chrome?: typeof browser }
	const extension = fixture.browser ?? fixture.chrome
	if (!extension) throw new Error("Extension runtime is unavailable")
	const response: unknown = await extension.runtime.sendMessage({
		type: "reader",
		session: location.hash.slice(1),
		command: "document",
	})
	if (response == null || typeof response !== "object" || !("text" in response) || typeof response.text !== "string")
		throw new Error("Reader did not return its current scope")
	return response.text
}

function selectSource(selector: string) {
	const element = document.querySelector(selector)
	const selection = window.getSelection()
	if (!element || !selection) throw new Error("Source selection fixture is unavailable")
	selection.selectAllChildren(element)
	const text = selection.toString()
	if (!text.trim()) throw new Error("Source selection fixture is empty")
	return text
}

test.describe.configure({ mode: "serial" })

test.describe("chrome product probe", () => {
	const root = projectRoot
	// Shared across the serial tests below.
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
	let recoveredScope!: SelectionScope
	let selectedText = ""
	let mdCaptureMs = 0
	let mdPlayerFrameForDeletion!: Frame
	const contexts: Array<{ id: number; origin: string; auxData?: { isDefault?: boolean } }> = []
	const extensionExceptions: Array<string> = []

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

	const readSelectionFromMenu = async () => {
		const result = await probeExtension({
			type: "probe-context-menu",
			tab: { id: tabId },
			info: { menuItemId: "read-selection", pageUrl: server.url.href },
		})
		assert(result?.ok, `Selection menu failed: ${JSON.stringify(result)}`)
	}

	const failAndCheckRetry = async () => {
		await playerFrame().evaluate(failNextPlaybackInBrowser)
		let failed: Awaited<ReturnType<typeof playerState>> | undefined
		await expect
			.poll(
				async () => {
					failed = await playerFrame().evaluate(playerState)
					return failed.status === playbackCopy.failed
				},
				{ timeout: 60_000 },
			)
			.toBe(true)
		if (!failed) throw new Error("Playback failure state is unavailable")
		assert(failed.canRetry, "Playback failure disabled Play instead of offering recovery")
	}

	const assertScope = async (scope: SelectionScope) => {
		await expect
			.poll(async () => (await playerFrame().evaluate(currentScope)) === scope.text, { timeout: 60_000 })
			.toBe(true)
		assert(
			(await playerFrame().evaluate(playerState)).session === scope.session,
			"Selection recovery replaced the existing reader",
		)
	}

	const recoverSelectionAfterFailure = async (selector: string, afterFailure?: () => Promise<void>) => {
		const session = (await playerFrame().evaluate(playerState)).session
		await failAndCheckRetry()
		await afterFailure?.()
		const text = await sourcePage.evaluate(selectSource, selector)
		await playerFrame().locator("#play").click()
		const scope = { text, session }
		await assertScope(scope)
		return scope
	}

	// Confirmed Overlay Play rule (AGENTS.md): after a selection finishes, Play
	// continues into the following text and never repeats the selection; the
	// selection replays only when no readable text follows. Both fixtures have
	// following text, so Play must replace the finished selection scope with the
	// continuation instead of replaying the selection.
	const verifySelectionContinuation = async (scope: SelectionScope) => {
		let ended: Awaited<ReturnType<typeof playerState>> | undefined
		await expect
			.poll(
				async () => {
					ended = await playerFrame().evaluate(playerState)
					return ended.status === "Finished"
				},
				{ timeout: 60_000 },
			)
			.toBe(true)
		if (!ended) throw new Error("Finished selection state is unavailable")
		assert(ended.nextDisabled, "Selection continued beyond its final sentence")
		await playerFrame().locator("#play").click()
		await expect
			.poll(async () => (await playerFrame().evaluate(playerState)).playLabel === "Pause", { timeout: 60_000 })
			.toBe(true)
		let continuation: string | undefined
		await expect
			.poll(
				async () => {
					continuation = await playerFrame().evaluate(currentScope)
					return continuation.trim() !== "" && continuation !== scope.text
				},
				{ timeout: 60_000 },
			)
			.toBe(true)
		if (!continuation) throw new Error("Selection continuation is unavailable")
		assert(
			!continuation.includes(scope.text),
			"Play replayed the finished selection instead of continuing into the following text",
		)
		assert(
			(await playerFrame().evaluate(playerState)).session === scope.session,
			"Selection continuation replaced the existing reader",
		)
		return continuation
	}

	const recoverSelectionFromMenu = async (selector: string) => {
		const session = (await playerFrame().evaluate(playerState)).session
		await failAndCheckRetry()
		const text = await sourcePage.evaluate(selectSource, selector)
		await readSelectionFromMenu()
		let recovered: Awaited<ReturnType<typeof playerState>> | undefined
		await expect
			.poll(
				async () => {
					recovered = await playerFrame().evaluate(playerState)
					return recovered.status === "Reading" || recovered.status === "Press Play to start listening."
				},
				{ timeout: 60_000 },
			)
			.toBe(true)
		if (!recovered) throw new Error("Recovered selection state is unavailable")
		if (recovered.status === "Press Play to start listening.") await playerFrame().locator("#play").click()
		await expect
			.poll(async () => (await playerFrame().evaluate(playerState)).playLabel === "Pause", { timeout: 60_000 })
			.toBe(true)
		await assertScope({ text, session })
	}

	const assertSetupView = async (frame: Frame, message: string) => {
		assert(await frame.evaluate(setupIsOnlyView), message)
	}

	const downloadVoice = async (voiceId: string) => {
		await voicesPage.locator(`[data-voice="${voiceId}"] .primary`).click()
		await voicesPage.locator(`[data-voice="${voiceId}"] .danger`).waitFor({ timeout: 120_000 })
		assert((await voicesPage.locator("#status").textContent()) === "", "Download added a page-level success notice")
	}

	const logExceptions = (page: Page) =>
		page.on("pageerror", (error) => {
			const text = `${error.message}\n${error.stack ?? String(error)}`
			console.log("Browser exception:", text.slice(0, 1000))
			if (text.includes("chrome-extension://")) extensionExceptions.push(text)
		})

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
		let foundPage: Page | undefined
		await expect
			.poll(
				async () => {
					foundPage = context.pages().find((page) => page.url().startsWith(server.url.href))
					return foundPage
				},
				{ timeout: 15_000 },
			)
			.toBeDefined()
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
		let embeddedPlayer: Frame | undefined
		await expect
			.poll(
				async () => {
					embeddedPlayer = findPlayerFrame(sourcePage)
					return embeddedPlayer
				},
				{ timeout: 15_000 },
			)
			.toBeDefined()
		assert(embeddedPlayer, "The embedded player target is missing")
		await sourcePage.bringToFront()
	})

	test.afterAll(async () => {
		if (server) await server.stop(true)
		expect(extensionExceptions, `Browser exceptions: ${extensionExceptions.join("; ")}`).toEqual([])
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
		// Poll: the stale notification is observable only once its storage write reads back.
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
		// replaceState fires no hashchange and the reader installs no hash listener, so poll the URL.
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
		recoveredScope = await recoverSelectionAfterFailure("#warm-selection", async () => {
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
		await expect.poll(() => frame.evaluate(messageIsQuiet), { timeout: 60_000 }).toBe(true)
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
		selectedText = await verifySelectionContinuation(recoveredScope)
		await waitWord("Good")
		await recoverSelectionFromMenu("#selection")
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
		let mdPage: Page | undefined
		await expect
			.poll(
				async () => {
					mdPage = context.pages().find((page) => page.url() === "https://filipkrasa.salonek.org/projects/md-dash/")
					return mdPage
				},
				{ timeout: 60_000 },
			)
			.toBeDefined()
		assert(mdPage, "MD Dash target is missing")
		const mdTargetPage = mdPage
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
		let mdFrame: Frame | undefined
		await expect
			.poll(
				async () => {
					mdFrame = findPlayerFrame(mdTargetPage)
					return mdFrame
				},
				{ timeout: 60_000 },
			)
			.toBeDefined()
		assert(mdFrame, "MD Dash player target is missing")
		const mdPlayerFrame = mdFrame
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
		await expect.poll(() => mdPlayerFrame.evaluate(probeAudioSources), { timeout: 90_000 }).toBeGreaterThanOrEqual(2)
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
		// Used by the deletion test below.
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
