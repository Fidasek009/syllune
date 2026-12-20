import type { browser } from "wxt/browser"

import { pageScript } from "./page-script.ts"

export type AudioObservation = {
	sources: number
	stops: number
	starts: Array<{ requestedAt: number }>
	lastStop: number
	elements: Array<HTMLMediaElement>
	mediaActions: Map<MediaSessionAction, MediaSessionActionHandler | null>
}

export type ProbeWindow = Window &
	typeof globalThis & {
		__probeAudio: AudioObservation
		browser?: Pick<typeof browser, "storage">
		chrome?: Pick<typeof browser, "storage">
	}

// pageScript serializes this function into test copies. It must not reference outer scope.
function installAudioObservation() {
	const probeWindow = window as ProbeWindow
	const audio: AudioObservation = {
		sources: 0,
		stops: 0,
		starts: [],
		lastStop: 0,
		mediaActions: new Map(),
		elements: [],
	}
	probeWindow.__probeAudio = audio
	const register = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession)
	navigator.mediaSession.setActionHandler = (action, handler) => {
		register(action, handler)
		audio.mediaActions.set(action, handler)
	}
	window.addEventListener("error", (event) => {
		document.documentElement.dataset.probeError = event.message
	})
	window.addEventListener("unhandledrejection", (event) => {
		document.documentElement.dataset.probeRejection = String(event.reason)
	})
	window.addEventListener("message", (event) => {
		if (event.source !== window.parent) return
		const message: unknown = event.data
		if (message && typeof message === "object" && "type" in message && message.type === "read-aloud-source-changed")
			document.body.dataset.probeControlChange = "message"
	})
	const NativeAudio = window.Audio
	// Replace the constructor to record playback. The replacement does not match the Audio type, so cast it.
	window.Audio = function (src?: string) {
		if (document.body.hasAttribute("data-probe-fail-buffer")) {
			document.body.removeAttribute("data-probe-fail-buffer")
			throw new Error("Internal test diagnostic")
		}
		const element = new NativeAudio(src)
		audio.elements.push(element)
		audio.sources++
		const pause = element.pause.bind(element),
			play = element.play.bind(element)
		element.pause = () => {
			if (!element.paused) {
				audio.stops++
				audio.lastStop = performance.now()
			}
			pause()
		}
		element.play = async () => {
			const wasPaused = element.paused
			await play()
			if (wasPaused) audio.starts.push({ requestedAt: performance.now() })
		}
		return element
	} as unknown as typeof Audio
}

// Test copies only. This helper allows one explicit output failure.
export async function observePlayerAudio(directory: string) {
	await Bun.write(`${directory}/probe-audio.js`, pageScript(installAudioObservation))
	const html = Bun.file(`${directory}/player.html`)
	await Bun.write(html, (await html.text()).replace("<head>", '<head><script src="probe-audio.js"></script>'))
}
