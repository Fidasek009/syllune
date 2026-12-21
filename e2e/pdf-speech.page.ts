import type { SpeechClip } from "@/speech/protocol.ts"
import type { WorkerCommand } from "@/speech/worker-protocol.ts"

import { readingChunks } from "@/reading/chunks.ts"
import { getVoice } from "@/speech/catalog.ts"
import { instrumentModel } from "@/speech/instrument.ts"
import { browser } from "wxt/browser"

import { writeStoredVoice } from "./voice-fixtures.page.ts"

type WorkerReply = {
	id: number
	ok: boolean
	error?: string
} & SpeechClip

export async function provisionVoice(base: string) {
	const bytes = await (await fetch(base + "model")).arrayBuffer()
	const voice = getVoice("en_US-ljspeech-medium")
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex()
	if (digest !== voice.sha256) throw Error("Wrong model fixture")
	const config = await (await fetch(base + "config")).json()
	const model = instrumentModel(bytes).buffer
	await writeStoredVoice({ id: voice.id, sourceHash: digest, config, model })
	await browser.storage.local.set({ voice: voice.id })
}

export async function checkSpeech(text: string, base: string) {
	const worker = new Worker(new URL("runtime/cpu/speech.js", location.href), { type: "module" })
	let id = 0
	const request = (value: WorkerCommand, transfer: Array<Transferable> = []) =>
		new Promise<WorkerReply>((resolve, reject) => {
			const requestId = ++id
			function cleanup() {
				clearTimeout(timeout)
				worker.removeEventListener("error", onError)
				worker.removeEventListener("message", onMessage)
			}
			function onError(event: ErrorEvent) {
				cleanup()
				reject(Error(event.message))
			}
			function onMessage(event: MessageEvent<WorkerReply>) {
				if (event.data.id !== requestId) return
				cleanup()
				if (event.data.ok) resolve(event.data)
				else reject(Error(event.data.error))
			}
			const timeout = setTimeout(() => {
				cleanup()
				reject(Error("Test worker timed out"))
			}, 90_000)
			worker.addEventListener("error", onError)
			worker.addEventListener("message", onMessage)
			worker.postMessage({ ...value, id: requestId }, transfer)
		})
	try {
		const bytes = await (await fetch(base + "model")).arrayBuffer()
		if (
			new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex() !== getVoice("en_US-ljspeech-medium").sha256
		)
			throw Error("Wrong model fixture")
		const config = await (await fetch(base + "config")).json()
		const model = instrumentModel(bytes).buffer
		await request({ type: "load", voice: "en_US-ljspeech-medium", model, config }, [model])
		let samples = 0,
			words = 0,
			chunks = 0
		for (const part of readingChunks(text)) {
			const input = text.slice(part.start, part.end)
			const result = await request({ type: "synthesize", text: input, speed: 1 })
			if (!result.pcm.some((sample) => Math.abs(sample) > 0.001) || !result.words.length)
				throw Error("Empty or silent speech")
			if (result.words.some((word) => word.start < 0 || word.end > input.length || word.end <= word.start))
				throw Error("Invalid source mapping")
			samples += result.pcm.length
			words += result.words.length
			chunks++
		}
		const compound = await request({ type: "synthesize", text: "pre-exascale computing.", speed: 1 })
		const aligned = compound.words.find((word) => word.start === 0)
		if (aligned?.end !== 12) throw Error("Neural compound highlight did not cover the full word")
		return {
			characters: text.length,
			chunks,
			words,
			samples,
			audioSeconds: samples / config.audio.sample_rate,
			compoundAligned: true,
			backend: "CPU",
			model: "en_US-ljspeech-medium",
		}
	} finally {
		worker.terminate()
	}
}
