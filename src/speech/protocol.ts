import type { SpeechDiagnostics } from "./diagnostics.ts"
import type { SpeechFailureCode } from "./errors.ts"
import type { WordTiming } from "./phonemes.ts"

export const MAX_VOICE_ID_LENGTH = 160
export const MAX_SPEECH_TEXT_LENGTH = 4000
const MIN_PLAYBACK_SPEED = 0.5
const MAX_PLAYBACK_SPEED = 2

export type SpeechClip = {
	pcm: Float32Array<ArrayBuffer>
	sampleRate: number
	words: Array<WordTiming>
	skippedText?: boolean
}

export type VoiceChange = {
	id: string
	deleted: boolean
	revision: string
}
export function isVoiceChange(value: unknown): value is VoiceChange {
	return (
		value !== null &&
		typeof value === "object" &&
		"id" in value &&
		typeof value.id === "string" &&
		value.id.length <= MAX_VOICE_ID_LENGTH &&
		"deleted" in value &&
		typeof value.deleted === "boolean" &&
		"revision" in value &&
		typeof value.revision === "string"
	)
}

export type SpeechRequest = { id: number } & (
	{ type: "load"; voice: string } | { type: "synthesize"; text: string; speed: number } | { type: "cancel" }
)
export type SpeechResponse = {
	id: number
	ok: boolean
	code?: SpeechFailureCode
	diagnostics?: SpeechDiagnostics
	clip?: {
		pcm: string | Float32Array<ArrayBuffer>
		sampleRate: number
		words: Array<WordTiming>
		skippedText?: boolean
	}
}
export function speechRequest(value: unknown): value is SpeechRequest {
	if (
		value === null ||
		typeof value !== "object" ||
		!("id" in value) ||
		!Number.isSafeInteger(value.id) ||
		!("type" in value)
	)
		return false
	if (value.type === "cancel") return true
	if (value.type === "load")
		return "voice" in value && typeof value.voice === "string" && value.voice.length <= MAX_VOICE_ID_LENGTH
	return (
		value.type === "synthesize" &&
		"text" in value &&
		typeof value.text === "string" &&
		value.text.length <= MAX_SPEECH_TEXT_LENGTH &&
		"speed" in value &&
		typeof value.speed === "number" &&
		Number.isFinite(value.speed) &&
		value.speed >= MIN_PLAYBACK_SPEED &&
		value.speed <= MAX_PLAYBACK_SPEED
	)
}
