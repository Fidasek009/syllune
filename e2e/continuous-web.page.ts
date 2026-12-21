import { captureContinuation, concatDocuments, type ReadingPoint, sourceRange } from "@/reading/document.ts"
import { readingPartCharacters } from "@/reading/limits.ts"
import { captureWebSelection } from "@/reading/selection.ts"

function assert(value: unknown, message: string): asserts value {
	if (!value) throw new Error(message)
}

function select(element: Element, start: number, end: number) {
	const node = element.firstChild
	assert(node instanceof Text, "The fixture must start with text")
	const range = document.createRange()
	range.setStart(node, start)
	range.setEnd(node, end)
	const selection = window.getSelection()
	assert(selection, "Selection API unavailable")
	selection.removeAllRanges()
	selection.addRange(range)
}

function checkContinuousWeb() {
	document.body.innerHTML = "<nav>Hello ignored navigation</nav><main><p>Body text follows.</p></main>"
	const navigation = document.querySelector("nav")
	assert(navigation, "The fixture must have navigation text")
	select(navigation, 0, 5)
	const chrome = captureWebSelection()
	assert(chrome.selected.text === "Hello\nBody text follows.", "The selected navigation word was lost")
	assert(sourceRange(chrome.selected, 0, 5)?.toString() === "Hello", "Selected word highlighting was lost")
	assert(!chrome.point && !chrome.next, "Completed continuous scope retained a continuation")

	document.body.innerHTML = "<main><p></p><p>Final paragraph.</p></main>"
	const paragraph = document.querySelector("p")
	assert(paragraph, "The fixture must have a paragraph")
	const text = "Before. " + "Reading continues. ".repeat(30_000)
	paragraph.textContent = text
	select(paragraph, 8, 15)
	const began = performance.now()
	const captured = captureWebSelection()
	const initialCaptureMs = performance.now() - began
	assert(captured.selected.text.startsWith("Reading continues."), "Continuous capture did not start at the word")
	assert(captured.selected.text.length <= readingPartCharacters + 1, "Initial extraction was not bounded")
	assert(captured.selected.more && captured.next, "The oversized page lost its remaining text")
	let result = captured.selected.text
	let mapped = captured.selected
	let point: ReadingPoint | undefined = captured.next
	let parts = 1
	while (point) {
		const part = captureContinuation(point)
		assert(part, "A continuation lost readable text")
		assert(part.document.text.length <= readingPartCharacters + 1, "Continuation extraction was not bounded")
		result += part.document.text
		mapped = concatDocuments([mapped, part.document])
		point = part.next
		parts++
	}
	assert(result === text.slice(8) + "\nFinal paragraph.", "Incremental capture skipped or duplicated text")
	const final = result.indexOf("Final paragraph.")
	assert(sourceRange(mapped, final, final + 5)?.toString() === "Final", "An appended portion lost its live DOM mapping")
	assert(!window.getSelection()?.toString(), "The consumed selection remained active")

	select(paragraph, 8, 25)
	const bounded = captureWebSelection()
	assert(bounded.selected.text === "Reading continues", "A longer selection expanded past its bounds")
	assert(bounded.point && !bounded.next, "A bounded selection lost explicit continuation")

	select(paragraph, 8, 9)
	assert(captureWebSelection().selected.text.startsWith("Reading continues."), "A partial word did not continue")

	document.body.innerHTML = "<main><p>Start" + "<br>".repeat(4005) + "End.</p></main>"
	const breaksParagraph = document.querySelector("p")
	assert(breaksParagraph, "The fixture must have a paragraph")
	select(breaksParagraph, 0, 5)
	const breaks = captureWebSelection()
	assert(breaks.selected.text.length <= readingPartCharacters, "Layout breaks exceeded the portion budget")
	const afterBreaks = breaks.next ? captureContinuation(breaks.next) : undefined
	assert(afterBreaks?.document.text.endsWith("End."), "Continuation lost text after layout breaks")
	return {
		initialCaptureMs,
		characters: result.length,
		parts,
		selectedChromePreserved: chrome.selected.text === "Hello\nBody text follows.",
		exactSelection: bounded.selected.text === "Reading continues",
	}
}

try {
	document.documentElement.dataset.result = JSON.stringify(checkContinuousWeb())
} catch (error) {
	document.documentElement.dataset.error = error instanceof Error ? error.message : String(error)
}
