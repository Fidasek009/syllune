/** The extension stores shared settings under these keys. Model bytes stay in IndexedDB. */
export const localKeys = {
	voice: "voice",
	speed: "speed",
	volume: "volume",
	lastSpeechPerformance: "lastSpeechPerformance",
	voiceChange: "voiceChange",
} as const
