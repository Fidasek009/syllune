import { getVoice } from "@/speech/catalog.ts"
import { observePlayerAudio } from "@@/e2e/support/observe-player-audio.ts"
import { type Browser, type BrowserContext, chromium, type Page } from "@playwright/test"
import { $ } from "bun"
import { ok as assert } from "node:assert/strict"
import { cp, mkdir, rm } from "node:fs/promises"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"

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

// Serialized with pageScript; observes real Audio elements.
function nativeEntryState() {
	const probe = window as unknown as Window & { __probeAudio?: { elements: Array<HTMLAudioElement> } }
	const error = document.documentElement.dataset.probeError ?? document.documentElement.dataset.probeRejection
	if (error) throw new Error(error)
	const status = document.querySelector("#status")?.textContent
	if (status === "Press Play to start listening.") throw new Error("Native menu entry requires a second Play gesture")
	// The audio probe is injected after this frame loads, so pollers see time 0 until it appears.
	return {
		status,
		time: Math.max(
			0,
			...(probe.__probeAudio?.elements ?? []).filter((audio) => !audio.paused).map((audio) => audio.currentTime),
		),
	}
}

const projectRoot = resolve(import.meta.dir, "..")

async function copyProbeExtension(destination: string) {
	await rm(destination, { recursive: true, force: true })
	await mkdir(destination, { recursive: true })
	// With an existing empty destination, fs.cp copies the source contents into it, matching `cp -R src/. dest`.
	await cp(`${projectRoot}/.output/chrome-mv3`, destination, { recursive: true })
	const bundled = await Bun.build({
		entrypoints: [projectRoot + "/e2e/support/voice-fixtures.ts"],
		outdir: destination,
		naming: "voice-fixtures.js",
		target: "browser",
		format: "esm",
	})
	if (!bundled.success) throw new AggregateError(bundled.logs, "Voice fixture helpers failed to bundle")
}

const xdo = Bun.env.XDOTOOL ?? "xdotool"

function nativeEntryChromeData() {
	const voice = getVoice(Bun.env.NATIVE_ENTRY_VOICE ?? "en_US-ljspeech-medium")
	const text = voice.locale.startsWith("cs")
		? "Dobrý den. Čtení běží přímo ve vašem počítači a váš text zůstává v soukromí. Přirozený hlas přečte pouze vybraný text."
		: "Your text stays on your device. Natural speech makes reading effortless. A second sentence keeps the selected passage playing while we verify its scope."
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () =>
			new Response(
				`<!doctype html><title>Native entry fixture</title><main><p id="selection">${text}</p><p>THIS MUST NOT BE READ.</p></main>`,
				{ headers: { "Content-Type": "text/html;charset=utf-8" } },
			),
	})
	return { voice, text, server }
}

type NativeEntryChromeData = ReturnType<typeof nativeEntryChromeData>

let fixtureData!: NativeEntryChromeData
// Gates only the headed segment; the headless download case still runs.
let headedUnavailable = ""
const fixtureScriptErrors: Array<string> = []

// Manual spawn is retained because xdotool needs the spawned PID (search --pid /
// windowfocus) and the persistent-context fixture exposes neither a spawned PID nor a
// headless:false option. DevToolsActivePort polling + connectOverCDP binds that PID
// to the Playwright browser.
let headedBrowser: Browser | undefined
let headedContext: BrowserContext | undefined
let headedPage: Page | undefined
let headedProc: ReturnType<typeof Bun.spawn> | undefined
let headedPid = 0
let headedLog: Promise<string> = Promise.resolve("")
let headedProfile = ""
let headedExtension = ""
let headedManifest: { host_permissions?: Array<string> } = {}
let visibleWindows: (() => Promise<Array<string>>) | undefined
const headedScriptErrors: Array<string> = []

async function downloadVoice(page: Page, pageExtensionId: string, voiceId: string) {
	await page.goto(`chrome-extension://${pageExtensionId}/voices.html`)
	await page.waitForFunction(
		(selector: string) => !!document.querySelector(selector),
		`[data-voice="${voiceId}"] .primary`,
		{ timeout: 20_000 },
	)
	await page.locator(`[data-voice="${voiceId}"] .primary`).click()
	await page.waitForFunction(
		(selector: string) => !!document.querySelector(selector),
		`[data-voice="${voiceId}"] .danger`,
		{ timeout: 180_000 },
	)
	await page.evaluate(setStoredVoice, voiceId)
	expect(
		await page.evaluate((selector: string) => !!document.querySelector(selector), `[data-voice="${voiceId}"] .danger`),
	).toBe(true)
}

async function launchHeadedChrome(): Promise<string> {
	const executable = Bun.env.BUN_CHROME_PATH ?? chromium.executablePath()
	if (!(await Bun.file(executable).exists()))
		throw new Error(
			"Chrome executable is unavailable; native-entry Chrome e2e requires Chromium (BUN_CHROME_PATH or a Playwright build), a display, xdotool and audio",
		)
	headedExtension = `${projectRoot}/.cache/native-entry/chrome-${crypto.randomUUID()}`
	await copyProbeExtension(headedExtension)
	await observePlayerAudio(headedExtension)
	headedManifest = await Bun.file(`${headedExtension}/manifest.json`).json()
	assert(!headedManifest.host_permissions?.length, "Native entry must use activeTab without a fixture origin grant")
	headedProfile = projectRoot + "/.cache/native-entry-chrome-profile-" + crypto.randomUUID()
	await $`mkdir -p ${headedProfile}`.quiet()
	const proc = Bun.spawn(
		[
			executable,
			"--user-data-dir=" + headedProfile,
			"--remote-debugging-port=0",
			"--no-first-run",
			"--no-default-browser-check",
			`--disable-extensions-except=${headedExtension}`,
			`--load-extension=${headedExtension}`,
			"--no-sandbox",
			"--password-store=basic",
			"--window-size=1100,800",
			"about:blank",
		],
		{ stdout: "ignore", stderr: "pipe" },
	)
	headedProc = proc
	headedPid = proc.pid
	headedLog = new Response(proc.stderr).text()
	let connection = ""
	await expect
		.poll(
			async () => {
				if (proc.exitCode !== null) throw Error(await headedLog)
				const f = Bun.file(headedProfile + "/DevToolsActivePort")
				connection = (await f.exists()) ? await f.text() : ""
				return connection
			},
			{ timeout: 20_000 },
		)
		.toBeTruthy()
	const [port] = connection.trim().split("\n")
	assert(port, "Chrome remote debugging port is missing")
	headedBrowser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 30_000 })
	const firstContext = headedBrowser.contexts()[0]
	assert(firstContext, "No browser context is visible over CDP")
	headedContext = firstContext
	headedPage = headedContext.pages()[0] ?? (await headedContext.newPage())
	headedPage.setDefaultTimeout(30_000)
	headedPage.on("pageerror", (error) => headedScriptErrors.push(error.stack ?? String(error)))
	visibleWindows = async () => (await $`${xdo} search --onlyvisible --pid ${proc.pid}`.text()).trim().split("\n")
	const [serviceWorker] = headedContext.serviceWorkers()
	return new URL((serviceWorker ?? (await headedContext.waitForEvent("serviceworker"))).url()).host
}

async function recordEvidence(browserVersion: string, time: number) {
	const { voice } = fixtureData
	assert(time > 0, "Native audio clock did not advance")
	const evidence = {
		checkedAt: new Date().toISOString(),
		browser: "chrome",
		browserVersion,
		voice: voice.id,
		manifestSha256: new Bun.CryptoHasher("sha256")
			.update(await Bun.file(`${headedExtension}/manifest.json`).arrayBuffer())
			.digest("hex"),
		permanentHostPermissions: headedManifest.host_permissions ?? [],
		method:
			"Fresh isolated profile; production Download control; DOM text selection; real browser-owned Read selection menu; no simulated menu listener, pre-granted source origin, autoplay override or second Play click. Only native audio/error observation added to a copied package.",
		checks: {
			automaticPlayback: true,
			audioClockSeconds: time,
			exactSelectionScope: true,
			uncaughtPlayerScriptErrors: 0,
		},
		limitations:
			"Linux VM and virtual audio sink; not physical listening-quality, Windows or target-device latency acceptance.",
	}
	await Bun.write(
		`${projectRoot}/.cache/evidence/native-entry-chrome-${voice.id}.json`,
		`${JSON.stringify(evidence, null, "\t")}\n`,
	)
}

// The headed segment cannot reuse the headless page's profile, so it spawns its own
// context and repeats the download there.
test.use({
	prepareExtensionDir: {
		install: async (extension: string) => {
			await observePlayerAudio(extension)
			const manifest = await Bun.file(`${extension}/manifest.json`).json()
			assert(!manifest.host_permissions?.length, "Native entry must use activeTab without a fixture origin grant")
		},
	},
})

test.describe.configure({ mode: "serial" })

test.describe("native entry in Chrome", () => {
	test.beforeAll(async ({ extensionPage }) => {
		test.setTimeout(300_000)
		const executable = Bun.env.BUN_CHROME_PATH ?? chromium.executablePath()
		if (!(await Bun.file(executable).exists()))
			headedUnavailable =
				"Chrome executable is unavailable; native-entry Chrome headed segment requires Chromium (BUN_CHROME_PATH or a Playwright build), a display, xdotool and audio"
		else if (!Bun.env.DISPLAY)
			headedUnavailable =
				"DISPLAY is unset; native-entry Chrome headed segment requires a display for the real OS context menu"
		else if (!Bun.which(xdo))
			headedUnavailable = `xdotool is unavailable (${xdo}); native-entry Chrome headed segment requires xdotool for the real OS context menu`
		fixtureData = nativeEntryChromeData()
		extensionPage.setDefaultTimeout(30_000)
		extensionPage.on("pageerror", (error) => fixtureScriptErrors.push(error.stack ?? String(error)))
	})

	test("downloads the voice through the production control in Chrome", async ({ extensionPage, extensionId }) => {
		test.setTimeout(300_000)
		const { voice } = fixtureData
		await downloadVoice(extensionPage, extensionId, voice.id)
		expect(fixtureScriptErrors, `Uncaught exceptions: ${fixtureScriptErrors.join("; ")}`).toEqual([])
		console.log("Downloaded through production control:", voice.id)
	})

	test("activates Read selection through the real OS context menu in Chrome", async () => {
		test.skip(headedUnavailable !== "", headedUnavailable)
		test.setTimeout(300_000)
		if (!headedPage) {
			const headedId = await launchHeadedChrome()
			if (!headedPage) throw new Error("Headed Chrome page is missing")
			await downloadVoice(headedPage, headedId, fixtureData.voice.id)
			console.log("Downloaded through production control in headed Chrome:", fixtureData.voice.id)
		}
		if (!visibleWindows) throw new Error("Headed window listing is unavailable")
		await headedPage.goto(fixtureData.server.url.href)
		await headedPage.bringToFront()
		const windowIds = (
			await $`${xdo} search --onlyvisible --all --pid ${headedPid} --name "^Native entry fixture"`.text()
		)
			.trim()
			.split("\n")
		const windowId = windowIds[0]
		assert(windowIds.length === 1 && windowId && /^\d+$/u.test(windowId), "Cannot identify the fixture's native window")
		expect(windowIds).toHaveLength(1)
		await $`${xdo} windowfocus --sync ${windowId}`.quiet()
		const windows = visibleWindows
		const beforeMenu = new Set(await windows())
		await headedPage.evaluate(selectFixtureText)
		const r = await headedPage.evaluate(selectionPoint)
		await headedPage.mouse.click(r.x, r.y, { button: "right" })
		await expect
			.poll(async () => (await windows()).some((id) => !beforeMenu.has(id)), {
				timeout: 5_000,
				message: "OS context menu did not open",
			})
			.toBe(true)
		// OS keys hit Chromium's menu, not our handler.
		await $`${xdo} key --clearmodifiers End Up Return`.quiet()
		console.log("Activated native Chrome menu with OS keyboard")
		await headedPage.waitForFunction(() => !!document.querySelector("[data-read-aloud]"), undefined, {
			timeout: 20_000,
		})
		expect(await headedPage.evaluate(() => !!document.querySelector("[data-read-aloud]"))).toBe(true)
	})

	test("auto-plays the exact selection in Chrome and records evidence", async () => {
		test.skip(headedUnavailable !== "", headedUnavailable)
		test.setTimeout(300_000)
		if (!headedPage || !headedBrowser) throw new Error("Headed Chrome page is missing")
		const headed = headedPage
		await expect
			.poll(
				() =>
					headed
						.frames()
						.find((candidate) => candidate.url().includes("/player.html"))
						?.url(),
				{
					timeout: 20_000,
					message: "Player target is missing",
				},
			)
			.toContain("/player.html")
		const frame = headedPage.frames().find((candidate) => candidate.url().includes("/player.html"))
		assert(frame, "Player target is missing")
		expect(frame.url()).toContain("/player.html")
		// nativeEntryState returns time 0 until the audio probe is installed, so poll. Probe errors and a
		// "Press Play" status throw inside the poll and surface when it times out.
		let state: Awaited<ReturnType<typeof nativeEntryState>> | undefined
		await expect
			.poll(
				async () => {
					state = await frame.evaluate(nativeEntryState)
					return state.time
				},
				{ timeout: 180_000 },
			)
			.toBeGreaterThan(0)
		if (!state) throw new Error("Native audio clock did not advance")
		const source = await frame.evaluate(readerDocument)
		assert(source.text === fixtureData.text, "Native reader escaped the selected text")
		expect(source.text).toBe(fixtureData.text)
		assert(headedScriptErrors.length === 0, "Uncaught player exceptions: " + JSON.stringify(headedScriptErrors))
		expect(headedScriptErrors).toEqual([])
		await recordEvidence(headedBrowser.version(), state.time)
		console.log("PASS native Chrome automatic playback and exact selection", fixtureData.voice.id)
	})

	test.afterAll(async () => {
		test.setTimeout(120_000)
		await headedBrowser?.close().catch(() => {})
		headedProc?.kill()
		if (headedProc) await headedProc.exited
		console.log((await headedLog).slice(-1000))
		if (headedProfile) await $`rm -rf ${headedProfile}`.quiet()
		if (headedExtension) await $`rm -rf ${headedExtension}`.quiet()
		await fixtureData?.server.stop(true)
	})
})
