import type { TextRun } from "./document.ts"

// PDF layers bind text nodes late, so read run.node on each access instead of storing the node.
export function projectRun(run: TextRun, from: number, to: number, offset: number): TextRun {
	return {
		from,
		to,
		offset,
		get node() {
			return run.node
		},
	}
}
