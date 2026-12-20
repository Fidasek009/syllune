// Runs task over items with at most concurrency in flight. Results keep
// input order. The first task failure rejects, as Promise.all does.
export async function mapConcurrent<T, Result>(
	items: ReadonlyArray<T>,
	concurrency: number,
	task: (item: T) => Promise<Result>,
): Promise<Array<Result>> {
	const results = Array.from<Result>({ length: items.length })
	let next = 0
	await Promise.all(
		Array.from({ length: Math.min(concurrency, items.length) }, async () => {
			while (next < items.length) {
				const index = next++
				const item = items[index]
				if (item === undefined) break
				results[index] = await task(item)
			}
		}),
	)
	return results
}
