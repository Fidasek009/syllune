import type { PDFPageProxy } from "pdfjs-dist"

import { expect, test } from "bun:test"

import { type ReadingDocument, type TextRun } from "../src/reading/document.ts"
import { normalizeDocument } from "../src/reading/normalize.ts"
import { pdfMarginLines, pdfReadingDocument } from "../src/reading/pdf-decorations.ts"
import { sliceDocument } from "../src/reading/selection.ts"

const viewport = {
	height: 800,
	scale: 1,
	rotation: 0,
	convertToViewportPoint: (x: number, y: number) => [x - 20, 830 - y],
}

function page(lines: { text: string; y: number; end?: boolean; height?: number }[]) {
	const content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>> = {
		items: [],
		styles: {},
		lang: null,
	}
	const document: ReadingDocument = { text: "", runs: [] }
	const runs: ((TextRun & { node: Text }) | undefined)[] = []
	for (const { text, y, end = true, height = 10 } of lines) {
		content.items.push({
			str: text,
			dir: "ltr",
			transform: [height, 0, 0, height, 50, 830 - y],
			width: text.length * 5,
			height,
			fontName: "test",
			hasEOL: end,
		})
		const run = text
			? {
					from: document.text.length,
					to: document.text.length + text.length,
					node: { data: text } as Text,
					offset: 0,
				}
			: undefined
		runs.push(run)
		if (run) document.runs.push(run)
		document.text += text
		if (end && !document.text.endsWith("\n")) document.text += "\n"
	}
	document.text = document.text.replace(/\n?$/u, "\n\n")
	return { document, content, runs, margins: pdfMarginLines(content, runs, viewport) }
}

test("automatic reading skips repeated margin lines but retains body text and live mappings", () => {
	const pages = Array.from({ length: 6 }, (_, index) =>
		page([
			{ text: index % 2 ? "Research journal" : "Study title", y: 32 },
			{ text: `Section ${index + 1}`, y: 100 },
			{ text: "Repeated body text.", y: 130 },
			{ text: "A useful caption.", y: 650 },
			{ text: "A footnote explains this.", y: 700 },
			{ text: "Its second line stays too.", y: 712 },
			{ text: "Publisher", y: 775 },
		]),
	)
	const reading = normalizeDocument(pdfReadingDocument(pages), true)
	expect(reading.text).not.toContain("Research journal")
	expect(reading.text).not.toContain("Study title")
	expect(reading.text).not.toContain("Publisher")
	expect(reading.text.match(/Repeated body text\./gu)).toHaveLength(6)
	expect(reading.text).toContain("Section 1")
	expect(reading.text).toContain("A useful caption.")
	expect(reading.text).toContain("A footnote explains this. Its second line stays too.")
	for (const run of reading.runs)
		expect(reading.text.slice(run.from, run.to)).toBe(run.node.data.slice(run.offset, run.offset + run.to - run.from))
	const bodyRun = pages[0]!.runs[1]!
	const rebound = { data: "Section 1" } as Text
	bodyRun.node = rebound
	expect(reading.runs.find((run) => reading.text.slice(run.from, run.to) === "Section 1")?.node).toBe(rebound)
})

test("isolated page numbers and split Page labels are skipped even in a short document", () => {
	const pages = [
		page([
			{ text: "Heading", y: 100 },
			{ text: "First page.", y: 130 },
			{ text: "1", y: 775 },
		]),
		page([
			{ text: "Second page.", y: 100 },
			{ text: "Page", y: 775, end: false },
			{ text: " ", y: 775, end: false, height: 0 },
			{ text: "2", y: 775 },
		]),
	]
	expect(normalizeDocument(pdfReadingDocument(pages), true).text.trim()).toBe("Heading First page.\n\n\nSecond page.")
})

test("unique headings, body numbers, adjacent footnotes and insufficient header evidence stay readable", () => {
	const pages = [0, 1].map(() =>
		page([
			{ text: "Chapter title", y: 35 },
			{ text: "Body.", y: 100 },
			{ text: "42", y: 400 },
			{ text: "1", y: 760, end: false },
			{ text: " Footnote text.", y: 760 },
			{ text: "Its continuation.", y: 772 },
		]),
	)
	const reading = pdfReadingDocument(pages)
	expect(reading.text.match(/Chapter title/gu)).toHaveLength(2)
	expect(reading.text.match(/42/gu)).toHaveLength(2)
	expect(reading.text.match(/1 Footnote text\./gu)).toHaveLength(2)
	expect(reading.text.match(/Its continuation\./gu)).toHaveLength(2)
})

test("continuation uses raw page offsets while explicit selection sources remain unchanged", () => {
	const pages = Array.from({ length: 3 }, () =>
		page([
			{ text: "Running header", y: 35 },
			{ text: "Before. After.", y: 100 },
			{ text: "Running footer", y: 775 },
		]),
	)
	const raw = pages[2]!.document
	const reading = normalizeDocument(pdfReadingDocument(pages, 2, raw.text.indexOf("After.")), true)
	expect(reading.text.trim()).toBe("After.")
	expect(reading.runs[0]?.offset).toBe(8)
	expect(raw.text).toBe("Running header\nBefore. After.\nRunning footer\n\n")
	expect(raw.runs.map((run) => run.node.data)).toEqual(["Running header", "Before. After.", "Running footer"])
	expect(pdfReadingDocument(pages, 2, raw.text.length).text).toBe("")
	const end = raw.text.indexOf("After.")
	const portion = [...pages.slice(0, 2), { ...pages[2]!, document: sliceDocument(raw, 0, end) }]
	expect(normalizeDocument(pdfReadingDocument(portion, 2), true).text.trim()).toBe("Before.")
	expect(pdfReadingDocument(portion, 2, end).text).toBe("")
})

test("matching text at different edges or different heights is not treated as a repeated header", () => {
	const pages = [30, 60, 775].map((y) =>
		page([
			{ text: "Important", y },
			{ text: "Body.", y: 200 },
		]),
	)
	expect(pdfReadingDocument(pages).text.match(/Important/gu)).toHaveLength(3)
})

test("rotated layouts are left unfiltered", () => {
	const fixture = page([
		{ text: "Body.", y: 100 },
		{ text: "1", y: 775 },
	])
	expect(pdfMarginLines(fixture.content, fixture.runs, { ...viewport, rotation: 90 })).toEqual([])
	const item = fixture.content.items[0]!
	if (!("str" in item)) throw new Error("The fixture must contain text")
	item.transform = [0, 10, -10, 0, 50, 730]
	expect(pdfMarginLines(fixture.content, fixture.runs, viewport)).toEqual([])
})
