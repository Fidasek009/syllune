// pageScript serializes the function text. Keep each function self-contained.
export function pageScript<Args extends Array<unknown>>(operation: (...args: Args) => unknown, ...args: Args): string {
	return `(${operation.toString()})(...${JSON.stringify(args)})`
}

function highlightedText() {
	return [...(CSS.highlights?.get("read-aloud-current-word") ?? [])]
		.map((range) => (range instanceof Range ? (range.cloneContents().textContent ?? "") : ""))
		.join("")
}

export const readHighlightedText = pageScript(highlightedText)
