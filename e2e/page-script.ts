// pageScript serializes the function text. Keep each function self-contained.
export function pageScript<Args extends Array<unknown>>(operation: (...args: Args) => unknown, ...args: Args): string {
	return `(${operation.toString()})(...${JSON.stringify(args)})`
}
