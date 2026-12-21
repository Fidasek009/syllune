import { getVoice } from "@/speech/catalog.ts"
import {
	copyProbeExtension,
	firefoxBinaryPath,
	type FirefoxDriver,
	geckodriverPath,
	startFirefoxDriver,
} from "@@/e2e/support/firefox-driver.ts"
import { observePlayerAudio } from "@@/e2e/support/observe-player-audio.ts"
import { pageScript } from "@@/e2e/support/page-script.ts"
import { waitFor } from "@@/e2e/support/poll.ts"
import { $ } from "bun"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { ok as assert } from "node:assert/strict"
import { resolve } from "node:path"

const projectRoot = resolve(import.meta.dir, "..")

function selectFixtureText() {
	const selection = window.getSelection()
	const source = document.querySelector("#selection")
	if (!selection || !source) throw Error("Selection fixture is missing")
	selection.selectAllChildren(source)
	return selection.toString()
}

function selectionPointFirefox() {
	const rect = window.getSelection()?.getRangeAt(0).getClientRects()[0]
	if (!rect) throw Error("Selection rectangle is missing")
	return { x: Math.round(rect.x + 3), y: Math.round(rect.y + rect.height / 2) }
}

async function nativeEntryFixture(browser: "chrome" | "firefox") {
	const voice = getVoice(
		Bun.env.NATIVE_ENTRY_VOICE ?? (browser === "chrome" ? "en_US-ljspeech-medium" : "cs_CZ-kasandra-medium"),
	)
	const text = voice.locale.startsWith("cs")
		? "Dobrý den. Čtení běží přímo ve vašem počítači a váš text zůstává v soukromí. Přirozený hlas přečte pouze vybraný text."
		: "Your text stays on your device. Natural speech makes reading effortless. A second sentence keeps the selected passage playing while we verify its scope."
	const extension = `${projectRoot}/.cache/native-entry/${browser}-${crypto.randomUUID()}`
	await copyProbeExtension(browser, extension)
	await observePlayerAudio(extension)
	const manifest = await Bun.file(`${extension}/manifest.json`).json()
	assert(!manifest.host_permissions?.length, "Native entry must use activeTab without a fixture origin grant")
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () =>
			new Response(
				`<!doctype html><title>Native entry fixture</title><main><p id="selection">${text}</p><p>THIS MUST NOT BE READ.</p></main>`,
				{ headers: { "Content-Type": "text/html;charset=utf-8" } },
			),
	})
	return {
		voice,
		text,
		extension,
		manifest,
		server,
		async record(browserVersion: string, time: number) {
			assert(time > 0, "Native audio clock did not advance")
			const evidence = {
				checkedAt: new Date().toISOString(),
				browser,
				browserVersion,
				voice: voice.id,
				manifestSha256: new Bun.CryptoHasher("sha256")
					.update(await Bun.file(`${extension}/manifest.json`).arrayBuffer())
					.digest("hex"),
				permanentHostPermissions: manifest.host_permissions ?? [],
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
				`${projectRoot}/.cache/evidence/native-entry-${browser}-${voice.id}.json`,
				`${JSON.stringify(evidence, null, "\t")}\n`,
			)
		},
		async close() {
			await server.stop(true)
			await $`rm -rf ${extension}`.quiet()
		},
	}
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

describe("native entry in Firefox", () => {
	let fixture!: Awaited<ReturnType<typeof nativeEntryFixture>>
	const uuid = crypto.randomUUID()
	let driver: FirefoxDriver | undefined
	let browserVersion = ""
	let run!: FirefoxDriver["run"]
	let script!: FirefoxDriver["execute"]
	let evaluate!: <T>(expression: string) => Promise<T>
	async function element(selector: string) {
		return run("/element", { using: "css selector", value: selector })
	}

	beforeAll(async () => {
		const driverPath = geckodriverPath()
		if (!(await Bun.file(driverPath).exists()))
			throw new Error(
				`geckodriver is unavailable at ${driverPath}; set GECKODRIVER to a geckodriver binary to run the native-entry Firefox e2e`,
			)
		const firefoxBinary = firefoxBinaryPath()
		if (!(await Bun.file(firefoxBinary).exists()))
			throw new Error(
				`Firefox binary is unavailable at ${firefoxBinary}; set FIREFOX_BINARY to a Firefox binary to run the native-entry Firefox e2e`,
			)

		fixture = await nativeEntryFixture("firefox")
		const firefoxDriver = await startFirefoxDriver({
			extensionDir: fixture.extension,
			extensionId: fixture.manifest.browser_specific_settings.gecko.id,
			extensionUuid: uuid,
			commandTimeoutMs: 240_000,
			valueErrorIsFailure: true,
			timeouts: { script: 240_000, pageLoad: 30_000 },
		})
		driver = firefoxDriver
		run = firefoxDriver.run
		script = firefoxDriver.execute
		evaluate = <T>(expression: string) => firefoxDriver.script<T>(expression)
		browserVersion = firefoxDriver.browserVersion
		await firefoxDriver.waitForWindow((url) => url.endsWith("/voices.html"), 20)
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
		await driver?.close()
		await fixture?.close()
	}, 180_000)
})
