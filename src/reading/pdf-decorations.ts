import type { PDFPageProxy } from "pdfjs-dist"

import { concatDocuments, type ReadingDocument, type TextRun } from "./document.ts"
import { sliceDocument } from "./selection.ts"

interface MarginLine {
	from: number
	to: number
	text: string
	y: number
	edge: "top" | "bottom"
}

export interface PdfReadingPage {
	document: ReadingDocument
	margins: MarginLine[]
}

/** Match physical lines, not individual spans: a footnote marker is not a page number. */
export function pdfMarginLines(
	content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
	runs: readonly (TextRun | undefined)[],
	viewport: Pick<ReturnType<PDFPageProxy["getViewport"]>, "rotation" | "scale" | "height" | "convertToViewportPoint">,
): MarginLine[] {
	// Leave rotated layouts alone rather than guessing which edge contains page furniture.
	if (viewport.rotation !== 0) return []
	const lines: { from: number; to: number; text: string; y: number; height: number }[] = []
	let line: (typeof lines)[number] | undefined
	let index = 0
	for (const item of content.items) {
		if (!("str" in item)) continue
		const run = runs[index++]
		if (run && (item.str.trim() || line)) {
			const [, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
			if (item.dir === "ttb" || Math.abs(item.transform[1]) > 0.01 || Math.abs(item.transform[2]) > 0.01) {
				return []
			}
			if (!line || Math.abs(line.y - y) > 2) {
				line = { from: run.from, to: run.to, text: item.str, y, height: item.height * viewport.scale }
				lines.push(line)
			} else {
				line.to = run.to
				line.text += item.str
				line.height = Math.max(line.height, item.height * viewport.scale)
			}
		}
		if (item.hasEOL) line = undefined
	}
	return lines.flatMap((line) => {
		const y = line.y / viewport.height
		if (y < 0 || y > 1 || (y > 0.08 && y < 0.92)) return []
		// Body lines, captions and footnotes normally have another line close by.
		if (lines.some((other) => other !== line && Math.abs(other.y - line.y) < Math.max(12, line.height * 2))) return []
		return [{ from: line.from, to: line.to, text: line.text.trim(), y, edge: y <= 0.08 ? "top" : "bottom" }]
	})
}

function lineKey(line: MarginLine) {
	return `${line.edge}:${line.text.replace(/\s+/gu, " ").toLowerCase()}`
}

/** Filtering never changes the raw page documents used for explicit selections. */
export function pdfReadingDocument(pages: readonly PdfReadingPage[], startPage = 0, startOffset = 0): ReadingDocument {
	const matches = new Map<string, { page: number; line: MarginLine }[]>()
	for (const [page, { margins }] of pages.entries()) {
		for (const line of margins) {
			const key = lineKey(line)
			const group = matches.get(key) ?? []
			group.push({ page, line })
			matches.set(key, group)
		}
	}
	const parts: ReadingDocument[] = []
	for (let page = startPage; page < pages.length; page++) {
		const { document, margins } = pages[page]!
		let cursor = page === startPage ? startOffset : 0
		for (const line of margins) {
			const pageNumber =
				/^(?:page\s+\d+|\d+\s*(?:\/|of)\s*\d+)$/iu.test(line.text) ||
				(line.edge === "bottom" && /^\d+$/u.test(line.text))
			const key = lineKey(line)
			const repeatedPages = new Set(
				matches
					.get(key)
					?.filter((match) => Math.abs(match.line.y - line.y) <= 0.015)
					.map((match) => match.page),
			)
			if (!pageNumber && repeatedPages.size < 3) continue
			if (line.to <= cursor) continue
			if (line.from > cursor) parts.push(sliceDocument(document, cursor, line.from))
			cursor = line.to
		}
		parts.push(sliceDocument(document, cursor, document.text.length))
	}
	return concatDocuments(parts)
}
