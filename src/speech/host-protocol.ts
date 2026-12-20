import { browser } from "wxt/browser"

import { MAX_VOICE_ID_LENGTH } from "./protocol.ts"

export const SPEECH_CLIENT_PORT = "speech-client"
export const SPEECH_SERVER_PORT = "speech-server"
export const SPEECH_GPU_FAILURE_KEY = "speechGpuFailed"

export type SpeechHostCommand =
	| { type: "installed-voices" }
	| { type: "prepare-speech-host" }
	| { type: "reserve-speech-host" }
	| { type: "claim-speech-host-close" }
	| { type: "release-speech-host-close" }
	| { type: "close-idle-speech-host" }
	| { type: "connect-speech-host" }
	| { type: "speech-voice-deleted"; id: string }
	| { type: "speech-gpu-available" }
	| { type: "speech-gpu-failed" }

export type SpeechHostReply = { ok: boolean }
export type SpeechHostResponse<C extends SpeechHostCommand> = C extends { type: "installed-voices" }
	? Array<string>
	: SpeechHostReply

type SpeechHostHandlers = {
	[Tag in SpeechHostCommand["type"]]?: (
		command: Extract<SpeechHostCommand, { type: Tag }>,
	) =>
		| SpeechHostResponse<Extract<SpeechHostCommand, { type: Tag }>>
		| Promise<SpeechHostResponse<Extract<SpeechHostCommand, { type: Tag }>>>
}

/** A typed registry prevents sender/receiver tag drift and validates before dispatch. */
export function speechHostDispatcher(handlers: SpeechHostHandlers) {
	return (command: unknown): Promise<unknown> | undefined => {
		if (command == null || typeof command !== "object") return undefined
		const tag: unknown = "type" in command ? command.type : undefined
		if (typeof tag !== "string" || !Object.hasOwn(handlers, tag)) return undefined
		switch (tag) {
			case "installed-voices":
				return Promise.resolve(handlers["installed-voices"]?.({ type: tag }))
			case "prepare-speech-host":
				return Promise.resolve(handlers["prepare-speech-host"]?.({ type: tag }))
			case "reserve-speech-host":
				return Promise.resolve(handlers["reserve-speech-host"]?.({ type: tag }))
			case "claim-speech-host-close":
				return Promise.resolve(handlers["claim-speech-host-close"]?.({ type: tag }))
			case "release-speech-host-close":
				return Promise.resolve(handlers["release-speech-host-close"]?.({ type: tag }))
			case "close-idle-speech-host":
				return Promise.resolve(handlers["close-idle-speech-host"]?.({ type: tag }))
			case "connect-speech-host":
				return Promise.resolve(handlers["connect-speech-host"]?.({ type: tag }))
			case "speech-voice-deleted": {
				const id =
					"id" in command &&
					typeof command.id === "string" &&
					command.id.length > 0 &&
					command.id.length <= MAX_VOICE_ID_LENGTH
						? command.id
						: undefined
				return id === undefined
					? Promise.reject(new Error("Invalid speech host command"))
					: Promise.resolve(handlers["speech-voice-deleted"]?.({ type: tag, id }))
			}
			case "speech-gpu-available":
				return Promise.resolve(handlers["speech-gpu-available"]?.({ type: tag }))
			case "speech-gpu-failed":
				return Promise.resolve(handlers["speech-gpu-failed"]?.({ type: tag }))
		}
		return undefined
	}
}

export function isSpeechHostReply(response: unknown): response is SpeechHostReply {
	return response != null && typeof response === "object" && "ok" in response && typeof response.ok === "boolean"
}

/** Outgoing commands and their replies share the same contract in all hosts. */
function isSpeechHostResponse<C extends SpeechHostCommand>(
	command: C,
	response: unknown,
): response is SpeechHostResponse<C> {
	return command.type === "installed-voices"
		? Array.isArray(response) &&
				response.every((id: unknown) => typeof id === "string" && id.length <= MAX_VOICE_ID_LENGTH)
		: isSpeechHostReply(response)
}

export async function sendSpeechHost<C extends SpeechHostCommand>(command: C): Promise<SpeechHostResponse<C>> {
	const response: unknown = await browser.runtime.sendMessage(command)
	if (!isSpeechHostResponse(command, response)) throw new Error(`Invalid speech host reply to ${command.type}`)
	return response
}
