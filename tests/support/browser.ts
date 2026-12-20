import { cp, mkdir, rm } from "node:fs/promises"

export const projectRoot = Bun.fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/u, "")

export function assert(condition: unknown, message: string): asserts condition {
	if (
		condition === undefined ||
		condition === null ||
		condition === false ||
		condition === 0 ||
		condition === "" ||
		(typeof condition === "number" && Number.isNaN(condition))
	)
		throw new Error(message)
}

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

export async function chromeExecutable(): Promise<string | undefined> {
	if (Bun.env.BUN_CHROME_PATH) return Bun.env.BUN_CHROME_PATH
	const candidates = await Array.fromAsync(
		new Bun.Glob("chromium-*/chrome-linux*/chrome").scan({
			cwd: `${Bun.env.HOME}/.cache/ms-playwright`,
			absolute: true,
		}),
	)
	return candidates.toSorted().at(-1)
}

export async function copyProbeExtension(browser: "chrome" | "firefox", destination: string) {
	await rm(destination, { recursive: true, force: true })
	await mkdir(destination, { recursive: true })
	// With an existing empty destination, fs.cp copies the source contents into it, matching `cp -R src/. dest`.
	await cp(`${projectRoot}/.output/${browser}-mv3`, destination, { recursive: true })
	const bundled = await Bun.build({
		entrypoints: [projectRoot + "/tests/support/voice-fixtures.ts"],
		outdir: destination,
		naming: "voice-fixtures.js",
		target: "browser",
		format: "esm",
	})
	if (!bundled.success) throw new AggregateError(bundled.logs, "Voice fixture helpers failed to bundle")
}
