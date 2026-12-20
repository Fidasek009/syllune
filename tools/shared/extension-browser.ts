import { type BrowserContext, chromium, type Worker } from "playwright-core"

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

export function chromeExtensionLaunchArgs(extensionDir: string): Array<string> {
	return [
		`--disable-extensions-except=${extensionDir}`,
		`--load-extension=${extensionDir}`,
		// CI runners and this VM cannot run Chromium sandbox.
		"--no-sandbox",
		"--password-store=basic",
	]
}

export async function launchExtensionContext(
	extensionDir: string,
	extraArgs: ReadonlyArray<string> = [],
	viewport?: { width: number; height: number },
): Promise<BrowserContext> {
	const bundled = chromium.executablePath()
	const executablePath = (await Bun.file(bundled).exists()) ? bundled : await chromeExecutable()
	const options: { executablePath?: string; viewport?: { width: number; height: number }; args: Array<string> } = {
		args: [...extraArgs, ...chromeExtensionLaunchArgs(extensionDir)],
	}
	if (executablePath !== undefined) options.executablePath = executablePath
	if (viewport !== undefined) options.viewport = viewport
	return chromium.launchPersistentContext("", options)
}

export async function extensionServiceWorker(context: BrowserContext): Promise<Worker> {
	let [serviceWorker] = context.serviceWorkers()
	serviceWorker ??= await context.waitForEvent("serviceworker")
	return serviceWorker
}

export async function extensionServiceWorkerId(context: BrowserContext): Promise<string> {
	return new URL((await extensionServiceWorker(context)).url()).host
}
