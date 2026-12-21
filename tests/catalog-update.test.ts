import { downloadFile, listFiles } from "@huggingface/hub"
import { expect, test } from "bun:test"
import { join } from "node:path"
import pLimit from "p-limit"

// Pin metadata and config hashes only. Never download model weights or samples.
const revision = "5041a7a49ae5b3a0f30e6837769eb03fdbb231bd"

type UpstreamVoice = {
	key: string
	name: string
	quality: string
	files: Record<string, unknown>
	language: { code: string; name_english: string; country_english: string; name_native: string }
}

type VoiceRecord = {
	id: string
	name: string
	language: string
	nativeLanguage: string
	locale: string
	quality: string
	bytes: number
	sha256: string
	path: string
	configHash: string
	unsupported: string | null
}

test.if(process.env.CATALOG_UPDATE === "1")(
	"catalog update is opt-in: regenerates the pinned voices.json",
	async () => {
		const repo = { type: "model", name: "rhasspy/piper-voices" } as const
		const catalogBlob = await downloadFile({ repo, path: "voices.json", revision })
		if (!catalogBlob) throw new Error("Missing upstream voices catalogue")
		const catalog = JSON.parse(await catalogBlob.text()) as Record<string, UpstreamVoice>
		const files = new Map<string, { path: string; size: number; lfs?: { oid: string } }>()
		for await (const entry of listFiles({ repo, recursive: true, revision })) {
			files.set(entry.path, entry)
		}
		const limit = pLimit(8)
		const result: Array<VoiceRecord> = await limit.map(Object.values(catalog), async (voice) => {
			const path = Object.keys(voice.files).find((filePath) => filePath.endsWith(".onnx"))
			if (!path) throw new Error(`Missing model file: ${voice.key}`)
			const file = files.get(path)
			if (!file?.lfs?.oid || !/^[a-f0-9]{64}$/.test(file.lfs.oid)) throw new Error(`Missing SHA-256: ${path}`)
			const configBlob = await downloadFile({ repo, path: `${path}.json`, revision })
			if (!configBlob) throw new Error(`Missing configuration: ${voice.key}`)
			const configBytes = await configBlob.arrayBuffer()
			const config = JSON.parse(new TextDecoder().decode(configBytes)) as { phoneme_type?: string }
			const phonemeType = config.phoneme_type ?? "espeak"
			const language = voice.language
			return {
				id: voice.key,
				name: voice.name === "ljspeech" ? "LJSpeech" : voice.name.replaceAll("_", " "),
				language: `${language.name_english} (${language.country_english})`,
				nativeLanguage: language.name_native,
				locale: language.code.replaceAll("_", "-"),
				quality: voice.quality,
				bytes: file.size,
				sha256: file.lfs.oid,
				path,
				configHash: new Bun.CryptoHasher("sha256").update(configBytes).digest("hex"),
				unsupported: ["espeak", "text"].includes(phonemeType)
					? null
					: `Requires the ${phonemeType} pronunciation engine`,
			}
		})
		result.sort(
			(a, b) => a.locale.localeCompare(b.locale) || a.name.localeCompare(b.name) || a.quality.localeCompare(b.quality),
		)
		await Bun.write(
			join(import.meta.dirname, "..", "src", "speech", "voices.json"),
			JSON.stringify({ revision, voices: result }, null, "\t") + "\n",
		)
		expect(result.length).toBeGreaterThan(0)
	},
	600_000,
)
