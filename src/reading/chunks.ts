import { readingPartCharacters } from "./limits.ts"

// The first chunk stays short so the first audio starts sooner. Later chunks are larger for read-ahead.
const firstChunkCharacters = 48
const chunkCharacters = 240

export function readingPartEnd(
	text: string,
	start: number,
	limit = readingPartCharacters,
	selectionEnd = start,
): number {
	let end = Math.min(text.length, Math.max(selectionEnd, start + limit))
	const boundary = text.lastIndexOf(" ", end)
	if (boundary >= selectionEnd && boundary > start + (end - start) / 2) end = boundary + 1
	if (/[\uDC00-\uDFFF]/u.test(text[end] ?? "")) end--
	return end
}

export type ReadingChunk = {
	start: number
	end: number
	sentence: number
}
export function readingChunks(text: string, language = "en"): Array<ReadingChunk> {
	const chunks: Array<ReadingChunk> = []
	let sentence = 0
	const segmenter = new Intl.Segmenter(language, { granularity: "sentence" })
	// Block breaks are segment breaks too. ICU may join those lines, so split them here first.
	for (const block of text.matchAll(/[^\n]+/gu)) {
		for (const part of segmenter.segment(block[0])) {
			let start = block.index + part.index
			const limit = start + part.segment.length
			while (start < limit) {
				while (start < limit && /\s/u.test(text[start] ?? "")) start++
				if (start === limit) break
				let end = Math.min(start + (chunks.length === 0 ? firstChunkCharacters : chunkCharacters), limit)
				if (end < limit) {
					const boundary = text.lastIndexOf(" ", end)
					if (boundary > start) end = boundary
					else {
						// Do not cut a long word just to keep the opener short.
						const ceiling = Math.min(start + chunkCharacters, limit)
						const next = text.indexOf(" ", end)
						end = next >= 0 && next < ceiling ? next : ceiling
					}
				}
				if (end < limit && /[\uDC00-\uDFFF]/u.test(text[end] ?? "")) end--
				chunks.push({ start, end, sentence })
				start = end
			}
			sentence++
		}
	}
	return chunks
}

export function sentenceTarget(chunks: ReadonlyArray<ReadingChunk>, cursor: number, direction: -1 | 1): number {
	const current = Math.min(Math.max(0, cursor), chunks.length - 1)
	const sentence = chunks[current]?.sentence ?? 0
	if (direction === 1) return chunks.findIndex((chunk) => chunk.sentence > sentence)
	if (sentence === 0) return 0
	return chunks.findIndex((chunk) => chunk.sentence === sentence - 1)
}
