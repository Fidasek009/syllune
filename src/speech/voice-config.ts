const MIN_SAMPLE_RATE = 8000
const MAX_SAMPLE_RATE = 48_000
const MAX_INFERENCE_VALUE = 10
const MAX_PHONEME_ID = 65_535
const MAX_HOP_LENGTH = 8192

export type VoiceConfig = {
	audio: { sample_rate: number }
	espeak: { voice: string }
	inference: { noise_scale: number; length_scale: number; noise_w: number }
	phoneme_id_map: Record<string, Array<number>>
	phoneme_type?: string
	num_speakers?: number
	hop_length?: number
	phoneme_map?: Record<string, Array<string>>
}
export function validateConfig(value: unknown): asserts value is VoiceConfig {
	if (value == null || typeof value !== "object") throw new Error("Invalid voice configuration")
	// The throws below prove each field. Partial lets this code read fields before those throws run.
	const config = value as Partial<VoiceConfig>
	const phonemeIdMap = config.phoneme_id_map
	if (!phonemeIdMap || typeof phonemeIdMap !== "object") throw new Error("Invalid voice configuration")
	if (
		!config.audio ||
		!Number.isInteger(config.audio.sample_rate) ||
		config.audio.sample_rate < MIN_SAMPLE_RATE ||
		config.audio.sample_rate > MAX_SAMPLE_RATE ||
		!config.espeak ||
		typeof config.espeak.voice !== "string" ||
		!config.inference ||
		![config.inference.noise_scale, config.inference.length_scale, config.inference.noise_w].every(
			(scale) => Number.isFinite(scale) && scale >= 0 && scale <= MAX_INFERENCE_VALUE,
		) ||
		!["_", "^", "$", " "].every((key) => Array.isArray(phonemeIdMap[key])) ||
		Object.values(phonemeIdMap).some(
			(ids) =>
				!Array.isArray(ids) ||
				!ids.length ||
				ids.some((id) => !Number.isSafeInteger(id) || id < 0 || id > MAX_PHONEME_ID),
		)
	)
		throw new Error("Invalid voice configuration")
	if (config.num_speakers !== undefined && (!Number.isInteger(config.num_speakers) || config.num_speakers < 1))
		throw new Error("Invalid speaker count")
	if (
		(config.phoneme_type !== undefined && typeof config.phoneme_type !== "string") ||
		(config.hop_length !== undefined &&
			(!Number.isSafeInteger(config.hop_length) || config.hop_length < 1 || config.hop_length > MAX_HOP_LENGTH)) ||
		(config.phoneme_map !== undefined &&
			(config.phoneme_map === null ||
				typeof config.phoneme_map !== "object" ||
				Array.isArray(config.phoneme_map) ||
				Object.values(config.phoneme_map).some(
					(mapped) => !Array.isArray(mapped) || mapped.some((symbol) => typeof symbol !== "string"),
				)))
	)
		throw new Error("Invalid voice configuration")
}
