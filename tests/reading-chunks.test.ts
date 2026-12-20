import { readingChunks, readingPartEnd, sentenceTarget } from "@/reading/chunks.ts"
import { expect, test } from "bun:test"

test("capture portions prefer word boundaries, preserve selected text, and never split surrogate pairs", () => {
	expect(readingPartEnd("First second third.", 0, 15)).toBe(13)
	expect(readingPartEnd("First second third.", 0, 5, 12)).toBe(13)
	expect(readingPartEnd("abcd😀ef", 0, 5)).toBe(4)
	expect(readingPartEnd("abcd😀ef", 4, 2)).toBe(6)
})

test("bounded chunks preserve sentence navigation and Unicode source offsets", () => {
	const text = `First sentence. ${"A long paragraph with an emoji 😀 and Czech diacritics čřž. ".repeat(8)}Last sentence.`
	const chunks = readingChunks(text, "en")
	expect(chunks.length).toBeGreaterThan(3)
	expect(chunks.every((chunk) => chunk.end - chunk.start <= 240)).toBe(true)
	expect(
		chunks
			.map((chunk) => text.slice(chunk.start, chunk.end))
			.join(" ")
			.replaceAll(/\s+/g, " ")
			.trim(),
	).toBe(text.replaceAll(/\s+/g, " ").trim())
	const first = chunks[0]
	const last = chunks.at(-1)
	if (!first || !last) throw new Error("Expected at least one reading chunk")
	expect(text.slice(first.start, first.end)).toBe("First sentence. ")
	expect(last.sentence).toBeGreaterThan(first.sentence)
})

test("Markdown headings and unpunctuated blocks are separate navigation stops", () => {
	const text =
		"MD Dash\nA dashboard for Markdown\nInstall the application\nStart listening to your documents\nAnother paragraph. A final sentence."
	const chunks = readingChunks(text)
	const last = chunks.length - 1
	const previous = sentenceTarget(chunks, last, -1)
	const previousChunk = chunks[previous]
	if (!previousChunk) throw new Error("Expected a previous reading chunk")
	expect(text.slice(previousChunk.start, previousChunk.end)).toBe("Another paragraph. ")
	expect(sentenceTarget(chunks, 3, -1)).toBe(2)
	expect(sentenceTarget(chunks, 2, 1)).toBe(3)
	expect(sentenceTarget(chunks, last, 1)).toBe(-1)
})

test("first audio uses a short word-bounded chunk while navigation keeps the whole sentence", () => {
	const text =
		"This deliberately longer opening sentence keeps every word in order while allowing the first audio to start before the rest of the sentence is ready. Next sentence."
	const chunks = readingChunks(text)
	const first = chunks[0]
	if (!first) throw new Error("Expected a first reading chunk")
	expect(first.end - first.start).toBeLessThanOrEqual(48)
	expect(text[first.end]).toBe(" ")
	expect(chunks[1]?.sentence).toBe(first.sentence)
	const next = sentenceTarget(chunks, 0, 1)
	const nextChunk = chunks[next]
	if (!nextChunk) throw new Error("Expected a next reading chunk")
	expect(text.slice(nextChunk.start, nextChunk.end)).toBe("Next sentence.")
	expect(chunks.map((chunk) => text.slice(chunk.start, chunk.end).trim()).join(" ")).toBe(text)
})

test("the short opening keeps long compound words intact within the normal chunk limit", () => {
	const word = "implementation-independent-interoperability-requirements"
	const text = `${word} preserve correct pronunciation. Next sentence.`
	const chunks = readingChunks(text)
	const first = chunks[0]
	if (!first) throw new Error("Expected a first reading chunk")
	expect(text.slice(first.start, first.end)).toBe(word)
	expect(chunks.every((chunk) => chunk.end - chunk.start <= 240)).toBe(true)
	expect(chunks.map((chunk) => text.slice(chunk.start, chunk.end).trim()).join(" ")).toBe(text)
})
