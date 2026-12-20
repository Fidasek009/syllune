import {
	captureContinuation,
	captureDocument,
	overlappingRuns,
	type ReadingDocument,
	selectionPoint,
} from "./document.ts"
import { projectRun } from "./runs.ts"

const nodeIndexes = new WeakMap<ReadingDocument, WeakMap<Text, { first: number; last: number }>>()
const words = new Intl.Segmenter(undefined, { granularity: "word" })

export function selectionContinues(text: string): boolean {
	let count = 0
	let end = 0
	for (const part of words.segment(text)) {
		if (!part.isWordLike) continue
		if (!count || !/^(?:\.|[-\u2010\u2011]+)$/u.test(text.slice(end, part.index))) count++
		if (count > 1) return false
		end = part.index + part.segment.length
	}
	return true
}

export function captureWebSelection() {
	const selected = captureDocument("selection")
	const continuous = selectionContinues(selected.text)
	const point = selectionPoint()
	const part = continuous && point ? captureContinuation(point, selected) : undefined
	window.getSelection()?.removeAllRanges()
	return {
		selected: part?.document ?? selected,
		point: continuous ? undefined : point,
		next: part?.next,
	}
}

function selectionRuns(source: ReadingDocument, range: Range) {
	if (typeof Text === "undefined" || !(range.startContainer instanceof Text) || !(range.endContainer instanceof Text))
		return source.runs
	let index = nodeIndexes.get(source)
	if (!index) {
		index = new WeakMap()
		for (let i = 0; i < source.runs.length; i++) {
			const run = source.runs[i]
			if (!run) continue
			const node = run.node
			const entry = index.get(node)
			if (entry) entry.last = i
			else index.set(node, { first: i, last: i })
		}
		nodeIndexes.set(source, index)
	}
	const first = index.get(range.startContainer)
	const last = index.get(range.endContainer)
	return first && last && first.first <= last.last ? source.runs.slice(first.first, last.last + 1) : source.runs
}

export function sliceDocument(source: ReadingDocument, start: number, end: number): ReadingDocument {
	return {
		text: source.text.slice(start, end),
		runs: overlappingRuns(source, start, end).map((run) =>
			projectRun(
				run,
				Math.max(run.from, start) - start,
				Math.min(run.to, end) - start,
				run.offset + Math.max(0, start - run.from),
			),
		),
	}
}

/** Where the remainder starts inside the page that contains the selection's end. */
export function continuationStart(sourceLength: number, endPageLength: number, selectionEnd: number): number {
	// Pages concatenate without separators. A range released at a page boundary can
	// end before that page's first character, so clamp to the page start.
	return Math.max(0, selectionEnd - (sourceLength - endPageLength))
}

/** PDF text spans omit layout spaces; select from the mapped text, not DOM textContent. */
export function selectionBounds(source: ReadingDocument, range: Range | null): { start: number; end: number } {
	if (!range || range.collapsed) throw new Error("Select some PDF text first.")
	let start: number | undefined
	let end: number | undefined
	for (const run of selectionRuns(source, range)) {
		if (!run.node.isConnected || !range.intersectsNode(run.node)) continue
		const from = Math.max(run.offset, range.startContainer === run.node ? range.startOffset : run.offset)
		const to = Math.min(
			run.offset + run.to - run.from,
			range.endContainer === run.node ? range.endOffset : run.offset + run.to - run.from,
		)
		if (to <= from) continue
		start ??= run.from + from - run.offset
		end = run.from + to - run.offset
	}
	if (start === undefined || end === undefined) throw new Error("Select some PDF text first.")
	return { start, end }
}
