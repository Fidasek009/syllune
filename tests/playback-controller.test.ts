import type { PlaybackAudio, PlaybackAudioEvent } from "@/playback/audio.ts"
import type { SpeechClip } from "@/speech/protocol.ts"

import {
	PlaybackController,
	type PlaybackEngine,
	type PlaybackState,
	type PlaybackText,
} from "@/playback/controller.ts"
import { speechFailure } from "@/speech/errors.ts"
import { expect, test } from "bun:test"

const clip: SpeechClip = {
	pcm: new Float32Array([0, 0.5]),
	sampleRate: 22_050,
	words: [{ start: 0, end: 5, from: 0, to: 1 }],
}
function deferred<T>() {
	return Promise.withResolvers<T>()
}
function required<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("Expected a test value")
	return value
}
async function settle() {
	for (let i = 0; i < 20; i++) await Promise.resolve()
}
class FakeAudio implements PlaybackAudio {
	paused = true
	currentTime = 0
	playbackRate = 1
	volume = 1
	disposed = false
	plays = 0
	playGate: Promise<void> | undefined
	private listeners: Record<PlaybackAudioEvent, Set<() => void>> = {
		ended: new Set(),
		error: new Set(),
		playing: new Set(),
	}
	addEventListener(type: PlaybackAudioEvent, listener: () => void) {
		this.listeners[type].add(listener)
	}
	removeEventListener(type: PlaybackAudioEvent, listener: () => void) {
		this.listeners[type].delete(listener)
	}
	private emit(type: PlaybackAudioEvent) {
		for (const listener of this.listeners[type]) listener()
	}
	async play() {
		this.plays++
		if (this.playGate) await this.playGate
		this.paused = false
		this.emit("playing")
	}
	pause() {
		this.paused = true
	}
	dispose() {
		this.disposed = true
		this.pause()
	}
	end() {
		this.emit("ended")
	}
}
function fixture(
	options: {
		load?: (voice: string) => Promise<void>
		synthesize?: (text: string) => Promise<SpeechClip>
		extend?: (offset: number) => Promise<PlaybackText>
		playGate?: Promise<void>
	} = {},
) {
	const speeds: Array<number> = [],
		inputs: Array<string> = [],
		audios: Array<FakeAudio> = [],
		highlights: Array<Array<number>> = [],
		buffers: Array<number> = [],
		audioTimes: Array<number> = [],
		states: Array<Readonly<PlaybackState>> = []
	let now = 0,
		disposals = 0
	const engine: PlaybackEngine = {
		diagnostics: { backend: "cpu" },
		load: options.load ?? (async () => {}),
		synthesize: async (text, speed) => {
			speeds.push(speed)
			inputs.push(text)
			return options.synthesize ? options.synthesize(text) : clip
		},
		cancelQueued() {},
		dispose() {
			disposals++
		},
	}
	const controller = new PlaybackController(
		engine,
		() => {
			const output = new FakeAudio()
			output.playGate = options.playGate
			audios.push(output)
			return output
		},
		{
			change: () => states.push(controller.state),
			highlight: (start, end) => highlights.push([start, end]),
			firstBuffer: (_, elapsed) => buffers.push(elapsed),
			firstAudio: (_, elapsed) => audioTimes.push(elapsed),
			...(options.extend && { extend: options.extend }),
		},
		() => now,
	)
	return {
		controller,
		inputs,
		speeds,
		audios,
		highlights,
		buffers,
		audioTimes,
		states,
		advance: (ms: number) => {
			now += ms
		},
		disposals: () => disposals,
	}
}
const scope = "First sentence. Second sentence. Third sentence. Fourth sentence."

test("pause during preparation owns the first buffer; media play resumes once", async () => {
	const loading = deferred<void>()
	const f = fixture({ load: () => loading.promise })
	const start = f.controller.setScope(scope, "voice", "en", 1)
	f.controller.pause()
	loading.resolve()
	await start
	await settle()
	expect(f.audios[0]?.paused).toBe(true)
	expect(f.controller.state).toEqual({ kind: "ready", intent: "pause" })
	f.controller.mediaPlay()
	await settle()
	expect(f.controller.playing).toBe(true)
	f.controller.mediaPlay()
	await settle()
	expect(f.audios[0]?.plays).toBe(1)
})

test("Play restores the voice alongside buffered audio before the next chunk boundary", async () => {
	const ready = deferred<void>()
	const loads: Array<string> = []
	let restoring = false
	const f = fixture({
		load: async (voice) => {
			loads.push(voice)
			if (restoring) await ready.promise
		},
	})
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	const active = required(f.audios[0])
	active.currentTime = 0.4
	f.controller.pause()
	restoring = true
	const resumed = f.controller.play(async () => ({ text: null }))
	await settle()
	expect(loads).toEqual(["voice", "voice"])
	expect(f.controller.playing).toBe(true)
	expect(active.currentTime).toBe(0.4)
	expect(active.disposed).toBe(false)
	active.end()
	await settle()
	expect(f.audios[1]?.paused).toBe(false)
	expect(f.inputs).toEqual(["First sentence. ", "Second sentence. ", "Third sentence. "])
	ready.resolve()
	await resumed
	await settle()
	expect(f.inputs.at(-1)).toBe("Fourth sentence.")
	expect(f.controller.playing).toBe(true)
})

test("exhausted audio reports preparation until the restored voice supplies the next buffer", async () => {
	const ready = deferred<void>()
	const synthesis = deferred<SpeechClip>()
	let restoring = false
	const f = fixture({
		load: async () => {
			if (restoring) await ready.promise
		},
		synthesize: async () => (restoring ? synthesis.promise : clip),
	})
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	f.controller.pause()
	restoring = true
	const resumed = f.controller.play(async () => ({ text: null }))
	await settle()
	for (let index = 0; index < 3; index++) {
		required(f.audios[index]).end()
		await settle()
	}
	expect(f.controller.playing).toBe(false)
	expect(f.controller.busy).toBe(true)
	expect(f.states.at(-1)).toEqual({ kind: "preparing", intent: "play" })
	ready.resolve()
	await resumed
	await settle()
	expect(f.controller.state).toEqual({ kind: "preparing", intent: "play" })
	f.controller.pause()
	synthesis.resolve(clip)
	await settle()
	expect(f.controller.state).toEqual({ kind: "ready", intent: "pause" })
	expect(f.audios[3]?.paused).toBe(true)
	f.controller.mediaPlay()
	await settle()
	expect(f.controller.playing).toBe(true)
})

for (const action of ["pause", "close"] as const) {
	test(`${action} during voice restoration prevents recovery from restarting playback`, async () => {
		const ready = deferred<void>()
		let restoring = false
		const f = fixture({ load: async () => (restoring ? ready.promise : undefined) })
		await f.controller.setScope(scope, "voice", "en", 1)
		await settle()
		f.controller.pause()
		restoring = true
		const resumed = f.controller.play(async () => ({ text: null }))
		await settle()
		f.controller[action]()
		const plays = f.audios.map((audio) => audio.plays)
		ready.resolve()
		await resumed
		await settle()
		expect(f.controller.playing).toBe(false)
		expect(f.audios.map((audio) => audio.plays)).toEqual(plays)
		expect(f.controller.state).toEqual(action === "close" ? { kind: "closed" } : { kind: "ready", intent: "pause" })
	})
}

test("a voice change while the model loads abandons the first load and plays the new voice", async () => {
	const loads = new Map<string, ReturnType<typeof deferred<void>>>()
	const voices: Array<string> = []
	const f = fixture({
		load: (voice) => {
			voices.push(voice)
			const pending = deferred<void>()
			loads.set(voice, pending)
			return pending.promise
		},
	})
	const first = f.controller.setScope("First sentence.", "voice-a", "en", 1)
	const second = f.controller.restart("voice-b", "en", 1.5)
	expect(voices).toEqual(["voice-a", "voice-b"])
	expect(f.controller.state).toMatchObject({ kind: "preparing", intent: "play" })
	required(loads.get("voice-a")).resolve()
	await first
	await settle()
	expect(f.audios).toHaveLength(0)
	required(loads.get("voice-b")).resolve()
	await second
	await settle()
	expect(f.inputs).toEqual(["First sentence."])
	expect(f.audios).toHaveLength(1)
	expect(f.audios[0]?.playbackRate).toBe(1.5)
	expect(f.controller.playing).toBe(true)
})

test("a voice change before the scope arrives is kept for the first selection", async () => {
	const voices: Array<string> = []
	const f = fixture({ load: async (voice) => void voices.push(voice) })
	f.controller.prepare()
	await f.controller.restart("voice-b", "cs", 1.5)
	expect(f.controller.state).toMatchObject({ kind: "preparing", intent: "play" })
	expect(f.inputs).toEqual([])
	f.controller.fail(new Error("The page did not respond."))
	await f.controller.play(async () => ({ text: "Nová věta." }))
	await settle()
	expect(voices).toEqual(["voice-b"])
	expect(f.inputs).toEqual(["Nová věta."])
	expect(f.audios).toHaveLength(1)
	expect(f.audios[0]?.playbackRate).toBe(1.5)
})

test("closing during synthesis prevents late audio and releases queued outputs", async () => {
	const synthesis = deferred<SpeechClip>()
	const f = fixture({ synthesize: () => synthesis.promise })
	await f.controller.setScope(scope, "voice", "en", 1)
	f.controller.close()
	synthesis.resolve(clip)
	await settle()
	expect(f.audios).toHaveLength(0)
	expect(f.controller.state.kind).toBe("closed")
	expect(f.disposals()).toBe(1)
})

test("a new selection replaces the scope and its sentence navigation", async () => {
	const f = fixture()
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	f.controller.pause()
	const oldAudio = required(f.audios[0])
	await f.controller.play(async () => ({ text: "Only this sentence." }))
	await settle()
	expect(oldAudio.disposed).toBe(true)
	expect(f.inputs.at(-1)).toBe("Only this sentence.")
	expect(f.controller.canNext).toBe(false)
	required(f.audios.at(-1)).end()
	await settle()
	expect(f.controller.state.kind).toBe("ended")
})

test("Play after a selection ends reads past the scope instead of repeating it", async () => {
	const f = fixture()
	await f.controller.setScope("Selected text.", "voice", "en", 1)
	await settle()
	required(f.audios[0]).end()
	await settle()
	expect(f.controller.state.kind).toBe("ended")
	await f.controller.play(
		async () => ({ text: null }),
		async () => ({ text: "Text after the selection." }),
	)
	await settle()
	expect(f.controller.playing).toBe(true)
	expect(f.inputs.at(-1)).toBe("Text after the selection.")
})

test("Play after the reading scope ends replays it when nothing follows", async () => {
	const f = fixture()
	await f.controller.setScope("Only this sentence.", "voice", "en", 1)
	await settle()
	required(f.audios[0]).end()
	await settle()
	await f.controller.play(
		async () => ({ text: null }),
		async () => ({ text: null }),
	)
	await settle()
	expect(f.inputs.filter((text) => text === "Only this sentence.")).toHaveLength(2)
})

test("continuous reading starts before extraction finishes, appends in place, and replays the extended scope", async () => {
	const extraction = deferred<PlaybackText>()
	const offsets: Array<number> = []
	const f = fixture({
		extend: (offset) => {
			offsets.push(offset)
			return extraction.promise
		},
	})
	await f.controller.setScope("First.", "voice", "en", 1, 0, true)
	await settle()
	expect(f.controller.playing).toBe(true)
	expect(offsets).toEqual([6])
	expect(f.inputs).toEqual(["First."])
	required(f.audios[0]).end()
	f.controller.pause()
	extraction.resolve({ text: " Second.", more: false })
	await settle()
	expect(f.inputs).toEqual(["First.", "Second."])
	expect(f.audios[1]?.paused).toBe(true)
	expect(f.controller.canPrevious).toBe(true)
	f.controller.mediaPlay()
	await settle()
	f.controller.updateHighlight()
	expect(f.highlights.at(-1)).toEqual([7, 12])
	required(f.audios[1]).end()
	await settle()
	expect(f.controller.state.kind).toBe("ended")
	await f.controller.play(async () => ({ text: null }))
	await settle()
	expect(f.inputs.slice(-2)).toEqual(["First.", "Second."])
	expect(offsets).toEqual([6])
})

test("closing during extraction prevents late text from restarting continuous playback", async () => {
	const extraction = deferred<PlaybackText>()
	const f = fixture({ extend: () => extraction.promise })
	await f.controller.setScope("First.", "voice", "en", 1, 0, true)
	await settle()
	f.controller.close()
	extraction.resolve({ text: " Must not play.", more: false })
	await settle()
	expect(f.inputs).toEqual(["First."])
	expect(f.audios).toHaveLength(1)
	expect(f.controller.closed).toBe(true)
})

test("a fresh selection replaces a continuous scope without inheriting its pending remainder", async () => {
	const extraction = deferred<PlaybackText>()
	const f = fixture({ extend: () => extraction.promise })
	await f.controller.setScope("First.", "voice", "en", 1, 0, true)
	await settle()
	f.controller.pause()
	const selected = f.controller.play(async () => ({ text: "Selected passage." }))
	await settle()
	expect(f.inputs.at(-1)).toBe("Selected passage.")
	extraction.resolve({ text: " Old remainder.", more: false })
	await selected
	await settle()
	expect(f.controller.canPrevious).toBe(false)
	required(f.audios.at(-1)).end()
	await settle()
	expect(f.controller.state.kind).toBe("ended")
})

test("Play resumes buffered audio without waiting for read-ahead extraction", async () => {
	const extraction = deferred<PlaybackText>()
	const f = fixture({ extend: () => extraction.promise })
	await f.controller.setScope("First.", "voice", "en", 1, 0, true)
	await settle()
	f.controller.pause()
	const resumed = f.controller.play(async () => ({ text: null }))
	await settle()
	expect(f.controller.playing).toBe(true)
	extraction.resolve({ text: " Second.", more: false })
	await resumed
})

test("a failed old extraction cannot reject a fresh selection still being captured", async () => {
	const extraction = deferred<PlaybackText>()
	const selection = deferred<PlaybackText>()
	const f = fixture({ extend: () => extraction.promise })
	await f.controller.setScope("First.", "voice", "en", 1, 0, true)
	await settle()
	f.controller.pause()
	const selected = f.controller.play(() => selection.promise)
	extraction.reject(new Error("Old page extraction failed."))
	await settle()
	expect(f.controller.state.kind).toBe("selecting")
	selection.resolve({ text: "Selected passage." })
	await selected
	await settle()
	expect(f.controller.playing).toBe(true)
	expect(f.inputs.at(-1)).toBe("Selected passage.")
})

test("sentence navigation crosses appended portions without treating a split sentence as two sentences", async () => {
	const f = fixture({ extend: async () => ({ text: " sentence. Next sentence.", more: false }) })
	await f.controller.setScope("First", "voice", "en", 1, 0, true)
	await settle()
	await f.controller.step(1)
	await settle()
	expect(f.inputs.at(-1)).toBe("Next sentence.")
	await f.controller.step(-1)
	await settle()
	expect(f.inputs.slice(-3)).toEqual(["First", "sentence. ", "Next sentence."])
})

test("closing while a selection request is pending cannot replace a scope", async () => {
	const f = fixture(),
		selection = deferred<PlaybackText>()
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	f.controller.pause()
	const pending = f.controller.play(() => selection.promise)
	f.controller.close()
	selection.resolve({ text: "Must not play." })
	await pending
	await settle()
	expect(f.inputs).not.toContain("Must not play.")
	expect(f.controller.closed).toBe(true)
})

test("closing during the ended continuation prevents a restart", async () => {
	const f = fixture()
	await f.controller.setScope("First.", "voice", "en", 1)
	await settle()
	required(f.audios[0]).end()
	await settle()
	expect(f.controller.state.kind).toBe("ended")
	const continuation = deferred<PlaybackText>()
	const pending = f.controller.play(
		async () => ({ text: null }),
		() => continuation.promise,
	)
	f.controller.close()
	continuation.resolve({ text: "Must not play." })
	await pending
	await settle()
	expect(f.controller.state.kind).toBe("closed")
	expect(f.inputs).toEqual(["First."])
})

test("a selection rejection after close does not fail a closed reader", async () => {
	const f = fixture()
	const selection = deferred<PlaybackText>()
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	f.controller.pause()
	const pending = f.controller.play(() => selection.promise)
	f.controller.close()
	selection.reject(new Error("Selection failed."))
	await pending
	await settle()
	expect(f.controller.state.kind).toBe("closed")
	expect(f.disposals()).toBe(1)
})

test("an extension rejection after close does not fail a closed reader", async () => {
	const extension = deferred<PlaybackText>()
	const f = fixture({ extend: () => extension.promise })
	await f.controller.setScope("First.", "voice", "en", 1, 0, true)
	await settle()
	f.controller.close()
	extension.reject(new Error("Extension failed."))
	await settle()
	expect(f.controller.state.kind).toBe("closed")
	expect(f.disposals()).toBe(1)
})

test("closing during a pending resume keeps the reader closed", async () => {
	const gate = deferred<void>()
	const f = fixture({ playGate: gate.promise })
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	f.controller.close()
	const afterClose = f.states.length
	gate.resolve()
	await settle()
	expect(f.controller.state.kind).toBe("closed")
	expect(f.states.slice(afterClose).every((state) => state.kind === "closed")).toBe(true)
})

test("a resume rejection after close does not fail a closed reader", async () => {
	const gate = deferred<void>()
	const f = fixture({ playGate: gate.promise })
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	f.controller.close()
	gate.reject(new Error("Playback failed."))
	await settle()
	expect(f.controller.state.kind).toBe("closed")
	expect(f.disposals()).toBe(1)
})

test("shared-model cancellation pauses without a failure or disposing the client", async () => {
	const f = fixture({
		synthesize: async () => {
			throw speechFailure("cancelled")
		},
	})
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	expect(f.controller.state).toEqual({ kind: "ready", intent: "pause" })
	expect(f.disposals()).toBe(0)
})

test("a failed re-initialization cannot replay the previous source's text", async () => {
	const f = fixture()
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	const synthesized = f.inputs.length
	f.controller.prepare()
	f.controller.fail(new Error("The page did not respond."))
	await f.controller.play(async () => ({ text: null }))
	await settle()
	expect(f.controller.state.kind).toBe("failed")
	expect(f.inputs).toHaveLength(synthesized)
})

test("a failed passage recovers when Play supplies a new selection", async () => {
	let reject = true
	const f = fixture({
		synthesize: async () => {
			if (reject) throw speechFailure("unavailable")
			return clip
		},
	})
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	expect(f.controller.state.kind).toBe("failed")
	reject = false
	await f.controller.play(async () => ({ text: "Recovered selection." }))
	await settle()
	expect(f.controller.playing).toBe(true)
	expect(f.inputs.at(-1)).toBe("Recovered selection.")
})

test("read-ahead advances one sentence and changes volume without restarting audio", async () => {
	const f = fixture()
	await f.controller.setScope(scope, "voice", "en", 1)
	await settle()
	expect(f.audios).toHaveLength(2)
	f.controller.setVolume(50)
	expect(f.audios.map((audio) => audio.volume)).toEqual([0.25, 0.25])
	required(f.audios[0]).end()
	await settle()
	expect(f.audios[1]?.plays).toBe(1)
	await f.controller.step(-1)
	await settle()
	expect(f.inputs.at(-3)).toBe("First sentence. ")
})

test("first audio follows native playing readiness and includes pre-load action time", async () => {
	const loading = deferred<void>()
	const f = fixture({ load: () => loading.promise })
	f.advance(150)
	const start = f.controller.setScope("First sentence.", "voice", "en", 1, 0)
	f.advance(500)
	loading.resolve()
	await start
	await settle()
	expect(f.buffers).toEqual([650])
	expect(f.audioTimes).toEqual([650])
	f.controller.updateHighlight()
	expect(f.highlights.at(-1)).toEqual([0, 5])
})

test("speed changes preserve active audio, queued clips, pause and media-time highlighting", async () => {
	const f = fixture()
	await f.controller.setScope(scope, "voice", "en", 1.5)
	await settle()
	const active = required(f.audios[0])
	active.currentTime = 0.5
	const revision = f.controller.revision
	const inputs = [...f.inputs]
	f.controller.setSpeed(2)
	expect(f.controller.revision).toBe(revision)
	expect(f.inputs).toEqual(inputs)
	expect(f.speeds.every((speed) => speed === 1)).toBe(true)
	expect(active.disposed).toBe(false)
	expect(active.plays).toBe(1)
	expect(active.currentTime).toBe(0.5)
	expect(f.audios.map((audio) => audio.playbackRate)).toEqual([2, 2])
	f.controller.updateHighlight()
	expect(f.highlights.at(-1)).toEqual([0, 5])
	f.controller.pause()
	f.controller.setSpeed(0.5)
	expect(active.paused).toBe(true)
	active.end()
	await settle()
	expect(f.audios.every((audio) => audio.playbackRate === 0.5)).toBe(true)
	expect(f.audios[1]?.paused).toBe(true)
})

test("speed changes during synthesis apply to the arriving clip without new generation", async () => {
	const synthesis = deferred<SpeechClip>()
	const f = fixture({ synthesize: () => synthesis.promise })
	await f.controller.setScope("First sentence.", "voice", "en", 1)
	f.controller.setSpeed(1.8)
	synthesis.resolve(clip)
	await settle()
	expect(f.inputs).toHaveLength(1)
	expect(f.audios[0]?.playbackRate).toBe(1.8)
	expect(f.controller.playing).toBe(true)
})
