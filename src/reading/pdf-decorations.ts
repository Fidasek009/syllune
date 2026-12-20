import type { PDFPageProxy } from "pdfjs-dist"

import { concatDocuments, type ReadingDocument, type TextRun } from "./document.ts"
import { sliceDocument } from "./selection.ts"

type MarginLine = {
	from: number
	to: number
	text: string
	y: number
	edge: "top" | "bottom"
	folio: { value: number; style: "arabic" | "roman" } | undefined
	sequenceOnly?: boolean
}

export type PdfReadingPage = {
	number?: number
	document: ReadingDocument
	margins: Array<MarginLine>
}

// pdf.js types each transform entry as any, so finiteNumber checks entries before use.
function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function folio(text: string): MarginLine["folio"] {
	if (/^\d+$/u.test(text)) return { value: Number(text), style: "arabic" }
	if (!/^(?=[ivxlcdm]+$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/u.test(text)) return undefined
	const values: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }
	const digits = Array.from({ length: text.length }, (_, index) => values[text[index] ?? ""] ?? 0)
	return {
		value: digits.reduce((sum, digit, index) => sum + (digit < (digits[index + 1] ?? 0) ? -digit : digit), 0),
		style: "roman",
	}
}

// Group by line so footnote markers aren't mistaken for folios.
export function pdfMarginLines(
	content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
	runs: ReadonlyArray<TextRun | undefined>,
	viewport: Pick<ReturnType<PDFPageProxy["getViewport"]>, "rotation" | "scale" | "height" | "convertToViewportPoint">,
): Array<MarginLine> {
	// Rotation makes these margin checks unreliable.
	if (viewport.rotation !== 0) return []
	const lines: Array<{
		from: number
		to: number
		text: string
		y: number
		height: number
		number: { folio: NonNullable<MarginLine["folio"]>; left: number; right: number } | undefined
		separated: boolean
	}> = []
	let line: (typeof lines)[number] | undefined
	let index = 0
	for (const item of content.items) {
		if (!("str" in item)) continue
		const run = runs[index++]
		if (run && (item.str.trim() || line)) {
			const transform: ReadonlyArray<unknown> = item.transform
			const skewX = finiteNumber(transform[1])
			const skewY = finiteNumber(transform[2])
			const translateX = finiteNumber(transform[4])
			const translateY = finiteNumber(transform[5])
			if (skewX === undefined || skewY === undefined || translateX === undefined || translateY === undefined) {
				if (item.hasEOL) line = undefined
				continue
			}
			const point: ReadonlyArray<unknown> = viewport.convertToViewportPoint(translateX, translateY)
			const x = finiteNumber(point[0])
			const y = finiteNumber(point[1])
			if (x === undefined || y === undefined) {
				if (item.hasEOL) line = undefined
				continue
			}
			if (item.dir === "ttb" || Math.abs(skewX) > 0.01 || Math.abs(skewY) > 0.01) {
				return []
			}
			if (!line || Math.abs(line.y - y) > 2) {
				const number = folio(item.str.trim())
				line = {
					from: run.from,
					to: run.to,
					text: item.str,
					y,
					height: item.height * viewport.scale,
					number: number ? { folio: number, left: x, right: x + item.width * viewport.scale } : undefined,
					separated: true,
				}
				lines.push(line)
			} else {
				if (item.str.trim()) {
					const number = line.number
					const gap = number ? Math.max(x - number.right, number.left - (x + item.width * viewport.scale)) : 0
					line.separated &&= gap > line.height * 3
				}
				line.to = run.to
				line.text += item.str
				line.height = Math.max(line.height, item.height * viewport.scale)
			}
		}
		if (item.hasEOL) line = undefined
	}
	return lines.flatMap((entry) => {
		const y = entry.y / viewport.height
		if (y < 0 || y > 1 || (y > 0.18 && y < 0.82)) return []
		// A repeated body line below a heading is not a running header.
		if (y <= 0.18 && lines.some((other) => other.y < entry.y - 2)) return []
		// Body, caption and footnote lines usually sit next to another line.
		const adjacent = lines.some(
			(other) => other !== entry && Math.abs(other.y - entry.y) < Math.max(12, entry.height * 2),
		)
		if (adjacent && !(entry.separated && entry.number)) return []
		return [
			{
				from: entry.from,
				to: entry.to,
				text: entry.text.trim(),
				y,
				edge: y <= 0.18 ? "top" : "bottom",
				folio: entry.separated ? entry.number?.folio : undefined,
				sequenceOnly: adjacent,
			},
		]
	})
}

function lineKey(line: MarginLine) {
	return `${line.edge}:${line.text.replaceAll(/\s+/gu, " ").toLowerCase()}`
}

/** Filtering never changes the raw page documents used for explicit selections. */
export function pdfReadingDocument(
	pages: ReadonlyArray<PdfReadingPage>,
	startPage = 0,
	startOffset = 0,
	endPage = pages.length,
): ReadingDocument {
	const matches = new Map<string, Array<{ page: number; line: MarginLine }>>()
	for (const [page, { margins }] of pages.entries()) {
		for (const line of margins) {
			const key = lineKey(line)
			const group = matches.get(key) ?? []
			group.push({ page, line })
			matches.set(key, group)
		}
	}
	const parts: Array<ReadingDocument> = []
	for (let page = startPage; page < endPage; page++) {
		const currentPage = pages[page]
		if (!currentPage) continue
		const { document, margins } = currentPage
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
			// A changing folio can identify running headers whose titles also change.
			const number = line.folio
			const numberedPages = number
				? pages.filter((candidate, index) =>
						candidate.margins.some(
							(other) =>
								other.edge === line.edge &&
								Math.abs(other.y - line.y) <= 0.015 &&
								other.folio?.style === number.style &&
								other.folio.value - (candidate.number ?? index) === number.value - (currentPage.number ?? page),
						),
					).length
				: 0
			if (numberedPages < 3 && (line.sequenceOnly || (!pageNumber && repeatedPages.size < 3))) continue
			if (line.to <= cursor) continue
			if (line.from > cursor) parts.push(sliceDocument(document, cursor, line.from))
			cursor = line.to
		}
		parts.push(sliceDocument(document, cursor, document.text.length))
	}
	return concatDocuments(parts)
}
