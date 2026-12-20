import { readingPartEnd } from "./chunks.ts"
import { maximumReadingCharacters, readingPartCharacters } from "./limits.ts"
import { normalizeDocument } from "./normalize.ts"
import { projectRun } from "./runs.ts"

export type TextRun = {
	from: number
	to: number
	readonly node: Text
	offset: number
}
export type ReadingDocument = {
	text: string
	runs: Array<TextRun>
	more?: boolean
}
export type ReadingPart = {
	document: ReadingDocument
	next: ReadingPoint | undefined
}
/** A live DOM position in the reading source. */
export type ReadingPoint = {
	container: Node
	offset: number
}

/** Join page documents in reading order while retaining each page's live DOM binding. */
export function concatDocuments(parts: ReadonlyArray<ReadingDocument>): ReadingDocument {
	let text = ""
	const runs: Array<TextRun> = []
	for (const part of parts) {
		const base = text.length
		for (const run of part.runs) {
			runs.push(projectRun(run, run.from + base, run.to + base, run.offset))
		}
		text += part.text
	}
	return { text, runs }
}

/** Runs are ordered by source offset, including when normalization splits a run. */
export function overlappingRuns(source: ReadingDocument, start: number, end: number): Array<TextRun> {
	let low = 0
	let high = source.runs.length
	while (low < high) {
		const middle = (low + high) >>> 1
		const middleRun = source.runs[middle]
		if (!middleRun || middleRun.to <= start) low = middle + 1
		else high = middle
	}
	const result: Array<TextRun> = []
	while (low < source.runs.length) {
		const run = source.runs[low]
		if (!run || run.from >= end) break
		result.push(run)
		low++
	}
	return result
}

export const emptyDocumentMessage = "No readable text was found on this page."
const pageTooLong = "This page is too long to read in one session. Select a smaller section."

/** Collect text and live DOM offsets from a subtree, optionally within a range. */
function capture(
	root: Node,
	range: Range | null,
	excludeChrome: boolean,
	seed?: ReadingDocument,
): ReadingPart | undefined {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
	const runs: Array<TextRun> = seed ? [...seed.runs] : []
	let text = seed?.text ?? "",
		lastBlock: Element | null =
			(seed?.runs.at(-1)?.node.parentElement ?? range?.startContainer.parentElement)?.closest(blockSelector) ?? null
	let next: ReadingPoint | undefined
	for (let candidate = walker.nextNode(); candidate; candidate = walker.nextNode()) {
		if (candidate instanceof HTMLBRElement) {
			if ((text || seed) && (!range || range.intersectsNode(candidate))) text += "\n"
			if (seed && text.length >= readingPartCharacters) {
				const cursor = document.createRange()
				cursor.setStartAfter(candidate)
				next = { container: cursor.startContainer, offset: cursor.startOffset }
				break
			}
			continue
		}
		if (!(candidate instanceof Text)) continue
		const node = candidate
		const parent = node.parentElement
		if (!parent || parent.closest("script,style,noscript,template,[hidden],[aria-hidden=true],[data-read-aloud]"))
			continue
		if (
			excludeChrome &&
			parent.closest("nav,header,footer,aside,form,button,[role=navigation],[role=banner],[role=contentinfo]")
		)
			continue
		if (!parent.getClientRects().length || getComputedStyle(parent).visibility === "hidden") continue
		if (range && !range.intersectsNode(node)) continue
		const from = range?.startContainer === node ? range.startOffset : 0
		const end = range?.endContainer === node ? range.endOffset : node.length
		let to = end
		if (seed && text.length + to - from > readingPartCharacters) {
			to = readingPartEnd(node.data, from, Math.max(0, readingPartCharacters - text.length))
		}
		const value = node.data.slice(from, to)
		if (!value || (!value.trim() && !text && !seed)) continue
		const block = parent.closest(blockSelector)
		if ((text || (seed && lastBlock)) && block !== lastBlock) text += "\n"
		lastBlock = block
		runs.push({ from: text.length, to: text.length + value.length, node, offset: from })
		text += value
		if (seed && (to < end || text.length >= readingPartCharacters - 1)) {
			next = { container: node, offset: to }
			break
		}
		if (text.length > maximumReadingCharacters) throw new Error(pageTooLong)
	}
	if (!text.trim() && !next) return undefined
	return { document: { ...normalizeDocument({ text, runs }), more: !!next }, next }
}
const blockSelector = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,div,section"

function articleRoot(): Element {
	return document.querySelector("article, main, [role=main]") ?? document.body
}

export function captureDocument(mode: "selection" | "article"): ReadingDocument {
	const selection = window.getSelection()
	const range = mode === "selection" && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
	if (mode === "selection" && (!range || range.collapsed)) throw new Error("Select some text to read first.")
	let root: Node = range?.commonAncestorContainer ?? articleRoot()
	if (root.nodeType === Node.TEXT_NODE && root.parentNode) root = root.parentNode
	const captured = capture(root, range, mode === "article")
	if (!captured) throw new Error(emptyDocumentMessage)
	return captured.document
}

/** The end of the current selection, before the page removes it. */
export function selectionPoint(): ReadingPoint | undefined {
	const selection = window.getSelection()
	if (!selection?.rangeCount) return undefined
	const range = selection.getRangeAt(0)
	return { container: range.endContainer, offset: range.endOffset }
}

/** The article text after a previous selection; undefined when nothing readable remains. */
export function captureContinuation(
	point: ReadingPoint,
	seed: ReadingDocument = { text: "", runs: [] },
): ReadingPart | undefined {
	if (!point.container.isConnected) return undefined
	if (seed.text.length >= readingPartCharacters) return { document: { ...seed, more: true }, next: point }
	let root = articleRoot()
	if (!root.contains(point.container)) root = document.body
	const range = document.createRange()
	try {
		range.setStart(point.container, point.offset)
		range.setEnd(root, root.childNodes.length)
	} catch {
		return undefined
	}
	// Continuation reads like article mode, so page chrome stays excluded.
	return capture(root, range, true, seed)
}

export function sourceRange(source: ReadingDocument, start: number, end: number): Range | null {
	if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > source.text.length)
		return null
	const first = overlappingRuns(source, start, start + 1)[0]
	const last = overlappingRuns(source, end - 1, end)[0]
	if (!first?.node.isConnected || !last?.node.isConnected) return null
	for (const run of [first, last]) {
		if (run.node.data.slice(run.offset, run.offset + run.to - run.from) !== source.text.slice(run.from, run.to))
			return null
	}
	const range = document.createRange()
	try {
		range.setStart(first.node, first.offset + start - first.from)
		range.setEnd(last.node, last.offset + end - last.from)
	} catch {
		return null
	}
	return range
}
