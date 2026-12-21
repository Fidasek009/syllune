import { cp, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { waitFor } from "./poll.ts"

const projectRoot = resolve(import.meta.dir, "../..")

export function geckodriverPath(): string {
	return Bun.env.GECKODRIVER ?? "/snap/bin/geckodriver"
}

export function firefoxBinaryPath(): string {
	return Bun.env.FIREFOX_BINARY ?? "/snap/firefox/current/usr/lib/firefox/firefox"
}

export async function copyProbeExtension(browser: "chrome" | "firefox", destination: string) {
	await rm(destination, { recursive: true, force: true })
	await mkdir(destination, { recursive: true })
	// With an existing empty destination, fs.cp copies the source contents into it, matching `cp -R src/. dest`.
	await cp(`${projectRoot}/.output/${browser}-mv3`, destination, { recursive: true })
	const bundled = await Bun.build({
		entrypoints: [projectRoot + "/e2e/support/voice-fixtures.ts"],
		outdir: destination,
		naming: "voice-fixtures.js",
		target: "browser",
		format: "esm",
	})
	if (!bundled.success) throw new AggregateError(bundled.logs, "Voice fixture helpers failed to bundle")
}

// WebDriver replies are untyped JSON. Callers pass T when they read fields, and the default stays any.
// eslint-disable-next-line typescript/no-explicit-any -- WebDriver replies are untyped JSON; suites pass T for the fields they read.
type WebDriverCommand = <T = any>(path: string, body?: unknown, method?: string) => Promise<T>
// eslint-disable-next-line typescript/no-explicit-any -- Same untyped WebDriver reply boundary as WebDriverCommand.
type WebDriverScript = <T = any>(text: string, args?: Array<unknown>) => Promise<T>

export type FirefoxDriver = {
	command: WebDriverCommand
	run: WebDriverCommand
	// Wraps the expression as `return (expression);`, matching the product and continuous suites.
	script: WebDriverScript
	// Sends the script text unchanged; the native-entry suite passes its own `return` statements.
	execute: WebDriverScript
	navigate: (url: string) => Promise<unknown>
	waitForWindow: (accepts: (url: string) => boolean, seconds?: number) => Promise<string>
	sessionId: string
	endpoint: string
	browserVersion: string
	log: () => string
	profileRoot: string
	close: () => Promise<void>
}

export type FirefoxDriverOptions = {
	extensionDir: string
	extensionId: string
	extensionUuid: string
	extraPrefs?: Record<string, unknown>
	commandTimeoutMs?: number
	errorLimit?: number
	// The native-entry suite treats a `value.error` field as a WebDriver failure even on HTTP 200.
	valueErrorIsFailure?: boolean
	timeouts?: { script: number; pageLoad: number }
	startupTimeoutSeconds?: number
}

export async function startFirefoxDriver(options: FirefoxDriverOptions): Promise<FirefoxDriver> {
	// Profile roots under hidden .cache paths break snap geckodriver, so profiles live in tmpdir.
	const profileRoot = await mkdtemp(join(tmpdir(), "syllune-geckodriver-"))
	const proc = Bun.spawn([geckodriverPath(), "--port", "0", "--profile-root", profileRoot, "--allow-system-access"], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	})
	let log = ""
	const consume = async (stream: ReadableStream<Uint8Array>) => {
		const decoder = new TextDecoder()
		for await (const chunk of stream) log += decoder.decode(chunk, { stream: true })
	}
	const readers = [consume(proc.stdout), consume(proc.stderr)]
	let endpoint = ""
	let sessionId = ""
	// eslint-disable-next-line no-useless-assignment -- Empty until the session is created; the failure path never returns it.
	let browserVersion = ""
	const commandTimeoutMs = options.commandTimeoutMs ?? 180_000

	// eslint-disable-next-line typescript/no-explicit-any -- WebDriver replies are untyped JSON; suites pass T for the fields they read.
	async function command<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
		const response = await fetch(`${endpoint}${path}`, {
			method: method ?? (body === undefined ? "GET" : "POST"),
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? undefined : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(commandTimeoutMs),
		})
		const payload: unknown = await response.json()
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- WebDriver JSON boundary; callers pass T for the fields they read.
		const result = payload as { value: T }
		const value: unknown = result.value
		const valueError = value !== null && typeof value === "object" && "error" in value ? value.error : undefined
		if (!response.ok || (options.valueErrorIsFailure && valueError !== undefined)) {
			const preview = JSON.stringify(result.value)
			throw new Error(
				`WebDriver ${response.status}: ${options.errorLimit === undefined ? preview : preview.slice(0, options.errorLimit)}`,
			)
		}
		return result.value
	}
	const run: WebDriverCommand = (path, body, method) => command(`/session/${sessionId}${path}`, body, method)
	const execute: WebDriverScript = (scriptText, args = []) => run("/execute/sync", { script: scriptText, args })
	const script: WebDriverScript = (expression, args = []) => execute(`return (${expression});`, args)
	const navigate = (url: string) => run(`/url`, { url })
	async function waitForWindow(accepts: (url: string) => boolean, seconds = 15): Promise<string> {
		return await waitFor(
			async () => {
				for (const handle of await run<Array<string>>("/window/handles")) {
					await run("/window", { handle })
					if (accepts(await run<string>("/url"))) return handle
				}
				return ""
			},
			Boolean,
			seconds,
		)
	}
	const close = async () => {
		// The session may already be gone. Cleanup must still run, so a failed delete stays silent here.
		if (sessionId) await command(`/session/${sessionId}`, undefined, "DELETE").catch(() => {})
		proc.kill()
		await proc.exited
		await Promise.all(readers)
		await rm(profileRoot, { recursive: true, force: true })
	}

	try {
		endpoint = await waitFor(
			async () => {
				if (proc.exitCode !== null) throw new Error(log)
				const match = log.match(/Listening on (127\.0\.0\.1:\d+)/u)
				return match ? `http://${match[1]}` : ""
			},
			Boolean,
			options.startupTimeoutSeconds ?? 30,
		)
		const created = await command<{ sessionId: string; capabilities: { browserVersion: string } }>("/session", {
			capabilities: {
				alwaysMatch: {
					browserName: "firefox",
					"moz:firefoxOptions": {
						binary: firefoxBinaryPath(),
						args: ["-headless"],
						prefs: {
							...options.extraPrefs,
							"extensions.webextensions.uuids": JSON.stringify({
								[options.extensionId]: options.extensionUuid,
							}),
						},
					},
				},
			},
		})
		sessionId = created.sessionId
		browserVersion = created.capabilities.browserVersion
		if (options.timeouts) await run("/timeouts", options.timeouts)
		await run("/moz/addon/install", { path: options.extensionDir, temporary: true })
	} catch (error) {
		await close().catch(() => {})
		throw error
	}

	return {
		command,
		run,
		script,
		execute,
		navigate,
		waitForWindow,
		sessionId,
		endpoint,
		browserVersion,
		log: () => log,
		profileRoot,
		close,
	}
}
