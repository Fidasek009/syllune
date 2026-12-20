// Native-entry e2e drives real browser and OS context menus against a live display.
// Run explicitly with `bun test e2e`; `bun test tests` does not discover this directory.
import { assert, chromeExecutable, projectRoot, waitFor } from "@@/tests/support/browser.ts"
import { extensionServiceWorker } from "@@/tests/support/extension-browser.ts"
import { nativeEntryFixture, nativeEntryState } from "@@/tests/support/native-entry-fixture.ts"
import { pageScript } from "@@/tests/support/page-script.ts"
import { $ } from "bun"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { type Browser, type BrowserContext, type CDPSession, chromium, type Page } from "playwright"

function elementCenter(selector: string) {
	const element = document.querySelector(selector)
	if (!element) throw Error(`Missing element: ${selector}`)
	const rect = element.getBoundingClientRect()
	return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}

function selectionPoint() {
	const rect = window.getSelection()?.getRangeAt(0).getClientRects()[0]
	if (!rect) throw Error("Selection rectangle is missing")
	return { x: rect.x + 3, y: rect.y + rect.height / 2 }
}

function selectFixtureText() {
	const selection = window.getSelection()
	const source = document.querySelector("#selection")
	if (!selection || !source) throw Error("Selection fixture is missing")
	selection.selectAllChildren(source)
	return selection.toString()
}

function setStoredVoice(id: string) {
	const api = (
		globalThis as unknown as {
			chrome: { storage: { local: { set: (value: { voice: string }) => Promise<void> } } }
		}
	).chrome
	return api.storage.local.set({ voice: id })
}

function readerDocument() {
	const api = (
		globalThis as unknown as {
			chrome: { runtime: { sendMessage: (message: unknown) => Promise<{ text: string }> } }
		}
	).chrome
	return api.runtime.sendMessage({ type: "reader", session: location.hash.slice(1), command: "document" })
}

function selectionPointFirefox() {
	const rect = window.getSelection()?.getRangeAt(0).getClientRects()[0]
	if (!rect) throw Error("Selection rectangle is missing")
	return { x: Math.round(rect.x + 3), y: Math.round(rect.y + rect.height / 2) }
}

describe("native entry in Chrome", () => {
	let fixture!: Awaited<ReturnType<typeof nativeEntryFixture>>
	let profile = ""
	let chromeProc: ReturnType<typeof Bun.spawn> | undefined
	let chromePid = 0
	let chromeLog: Promise<string> = Promise.resolve("")
	let browser!: Browser
	let context!: BrowserContext
	let page!: Page
	let cdp!: CDPSession
	let xdo = ""
	const scriptErrors: Array<unknown> = []
	let click!: (selector: string) => Promise<void>
	let visibleWindows!: () => Promise<Array<string>>

	beforeAll(async () => {
		const executable = await chromeExecutable()
		if (!executable)
			throw new Error(
				"Chrome executable is unavailable; native-entry Chrome e2e requires Chromium (BUN_CHROME_PATH or a Playwright build), a display, xdotool and audio",
			)
		if (!Bun.env.DISPLAY)
			throw new Error("DISPLAY is unset; native-entry Chrome e2e requires a display for the real OS context menu")
		xdo = Bun.env.XDOTOOL ?? "xdotool"
		if (!Bun.which(xdo))
			throw new Error(
				`xdotool is unavailable (${xdo}); native-entry Chrome e2e requires xdotool for the real OS context menu`,
			)

		fixture = await nativeEntryFixture("chrome")
		profile = projectRoot + "/.cache/native-entry-chrome-profile-" + crypto.randomUUID()
		await $`mkdir -p ${profile}`.quiet()
		const proc = Bun.spawn(
			[
				executable,
				"--user-data-dir=" + profile,
				"--remote-debugging-port=0",
				"--no-first-run",
				"--no-default-browser-check",
				"--no-sandbox",
				"--password-store=basic",
				"--disable-extensions-except=" + fixture.extension,
				"--load-extension=" + fixture.extension,
				"--window-size=1100,800",
				"about:blank",
			],
			{ stdout: "ignore", stderr: "pipe" },
		)
		chromeProc = proc
		chromePid = proc.pid
		chromeLog = new Response(proc.stderr).text()
		const connection = await waitFor(
			async () => {
				if (proc.exitCode !== null) throw Error(await chromeLog)
				const f = Bun.file(profile + "/DevToolsActivePort")
				return (await f.exists()) ? await f.text() : ""
			},
			Boolean,
			20,
		)
		const [port] = connection.trim().split("\n")
		assert(port, "Chrome remote debugging port is missing")
		browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 30_000 })
		const firstContext = browser.contexts()[0]
		assert(firstContext, "No browser context is visible over CDP")
		context = firstContext
		page = context.pages()[0] ?? (await context.newPage())
		page.setDefaultTimeout(30_000)
		page.on("pageerror", (error) => scriptErrors.push(error.stack ?? String(error)))
		cdp = await context.newCDPSession(page)
		click = async (selector: string) => {
			await page.evaluate(
				(target: string) => document.querySelector(target)?.scrollIntoView({ block: "center" }),
				selector,
			)
			const r = await page.evaluate(elementCenter, selector)
			await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...r, button: "left", clickCount: 1 })
			await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...r, button: "left", clickCount: 1 })
		}
		visibleWindows = async () => (await $`${xdo} search --onlyvisible --pid ${proc.pid}`.text()).trim().split("\n")
	}, 300_000)

	it("downloads the voice through the production control in Chrome", async () => {
		const { voice } = fixture
		const serviceWorker = await extensionServiceWorker(context)
		await page.goto("chrome-extension://" + new URL(serviceWorker.url()).host + "/voices.html")
		await waitFor(
			() =>
				page.evaluate((selector: string) => !!document.querySelector(selector), `[data-voice="${voice.id}"] .primary`),
			Boolean,
			20,
		)
		await click(`[data-voice="${voice.id}"] .primary`)
		await waitFor(
			() =>
				page.evaluate((selector: string) => !!document.querySelector(selector), `[data-voice="${voice.id}"] .danger`),
			Boolean,
			180,
		)
		await page.evaluate(setStoredVoice, voice.id)
		expect(
			await page.evaluate(
				(selector: string) => !!document.querySelector(selector),
				`[data-voice="${voice.id}"] .danger`,
			),
		).toBe(true)
		console.log("Downloaded through production control:", voice.id)
	}, 300_000)

	it("activates Read selection through the real OS context menu in Chrome", async () => {
		await page.goto(fixture.server.url.href)
		await page.bringToFront()
		const windowIds = (
			await $`${xdo} search --onlyvisible --all --pid ${chromePid} --name "^Native entry fixture"`.text()
		)
			.trim()
			.split("\n")
		const windowId = windowIds[0]
		assert(windowIds.length === 1 && windowId && /^\d+$/u.test(windowId), "Cannot identify the fixture's native window")
		expect(windowIds).toHaveLength(1)
		await $`${xdo} windowfocus --sync ${windowId}`.quiet()
		const beforeMenu = new Set(await visibleWindows())
		await page.evaluate(selectFixtureText)
		const r = await page.evaluate(selectionPoint)
		await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...r, button: "right", clickCount: 1 })
		await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...r, button: "right", clickCount: 1 })
		await waitFor(async () => (await visibleWindows()).some((id) => !beforeMenu.has(id)), Boolean, 5)
		// OS keys hit Chromium's menu, not our handler.
		await $`${xdo} key --clearmodifiers End Up Return`.quiet()
		console.log("Activated native Chrome menu with OS keyboard")
		await waitFor(() => page.evaluate(() => !!document.querySelector("[data-read-aloud]")), Boolean, 20)
		expect(await page.evaluate(() => !!document.querySelector("[data-read-aloud]"))).toBe(true)
	}, 120_000)

	it("auto-plays the exact selection in Chrome and records evidence", async () => {
		const frame = await waitFor(
			async () => page.frames().find((candidate) => candidate.url().includes("/player.html")),
			Boolean,
			20,
		)
		assert(frame, "Player target is missing")
		expect(frame.url()).toContain("/player.html")
		const state = await waitFor(
			() => frame.evaluate(nativeEntryState),
			(x) => x.time > 0,
			180,
		)
		const source = await frame.evaluate(readerDocument)
		assert(source.text === fixture.text, "Native reader escaped the selected text")
		expect(source.text).toBe(fixture.text)
		assert(scriptErrors.length === 0, "Uncaught player exceptions: " + JSON.stringify(scriptErrors))
		expect(scriptErrors).toEqual([])
		const version = await cdp.send("Browser.getVersion")
		await fixture.record(version.product, state.time)
		console.log("PASS native Chrome automatic playback and exact selection", fixture.voice.id)
	}, 300_000)

	afterAll(async () => {
		await cdp?.detach().catch(() => {})
		await browser?.close().catch(() => {})
		chromeProc?.kill()
		if (chromeProc) await chromeProc.exited
		console.log((await chromeLog).slice(-1000))
		if (profile) await $`rm -rf ${profile}`.quiet()
		await fixture?.close()
	}, 120_000)
})

describe("native entry in Firefox", () => {
	let fixture!: Awaited<ReturnType<typeof nativeEntryFixture>>
	const uuid = crypto.randomUUID()
	let driver: ReturnType<typeof Bun.spawn> | undefined
	let log = "",
		endpoint = "",
		session = "",
		browserVersion = ""
	let readers: Promise<Array<void>> = Promise.resolve([])
	async function consume(s: ReadableStream<Uint8Array>) {
		for await (const c of s) log += new TextDecoder().decode(c)
	}
	// WebDriver replies have no types here. Callers read the fields they need.
	async function command(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<any> {
		const r = await fetch(endpoint + path, {
			method,
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? undefined : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(240_000),
		})
		const x: any = await r.json()
		if (!r.ok || x.value?.error) throw Error(JSON.stringify(x))
		return x.value
	}
	const run = (path: string, body?: unknown, method?: string) => command("/session/" + session + path, body, method)
	const script = (s: string, args: Array<unknown> = []) => run("/execute/sync", { script: s, args })
	const evaluate = <T>(expression: string) => script(`return (${expression})`) as Promise<T>
	async function element(selector: string) {
		return run("/element", { using: "css selector", value: selector })
	}

	beforeAll(async () => {
		const driverPath = Bun.env.GECKODRIVER ?? "/snap/bin/geckodriver"
		if (!(await Bun.file(driverPath).exists()))
			throw new Error(
				`geckodriver is unavailable at ${driverPath}; set GECKODRIVER to a geckodriver binary to run the native-entry Firefox e2e`,
			)
		const firefoxBinary = Bun.env.FIREFOX_BINARY ?? "/snap/firefox/current/usr/lib/firefox/firefox"
		if (!(await Bun.file(firefoxBinary).exists()))
			throw new Error(
				`Firefox binary is unavailable at ${firefoxBinary}; set FIREFOX_BINARY to a Firefox binary to run the native-entry Firefox e2e`,
			)

		fixture = await nativeEntryFixture("firefox")
		await $`mkdir -p ${projectRoot + "/.cache/native-entry-profiles"}`.quiet()
		const proc = Bun.spawn(
			[
				driverPath,
				"--allow-system-access",
				"--port",
				"0",
				"--profile-root",
				projectRoot + "/.cache/native-entry-profiles",
			],
			{ stdout: "pipe", stderr: "pipe" },
		)
		driver = proc
		readers = Promise.all([consume(proc.stdout), consume(proc.stderr)])
		endpoint = await waitFor(
			async () => {
				if (proc.exitCode !== null) throw Error(log)
				const m = log.match(/Listening on (127\.0\.0\.1:\d+)/)
				return m ? "http://" + m[1] : ""
			},
			Boolean,
			30,
		)
		const created = await command("/session", {
			capabilities: {
				alwaysMatch: {
					browserName: "firefox",
					"moz:firefoxOptions": {
						binary: firefoxBinary,
						args: ["-headless"],
						prefs: {
							"extensions.webextensions.uuids": JSON.stringify({
								[fixture.manifest.browser_specific_settings.gecko.id]: uuid,
							}),
						},
					},
				},
			},
		})
		session = created.sessionId
		browserVersion = created.capabilities.browserVersion
		await run("/timeouts", { script: 240_000, pageLoad: 30_000 })
		await run("/moz/addon/install", { path: fixture.extension, temporary: true })

		await waitFor(
			async () => {
				for (const h of await run("/window/handles")) {
					await run("/window", { handle: h })
					if ((await run("/url")).endsWith("/voices.html")) {
						return true
					}
				}
				return false
			},
			Boolean,
			20,
		)
	}, 300_000)

	it("downloads the voice through the production control in Firefox", async () => {
		const { voice } = fixture
		await waitFor(() => script(`return !!document.querySelector('[data-voice="${voice.id}"] .primary')`), Boolean, 20)
		const download = await element(`[data-voice="${voice.id}"] .primary`)
		await run("/element/" + download["element-6066-11e4-a52e-4f735466cecf"] + "/click", {})
		await waitFor(() => script(`return !!document.querySelector('[data-voice="${voice.id}"] .danger')`), Boolean, 180)
		await script(`return browser.storage.local.set({voice:"${voice.id}"})`)
		expect(await script(`return !!document.querySelector('[data-voice="${voice.id}"] .danger')`)).toBe(true)
		console.log("Downloaded through production control:", voice.id)
	}, 300_000)

	it("activates Read selection through the real Firefox context menu", async () => {
		await run("/window/new", { type: "tab" }).then((x) => run("/window", { handle: x.handle }))
		await run("/url", { url: fixture.server.url.href })
		await evaluate<string>(pageScript(selectFixtureText))
		const point = await evaluate<{ x: number; y: number }>(pageScript(selectionPointFirefox))
		await run("/actions", {
			actions: [
				{
					type: "pointer",
					id: "native-context",
					parameters: { pointerType: "mouse" },
					actions: [
						{ type: "pointerMove", duration: 0, origin: "viewport", x: point.x, y: point.y },
						{ type: "pointerDown", button: 2 },
						{ type: "pointerUp", button: 2 },
					],
				},
			],
		})
		await run("/moz/context", { context: "chrome" })
		assert(
			await script('return document.getElementById("contentAreaContextMenu").state === "open"'),
			"Native Firefox menu did not open",
		)
		expect(await script('return document.getElementById("contentAreaContextMenu").state')).toBe("open")
		const menu = await element('menuitem[label="Read selection"]')
		await run("/element/" + menu["element-6066-11e4-a52e-4f735466cecf"] + "/click", {})
		await run("/moz/context", { context: "content" })
	}, 300_000)

	it("auto-plays the exact selection in Firefox and records evidence", async () => {
		const frame = await waitFor(
			() => script('return document.querySelector("[data-read-aloud]")?.shadowRoot?.querySelector("iframe")'),
			Boolean,
			20,
		)
		await run("/frame", { id: frame })
		const state = await waitFor(
			() => evaluate<ReturnType<typeof nativeEntryState>>(pageScript(nativeEntryState)),
			(x) => x.time > 0,
			180,
		)
		const source = await script(
			'return browser.runtime.sendMessage({type:"reader",session:location.hash.slice(1),command:"document"})',
		)
		assert(source.text === fixture.text, "Native reader escaped the selected text")
		expect(source.text).toBe(fixture.text)
		expect(state.time).toBeGreaterThan(0)
		await fixture.record(browserVersion, state.time)
		console.log("PASS native Firefox automatic playback and exact selection", fixture.voice.id)
	}, 300_000)

	afterAll(async () => {
		if (session) await command("/session/" + session, undefined, "DELETE").catch(() => {})
		driver?.kill()
		if (driver) await driver.exited
		await readers
		await fixture?.close()
	}, 180_000)
})
