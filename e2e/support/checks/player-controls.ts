import type { ProbeWindow } from "@@/tools/shared/observe-player-audio.ts"

import { pageScript } from "@@/tools/shared/page-script.ts"

// This check requires active playback. Drivers check keyboard dismissal.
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

export const checkVolume = pageScript(verifyVolume)
export const checkSpeedPanel = pageScript(verifySpeedPanel)
export const checkSpeedFocus = pageScript(verifySpeedPanel, true)
export const failNextPlayback = pageScript(failPlayback)
// Raw in-page functions for Chrome legs, which pass typed functions to page.evaluate.
// Aliases keep the pageScript strings above byte-identical for Firefox legs.
export const checkVolumeInBrowser = verifyVolume
export const checkSpeedPanelInBrowser = verifySpeedPanel
export const failNextPlaybackInBrowser = failPlayback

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
export const checkLiveSpeed = pageScript(verifyLiveSpeed)
export const checkLiveSpeedInBrowser = verifyLiveSpeed
