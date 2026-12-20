import { localKeys } from "@/extension/storage.ts"
import { nativeSpeechAudio } from "@/playback/audio.ts"
import { PlaybackController } from "@/playback/controller.ts"
import { playbackCopy } from "@/playback/copy.ts"
import { bindMediaSession } from "@/playback/media-session.ts"
import { parentReaderHost } from "@/reading/bridge.ts"
import { isReaderResponse, type ReaderCommand, type ReaderResponse } from "@/reading/host.ts"
import { readerMaxHeight } from "@/reading/layout.ts"
import { isSourceChangedMessage, readerMessage } from "@/reading/messages.ts"
import { compareVoices, getVoice, languageLabel, qualityLabel, voices } from "@/speech/catalog.ts"
import { SpeechClient } from "@/speech/client.ts"
import { firstAudioPerformance, firstBufferPerformance } from "@/speech/diagnostics.ts"
import { SpeechError, SpeechTextError } from "@/speech/errors.ts"
import { sendSpeechHost } from "@/speech/host-protocol.ts"
import { isVoiceChange } from "@/speech/protocol.ts"
import { type Choice, choiceMenu } from "@/ui/choice-menu.ts"
import { browser } from "wxt/browser"
import "./style.css"

const session = location.hash.slice(1)
const readerHost = parentReaderHost()
// Firefox exposes runtime messaging, but not tabs, to this embedded extension frame.
const canReadCurrentTab = !readerHost && import.meta.env.BROWSER !== "firefox"
const currentTab = canReadCurrentTab ? browser.tabs.getCurrent().catch(() => undefined) : undefined
async function send(command: ReaderCommand): Promise<ReaderResponse> {
	const request = { ...command, session }
	const tab = await currentTab
	let response: unknown
	if (readerHost) response = await readerHost(request)
	else if (tab?.id === undefined) response = await browser.runtime.sendMessage(readerMessage(request))
	else response = await browser.tabs.sendMessage(tab.id, readerMessage(request), { frameId: 0 })
	if (!isReaderResponse(command, response))
		throw new SpeechError("transport", "The page did not respond. Press Play to try again.")
	return response
}
function element<T extends Element>(selector: string): T {
	const found = document.querySelector<T>(selector)
	if (!found) throw new Error(`Player control is missing: ${selector}`)
	return found
}
const button = (id: string) => element<HTMLButtonElement>(`#${id}`)
const play = button("play"),
	previous = button("previous"),
	next = button("next"),
	rate = button("rate")
const speed = element<HTMLInputElement>("#speed")
const speedLevel = element<HTMLOutputElement>("#speed-level")
const voiceButton = button("voice")
const voiceMenuElement = element<HTMLDivElement>("#voice-menu")
const voiceMenu = choiceMenu<string>({
	button: voiceButton,
	menu: voiceMenuElement,
	onChange(value) {
		void browser.storage.local.set({ [localKeys.voice]: value })
		restart(value)
	},
})
const status = element<HTMLSpanElement>("#status")
const bar = element<HTMLDivElement>("#bar")
const playback = element<HTMLDivElement>("#playback")
const statusContainer = element<HTMLDivElement>("#message")
const setup = element<HTMLAnchorElement>("#setup")
const volume = element<HTMLInputElement>("#volume")
const volumePanel = element<HTMLDivElement>("#volume-panel")
const speedPanel = element<HTMLDivElement>("#speed-panel")
// The reader frame is sized to the bar, so an open menu has to grow it like a panel.
const panels = [
	[speedPanel, rate],
	[volumePanel, button("sound")],
	[voiceMenuElement, voiceButton],
] satisfies Array<[HTMLElement, HTMLElement]>
const volumeLevel = element<HTMLOutputElement>("#volume-level")
let checkingVoices = true,
	hasVoices = false,
	voiceChoices: ReadonlyArray<Choice> = [],
	voiceRevision = 0,
	highlightFrame = 0
let firstBufferMs: number | undefined
const engine = new SpeechClient()
const controller = new PlaybackController(engine, nativeSpeechAudio, {
	change: updateControls,
	highlight: (start, end) => {
		void send({ command: "highlight", start, end }).catch(() => {})
	},
	firstBuffer: (diagnostics, elapsed) => {
		firstBufferMs = elapsed
		const record = firstBufferPerformance(diagnostics, elapsed)
		if (record) void browser.storage.local.set({ [localKeys.lastSpeechPerformance]: record })
	},
	firstAudio: (diagnostics, elapsed) => {
		const record = firstAudioPerformance(diagnostics, firstBufferMs ?? elapsed, elapsed)
		if (record) void browser.storage.local.set({ [localKeys.lastSpeechPerformance]: record })
	},
	extend: async (offset) => {
		const response = await send({ command: "extend", offset })
		if (!("text" in response)) throw new SpeechTextError(playbackCopy.continuationUnavailable)
		return response
	},
})
const mediaControls = bindMediaSession(navigator.mediaSession, {
	play: () => controller.mediaPlay(continuationText),
	pause: () => controller.pause(),
	previoustrack: () => previous.click(),
	nexttrack: () => next.click(),
	stop: () => button("close").click(),
})
function userError(error: unknown): string {
	return error instanceof SpeechError ? error.message : playbackCopy.failed
}
function announce(copy: string, quiet: boolean) {
	status.setAttribute("aria-live", quiet ? "off" : "polite")
	if (status.textContent !== copy) status.textContent = copy
	statusContainer.classList.toggle("quiet", quiet)
}
function updateControls() {
	const state = controller.state
	const playing = controller.playing
	const busy = controller.busy
	const ended = state.kind === "ended",
		failed = state.kind === "failed"
	const awaitingGesture = state.kind === "ready" && state.intent === "gesture"
	let mediaState: MediaSessionPlaybackState
	if (controller.closed || !hasVoices || failed) mediaState = "none"
	else if (playing || (state.kind === "preparing" && state.intent === "play")) mediaState = "playing"
	else mediaState = "paused"
	mediaControls.update(mediaState)
	if (playing && !highlightFrame) highlightFrame = requestAnimationFrame(highlight)
	else if (!playing && highlightFrame) {
		cancelAnimationFrame(highlightFrame)
		highlightFrame = 0
	}
	element("#play-icon").setAttribute("d", playing ? "M8 5v14M16 5v14" : "m8 5 11 7-11 7z")
	const playLabel = playing ? "Pause" : "Play"
	play.setAttribute("aria-label", playLabel)
	play.title = playLabel
	play.disabled = !hasVoices || busy
	previous.disabled = !hasVoices || busy || !controller.canPrevious
	next.disabled = !hasVoices || busy || !controller.canNext
	// Voice and speed stay usable while a model loads, so a slow load can be
	// replaced without closing the reader. A pending selection response still locks them.
	const locked = !hasVoices || state.kind === "selecting"
	// Dismiss before disabling: never leave a disabled, focused slider in an open popover.
	if (locked && speedPanel.matches(":popover-open")) {
		speedPanel.hidePopover()
		if (document.activeElement === speed || document.activeElement === rate)
			(hasVoices ? button("sound") : button("close")).focus()
	}
	if (locked) voiceMenu.close()
	speed.disabled = rate.disabled = voiceButton.disabled = locked
	playback.hidden = !hasVoices
	button("close").title = hasVoices ? "Stop reading" : "Close"
	button("close").setAttribute("aria-label", button("close").title)
	setup.hidden = hasVoices || (checkingVoices && !failed)
	let view: string
	if (hasVoices) view = "playback"
	else if (setup.hidden) view = "loading"
	else view = "setup"
	bar.dataset.view = view
	const quiet = hasVoices && !busy && !awaitingGesture && !failed && !controller.skippedText
	let copy: string
	if (!hasVoices && !checkingVoices) copy = "No voice downloaded."
	else if (failed) copy = userError(state.error)
	else if (busy) copy = playbackCopy.preparing
	else if (ended) copy = `Finished${controller.skippedText ? ` · ${playbackCopy.skipped}` : ""}`
	else if (awaitingGesture) copy = "Press Play to start listening."
	else if (state.kind === "ready" && state.intent === "pause") copy = "Paused"
	else if (controller.skippedText) copy = playbackCopy.skipped
	else copy = "Reading"
	announce(copy, quiet)
	resizeBar()
}
function resizeBar() {
	if (controller.closed) return
	let height = bar.getBoundingClientRect().bottom
	for (const [panel, panelAnchor] of panels) {
		if (!panel.matches(":popover-open")) continue
		const anchor = panelAnchor.getBoundingClientRect()
		const width = panel.getBoundingClientRect().width
		const top = height + 8
		panel.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, anchor.left + anchor.width / 2 - width / 2))}px`
		panel.style.top = `${top}px`
		// The frame stops growing at readerMaxHeight, so the menu scrolls inside it.
		if (panel === voiceMenuElement)
			panel.style.setProperty("--choice-available-height", `${Math.max(0, readerMaxHeight - top - 8)}px`)
		height = panel.getBoundingClientRect().bottom + 12
	}
	let width = 400
	if (hasVoices) width = 460
	else if (checkingVoices) width = 320
	void send({
		command: "resize",
		height: Math.ceil(height),
		width,
	}).catch(() => {})
}
for (const [panel] of panels) panel.addEventListener("toggle", resizeBar)
// Focus the slider when its panel opens, so the arrow keys reach it at once.
for (const [panel, slider] of [
	[speedPanel, speed],
	[volumePanel, volume],
] as const)
	panel.addEventListener("toggle", (event) => {
		if (event.newState === "open") slider.focus()
	})
window.addEventListener("blur", () => {
	for (const [panel] of panels) if (panel.matches(":popover-open")) panel.hidePopover()
})
function highlight() {
	highlightFrame = 0
	controller.updateHighlight()
	if (controller.playing) highlightFrame = requestAnimationFrame(highlight)
}
function updateVolume() {
	const level = Number(volume.value)
	controller.setVolume(level)
	volumeLevel.value = `${level}%`
	volume.setAttribute("aria-valuetext", `${level} percent`)
	button("sound").title = `Volume · ${level}%`
	let waves: string
	if (level === 0) waves = "m16 9 6 6m0-6-6 6"
	else if (level < 50) waves = "M15 8a6 6 0 0 1 0 8"
	else waves = "M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"
	element("#sound-waves").setAttribute("d", waves)
}
volume.addEventListener("input", updateVolume)
volume.addEventListener("change", () => void browser.storage.local.set({ [localKeys.volume]: Number(volume.value) }))
async function selectedText() {
	const selection = await send({ command: "selection" })
	if (!("text" in selection)) throw new SpeechTextError(playbackCopy.selectionUnavailable)
	return selection
}
async function continuationText() {
	const response = await send({ command: "continue" })
	if (!("text" in response)) throw new SpeechTextError(playbackCopy.continuationUnavailable)
	return response
}
play.addEventListener("click", () => void controller.play(selectedText, continuationText))
previous.addEventListener("click", () => void controller.step(-1))
next.addEventListener("click", () => void controller.step(1))
button("close").addEventListener("click", () => {
	voiceMenu.close()
	controller.close()
	mediaControls.dispose()
	void send({ command: "close" }).catch(() => {})
})
function updateSpeed() {
	rate.textContent = `${Number(speed.value)}×`
	rate.title = `Reading speed · ${rate.textContent}`
	rate.setAttribute("aria-label", `Reading speed, ${Number(speed.value)}×`)
	speedLevel.value = rate.textContent
	speed.setAttribute("aria-valuetext", `${Number(speed.value)}× normal speed`)
}
function restart(voiceId: string) {
	void controller.restart(voiceId, getVoice(voiceId).locale, Number(speed.value))
}
speed.addEventListener("input", () => {
	updateSpeed()
	controller.setSpeed(Number(speed.value))
})
speed.addEventListener("change", () => {
	void browser.storage.local.set({ [localKeys.speed]: Number(speed.value) })
})

async function refreshVoices(
	preferencesPromise = browser.storage.local.get([localKeys.voice, localKeys.speed, localKeys.volume]),
) {
	const current = ++voiceRevision
	const response = await sendSpeechHost({ type: "installed-voices" }).catch(() => {
		throw new SpeechError("voice", "Your voices could not be loaded. Open Voices and try again.")
	})
	const installed = new Set<string>(response)
	const preferences = await preferencesPromise
	if (controller.closed || current !== voiceRevision) return hasVoices
	const previousChoice = voiceMenu.value
	voiceChoices = voices
		.filter((voice) => installed.has(voice.id))
		.toSorted(compareVoices)
		.map((voice) => ({
			value: voice.id,
			label: `${voice.name} · ${qualityLabel(voice.quality)} · ${languageLabel(voice)}`,
		}))
	let choice: string | undefined
	// A voice the user picked in this reader outranks the stored preference snapshot.
	for (const preferred of [previousChoice, preferences.voice]) {
		// Earlier releases stored a speaker suffix after the voice ID.
		const id = typeof preferred === "string" ? preferred.split("#")[0] : undefined
		if (id && voiceChoices.some((entry) => entry.value === id)) {
			choice = id
			break
		}
	}
	voiceMenu.setChoices(voiceChoices, choice)
	hasVoices = voiceChoices.length > 0
	checkingVoices = false
	updateControls()
	return hasVoices
}

async function voicesChanged(id: string, deleted: boolean) {
	if (controller.closed) return
	const wasWaiting = !hasVoices
	const previousChoice = voiceMenu.value
	const pending = refreshVoices()
	const revision = voiceRevision
	const available = await pending
	if (controller.closed || revision !== voiceRevision) return
	const stillInstalled = voiceChoices.some((choice) => choice.value === id)
	if (!available) controller.unavailable()
	else if (deleted && id === previousChoice && !stillInstalled)
		controller.fail(new SpeechError("voice", "Voice removed. Press Play to use another downloaded voice."))
	else if (wasWaiting && !deleted) await initialize()
	updateControls()
}
browser.storage.onChanged.addListener((changes, area) => {
	const change: unknown = changes[localKeys.voiceChange]?.newValue
	if (area === "local" && isVoiceChange(change))
		void voicesChanged(change.id, change.deleted).catch((error: unknown) => controller.fail(error))
})
window.addEventListener("pagehide", () => {
	controller.close()
	mediaControls.dispose()
})
new ResizeObserver(resizeBar).observe(bar)
window.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && !panels.some(([panel]) => panel.matches(":popover-open"))) button("close").click()
})
async function initialize() {
	if (controller.closed) return
	const began = performance.now()
	// Stored preferences fill only the controls the user has not touched while
	// this source and the voice list were loading.
	const speedAtStart = speed.value
	const volumeAtStart = volume.value
	controller.prepare()
	const generation = controller.revision
	try {
		const preferencesPromise = browser.storage.local.get([localKeys.voice, localKeys.speed, localKeys.volume])
		const [source, preferences] = await Promise.all([
			send({ command: "document" }),
			preferencesPromise,
			refreshVoices(preferencesPromise),
		])
		if (controller.closed || generation !== controller.revision) return
		if (!("text" in source) || typeof source.text !== "string" || !source.text.trim())
			throw new SpeechTextError("Start reading from a page or a text selection.")
		if (
			speed.value === speedAtStart &&
			typeof preferences.speed === "number" &&
			preferences.speed >= 0.5 &&
			preferences.speed <= 2
		)
			speed.value = String(preferences.speed)
		updateSpeed()
		if (
			volume.value === volumeAtStart &&
			typeof preferences.volume === "number" &&
			Number.isFinite(preferences.volume) &&
			preferences.volume >= 0 &&
			preferences.volume <= 100
		)
			volume.value = String(preferences.volume)
		updateVolume()
		if (!hasVoices) {
			controller.unavailable()
			updateControls()
			return
		}
		const voice = voiceMenu.value
		if (!voice) throw new SpeechError("voice", "Your voices could not be loaded. Open Voices and try again.")
		await controller.setScope(source.text, voice, getVoice(voice).locale, Number(speed.value), began, source.more)
	} catch (error) {
		if (!controller.closed && generation === controller.revision) controller.fail(error)
	}
}
void initialize()
window.addEventListener("message", (event) => {
	if (event.source === window.parent && isSourceChangedMessage(event.data)) void initialize()
})
