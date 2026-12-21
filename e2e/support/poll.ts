export async function waitFor<T>(read: () => Promise<T>, accept: (value: T) => boolean, seconds = 60): Promise<T> {
	const deadline = performance.now() + seconds * 1000
	let value: T
	do {
		value = await read()
		if (accept(value)) return value
		await Bun.sleep(100)
	} while (performance.now() < deadline)
	throw new Error(`Condition timed out: ${(JSON.stringify(value) ?? "undefined").slice(0, 600)}`)
}
