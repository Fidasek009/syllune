import type { ReadingDocument, TextRun } from "@/reading/document.ts"
import type { PDFPageProxy } from "pdfjs-dist"

import { normalizeDocument } from "@/reading/normalize.ts"
import { pdfMarginLines, pdfReadingDocument } from "@/reading/pdf-decorations.ts"
import { sliceDocument } from "@/reading/selection.ts"
import { expect, test } from "bun:test"

const viewport = {
	height: 800,
	scale: 1,
	rotation: 0,
	convertToViewportPoint: (x: number, y: number) => [x - 20, 830 - y],
}

// The test runtime has no DOM Text constructor, so fake nodes carry only data.
function fakeText(data: string): Text {
	return { data } as Text
}

function page(lines: Array<{ text: string; y: number; end?: boolean; height?: number; x?: number }>) {
	const content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>> = {
		items: [],
		styles: {},
		lang: null,
	}
	const document: ReadingDocument = { text: "", runs: [] }
	const runs: Array<(TextRun & { node: Text }) | undefined> = []
	for (const { text, y, end = true, height = 10, x = 50 } of lines) {
		content.items.push({
			str: text,
			dir: "ltr",
			transform: [height, 0, 0, height, x, 830 - y],
			width: text.length * 5,
			height,
			fontName: "test",
			hasEOL: end,
		})
		const run = text
			? {
					from: document.text.length,
					to: document.text.length + text.length,
					node: fakeText(text),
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
	const bodyRun = pages[0]?.runs[1]
	if (!bodyRun) throw new Error("Expected a body run on the first page")
	const rebound = fakeText("Section 1")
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

test("thesis-position headers and page numbers are skipped without dropping a unique table caption", () => {
	const pages = Array.from({ length: 3 }, (_, index) =>
		page([
			{ text: "Running thesis header", y: viewport.height * 0.13481096105191887 },
			{ text: `Table ${index + 1}: Measurements`, y: 133.6 },
			{ text: "Body text.", y: 200 },
			{ text: "Last body line.", y: 630 },
			{ text: String(index + 1), y: viewport.height * 0.8374419460974711 },
		]),
	)
	const reading = pdfReadingDocument(pages)
	expect(reading.text).not.toContain("Running thesis header")
	expect(reading.text).toContain("Table 1: Measurements")
	expect(reading.text).toContain("Body text.")
	expect(reading.text).toContain("Last body line.")
	for (const number of ["1", "2", "3"]) expect(reading.text).not.toContain(`\n${number}\n`)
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

test("sequential folios identify changing book headers without removing body headings or nearby numbered text", () => {
	const pages = ["Bad Code", "A different section", "Another section"].map((title, index) =>
		page([
			{ text: String(index + 3), x: 430, y: 52, end: false },
			{ text: title, x: 80, y: 52 },
			{ text: title, y: 90, height: 14 },
			{ text: "Body prose.", y: 120 },
			{ text: String(index + 1), y: 750, end: false },
			{ text: " Footnote.", x: 60, y: 750 },
		]),
	)
	const reading = pdfReadingDocument(pages)
	for (const title of ["Bad Code", "A different section", "Another section"])
		expect(reading.text.split(title)).toHaveLength(2)
	expect(reading.text).not.toContain("3Bad Code")
	expect(reading.text).toContain("1 Footnote.")
	expect(reading.text).toContain("Body prose.")
	expect(pages[0]?.document.text).toContain("3Bad Code")
})

test("Roman folios need a matching page sequence, with or without a separated running title", () => {
	const pages = (
		[
			["viii", "xx"],
			["ix", "xxi"],
			["x", "xxii"],
		] as const
	).map(([number, roman], index) =>
		page([
			{ text: number, x: 430, y: 52, end: false },
			{ text: `Running title ${index}`, x: 80, y: 52 },
			{ text: "Body prose.", y: 100 },
			{ text: roman, y: 775 },
		]),
	)
	expect(pdfReadingDocument(pages).text.replaceAll(/\s+/gu, " ").trim()).toBe("Body prose. Body prose. Body prose.")
	expect(pdfReadingDocument(pages.slice(0, 2)).text).toContain("viii")
})

test("page sequences distinguish a close footer from repeated nearby footnote markers", () => {
	const pages = Array.from({ length: 3 }, (_, index) =>
		page([
			{ text: "Body prose.", y: 200 },
			{ text: "1", y: 720 },
			{ text: "A footnote explains this.", y: 730 },
			{ text: "Last body line.", y: 762 },
			{ text: String(index + 93), y: 775 },
		]),
	)
	const reading = pdfReadingDocument(pages)
	for (const number of ["93", "94", "95"]) expect(reading.text).not.toContain(number)
	expect(reading.text.match(/\n1\n/gu)).toHaveLength(3)
	expect(reading.text.match(/A footnote explains this/gu)).toHaveLength(3)
	expect(reading.text.match(/Last body line/gu)).toHaveLength(3)
})

test("continuation uses raw page offsets while explicit selection sources remain unchanged", () => {
	const pages = Array.from({ length: 3 }, () =>
		page([
			{ text: "Running header", y: 35 },
			{ text: "Before. After.", y: 100 },
			{ text: "Running footer", y: 775 },
		]),
	)
	const lastPage = pages[2]
	if (!lastPage) throw new Error("Expected a third page")
	const raw = lastPage.document
	const reading = normalizeDocument(pdfReadingDocument(pages, 2, raw.text.indexOf("After.")), true)
	expect(reading.text.trim()).toBe("After.")
	expect(reading.runs[0]?.offset).toBe(8)
	expect(raw.text).toBe("Running header\nBefore. After.\nRunning footer\n\n")
	expect(raw.runs.map((run) => run.node.data)).toEqual(["Running header", "Before. After.", "Running footer"])
	expect(pdfReadingDocument(pages, 2, raw.text.length).text).toBe("")
	const end = raw.text.indexOf("After.")
	const portion = [...pages.slice(0, 2), { ...lastPage, document: sliceDocument(raw, 0, end) }]
	expect(normalizeDocument(pdfReadingDocument(portion, 2), true).text.trim()).toBe("Before.")
	expect(pdfReadingDocument(portion, 2, end).text).toBe("")
})

test("preceding pages supply the only repetition evidence for alternating headers in a continuation", () => {
	const pages = Array.from({ length: 6 }, (_, index) =>
		page([
			{ text: index % 2 ? "Even header" : "Odd header", y: 108 },
			{ text: `Body ${index + 1}.`, y: 200 },
		]),
	)
	expect(pdfReadingDocument(pages.slice(4)).text).toContain("Odd header")
	expect(pdfReadingDocument(pages.slice(4)).text).toContain("Even header")
	const continuation = pdfReadingDocument(pages, 4)
	expect(continuation.text).not.toContain("header")
	expect(continuation.text).toContain("Body 5.")
	expect(continuation.text).toContain("Body 6.")
	expect(continuation.text).not.toContain("Body 4.")
	expect(pdfReadingDocument(pages, 0, 0, 1).text.trim()).toBe("Body 1.")
})

test("cached nonadjacent pages retain their real folio offsets when supplying context", () => {
	const pages = [33, 35, 37].map((number) =>
		Object.assign(
			page([
				{ text: String(number - 31), x: 430, y: 52, end: false },
				{ text: `Running title ${number}`, x: 80, y: 52 },
				{ text: `Body ${number}.`, y: 100 },
			]),
			{ number },
		),
	)
	expect(pdfReadingDocument(pages, 0, 0, 1).text.trim()).toBe("Body 33.")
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
	const item = fixture.content.items[0]
	if (!item || !("str" in item)) throw new Error("The fixture must contain text")
	item.transform = [0, 10, -10, 0, 50, 730]
	expect(pdfMarginLines(fixture.content, fixture.runs, viewport)).toEqual([])
})
