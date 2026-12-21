import type { CDPSession, Page } from "@playwright/test"
import type { browser } from "wxt/browser"

import { instrumentModel } from "@/speech/instrument.ts"
import { validateConfig, type VoiceConfig } from "@/speech/voice-config.ts"
import { pageScript } from "@@/e2e/support/page-script.ts"
import { resolve as resolvePath } from "node:path"

import { expect, test } from "./fixtures.ts"

type HostFixtureState = {
	port?: ReturnType<typeof browser.runtime.connect>
	disconnected?: boolean
}
type HostFixtureWindow = Window &
	typeof globalThis & {
		chrome: typeof browser
		__hostFixture?: HostFixtureState
	}

// The copied player page keeps sender validation and needs no model.
async function prepareHost() {
	const fixture = window as HostFixtureWindow
	const response: unknown = await fixture.chrome.runtime.sendMessage({ type: "prepare-speech-host" })
	if (!response || typeof response !== "object" || !("ok" in response) || response.ok !== true)
		throw new Error("Speech host preparation failed")
	return true
}

async function connectHostClient() {
	const fixture = window as HostFixtureWindow
	const state: HostFixtureState = { disconnected: false }
	fixture.__hostFixture = state
	const port = fixture.chrome.runtime.connect({ name: "speech-client" })
	state.port = port
	port.onDisconnect.addListener(() => {
		state.disconnected = true
	})
	// The cancel reply proves the host accepted the port. The probe sends no speech request.
	return new Promise<boolean>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("Speech host did not accept the client")), 5000)
		port.onMessage.addListener((response: unknown) => {
			if (!response || typeof response !== "object" || !("id" in response) || response.id !== 1) return
			clearTimeout(timer)
			resolve(true)
		})
		port.postMessage({ id: 1, type: "cancel" })
	})
}

function disconnectHostClient() {
	const fixture = window as HostFixtureWindow
	fixture.__hostFixture?.port?.disconnect()
	return true
}

function clientConnected() {
	const fixture = window as HostFixtureWindow
	return !!fixture.__hostFixture?.port && fixture.__hostFixture.disconnected === false
}

async function installFixtureVoice(fixture: { sourceHash: string; modelUrl: string; config: VoiceConfig }) {
	const { sourceHash, modelUrl, config } = fixture
	// Resolved in the extension page, where copyProbeExtension bundles voice-fixtures.js.
	const voiceFixturesSpecifier: string = "./voice-fixtures.js"
	const { writeStoredVoice } = await import(voiceFixturesSpecifier)
	const model = await (await fetch(modelUrl)).arrayBuffer()
	await writeStoredVoice({ id: "en_US-ljspeech-medium", sourceHash, model, config })
}

type FixtureSpeechResult = {
	ok: boolean
	samples: number
	words: number
	backend: string
}

async function speakThroughFixtureHost(): Promise<FixtureSpeechResult> {
	type Reply = {
		id: number
		ok: boolean
		code?: string
		clip?: { pcm: string; words: Array<unknown> }
		diagnostics?: { backend?: string }
	}
	const port = (window as HostFixtureWindow).__hostFixture?.port
	if (!port) throw Error("Speech fixture host port is unavailable")
	const rpc = (message: { id: number; type: string; [key: string]: unknown }) =>
		new Promise<Reply>((resolve, reject) => {
			const timer = setTimeout(() => reject(Error("Speech fixture timed out")), 90_000)
			const listener = (reply: Reply) => {
				if (reply.id !== message.id) return
				clearTimeout(timer)
				port.onMessage.removeListener(listener)
				resolve(reply)
			}
			port.onMessage.addListener(listener)
			port.postMessage(message)
		})
	const loaded = await rpc({ id: 2, type: "load", voice: "en_US-ljspeech-medium" })
	if (!loaded.ok) return { ok: false, samples: 0, words: 0, backend: `load failed: ${loaded.code}` }
	const spoken = await rpc({ id: 3, type: "synthesize", text: "One natural voice on your device.", speed: 1 })
	return {
		ok: spoken.ok,
		samples: spoken.clip ? Uint8Array.fromBase64(spoken.clip.pcm).byteLength / 4 : 0,
		words: spoken.clip?.words.length ?? 0,
		backend: spoken.diagnostics?.backend ?? spoken.code ?? "",
	}
}

// The DOM types do not declare the chrome global, so the cast reads it.
function installOffscreenPolicyProbe() {
	type Reply = {
		ok: boolean
	}
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const send = (message: object): Promise<Reply> => api.runtime.sendMessage(message)
	const listener = (message: unknown) => {
		if (!message || typeof message !== "object" || !("type" in message) || message.type !== "probe-offscreen-policy")
			return undefined
		return (async () => {
			const before = await send({ type: "speech-gpu-available" })
			await send({ type: "speech-gpu-failed" })
			const after = await send({ type: "speech-gpu-available" })
			// The offscreen page has no storage access at runtime, though the types declare it.
			return {
				storageUnavailable: (api as { storage?: unknown }).storage === undefined,
				before: before.ok,
				after: after.ok,
			}
		})()
	}
	// The browser types expect their own message type. This probe validates the unknown message itself first.
	api.runtime.onMessage.addListener(listener as Parameters<typeof api.runtime.onMessage.addListener>[0])
}

const withSpeech = Bun.env.HOST_LIFECYCLE_SPEECH === "1"
const projectRoot = resolvePath(import.meta.dir, "..")
const fixture = `${projectRoot}/.cache/piper/5041a7a49ae5b3a0f30e6837769eb03fdbb231bd/en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx`
const shortened = Bun.env.HOST_LIFECYCLE_REAL_TIME !== "1"
const retentionMs = shortened ? 1600 : 120_000
const leaseMs = shortened ? 700 : 10_000

let cdp!: CDPSession
let page!: Page
let resolvedExtensionId = ""
let hostUrl = ""
let fixtureServer: ReturnType<typeof Bun.serve> | undefined
let initialTargetId = ""
let reopenedTargetId = ""
const extensionExceptions: Array<string> = []

// Playwright does not surface the offscreen document as a Page, so its target identity comes from this CDP session.
async function hostTarget() {
	const targets = await cdp.send("Target.getTargets")
	return targets.targetInfos.find((target) => target.url === hostUrl)
}
const waitClosed = () =>
	expect
		.poll(async () => hostTarget(), { timeout: retentionMs + 15_000, message: "Offscreen speech host did not close" })
		.toBeUndefined()
// The retention/lease deadlines are the behaviour under test, so these sleeps stay semantic.
const sleep = (ms: number) =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, ms)
	})

async function waitForHostTarget() {
	await expect
		.poll(async () => (await hostTarget())?.targetId, {
			timeout: 15_000,
			message: "Offscreen speech host was not created",
		})
		.toBeTruthy()
	return await hostTarget()
}

test.use({
	prepareExtensionDir: {
		install: async (extension: string) => {
			const fixtureModel = withSpeech ? instrumentModel(await Bun.file(fixture).arrayBuffer()) : undefined
			fixtureServer = fixtureModel
				? Bun.serve({
						hostname: "127.0.0.1",
						port: 0,
						fetch: () =>
							new Response(fixtureModel, {
								headers: { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" },
							}),
					})
				: undefined
			const build = await Bun.build({
				entrypoints: [`${projectRoot}/src/entrypoints/inference/main.ts`],
				outdir: extension,
				naming: "probe-inference.js",
				target: "browser",
				format: "esm",
				define: { "import.meta.env.BROWSER": '"chrome"' },
				plugins: [
					{
						name: "shorten-host-lifetime-fixture",
						setup(builder) {
							builder.onLoad({ filter: /[/\\]speech[/\\]host-lifetime\.ts$/u }, async (args) => ({
								contents: (await Bun.file(args.path).text())
									.replace("SPEECH_HOST_RETENTION_MS = 120_000", `SPEECH_HOST_RETENTION_MS = ${retentionMs}`)
									.replace("SPEECH_HOST_LEASE_MS = 10_000", `SPEECH_HOST_LEASE_MS = ${leaseMs}`),
								loader: "ts",
							}))
						},
					},
				],
			})
			if (!build.success) throw new AggregateError(build.logs, "Speech host lifecycle fixture failed to bundle")
			await Bun.write(
				`${extension}/inference.html`,
				'<!doctype html><script type="module" src="probe-inference.js"></script>',
			)
			await Bun.write(`${extension}/player.html`, "<!doctype html><title>Speech host lifetime fixture</title>")
			if (withSpeech) {
				const manifest = await Bun.file(`${extension}/manifest.json`).json()
				manifest.host_permissions = ["http://127.0.0.1/*"]
				await Bun.write(`${extension}/manifest.json`, JSON.stringify(manifest))
				await Bun.write(`${extension}/offscreen-policy-probe.js`, pageScript(installOffscreenPolicyProbe))
				await Bun.write(
					`${extension}/inference.html`,
					`${await Bun.file(`${extension}/inference.html`).text()}<script src="offscreen-policy-probe.js"></script>`,
				)
			}
		},
	},
})

test.describe.configure({ mode: "serial" })

test.describe("host lifecycle", () => {
	test.beforeAll(async ({ extensionContext, extensionPage, extensionId }) => {
		test.setTimeout(180_000)
		resolvedExtensionId = extensionId
		hostUrl = `chrome-extension://${resolvedExtensionId}/inference.html`
		page = extensionPage
		page.on("pageerror", (error) => {
			const text = `${error.message}\n${error.stack ?? String(error)}`
			if (text.includes("chrome-extension://")) extensionExceptions.push(text)
		})
		page.setDefaultTimeout(30_000)
		page.setDefaultNavigationTimeout(30_000)
		cdp = await extensionContext.newCDPSession(page)
	})

	test.afterAll(async () => {
		await fixtureServer?.stop(true)
		expect(extensionExceptions, `Browser exceptions: ${extensionExceptions.join("; ")}`).toEqual([])
	})

	test("preparation creates the offscreen speech host and a client port connects", async () => {
		test.setTimeout(120_000)
		await page.goto(`chrome-extension://${resolvedExtensionId}/player.html`)
		await page.evaluate(prepareHost)
		const initial = await waitForHostTarget()
		expect(initial, "Offscreen speech host was not created").toBeDefined()
		initialTargetId = initial?.targetId ?? ""
		expect(initialTargetId).not.toBe("")
		await page.evaluate(connectHostClient)
	})

	test("actual offscreen synthesis succeeds and broker-owned GPU policy persists", async () => {
		test.skip(!withSpeech, "Actual synthesis only with HOST_LIFECYCLE_SPEECH=1")
		test.setTimeout(300_000)
		expect(fixtureServer, "Speech fixture server was not created").toBeDefined()
		if (!fixtureServer) throw new Error("Speech fixture server was not created")
		const server = fixtureServer
		const sourceHash = new Bun.CryptoHasher("sha256").update(await Bun.file(fixture).arrayBuffer()).digest("hex")
		const parsedConfig: unknown = await Bun.file(`${fixture}.json`).json()
		validateConfig(parsedConfig)
		const config = parsedConfig
		// The fixture speech RPCs carry their own 90s deadlines, beyond the page default timeout.
		page.setDefaultTimeout(240_000)
		await page.evaluate(installFixtureVoice, { sourceHash, modelUrl: server.url.href, config })
		const speech = await page.evaluate(speakThroughFixtureHost)
		page.setDefaultTimeout(30_000)
		await page.evaluate(() => (window as HostFixtureWindow).chrome.storage.session.remove("speechGpuFailed"))
		const policy: { storageUnavailable: boolean; before: boolean; after: boolean } = await page.evaluate(() =>
			(window as HostFixtureWindow).chrome.runtime.sendMessage({ type: "probe-offscreen-policy" }),
		)
		expect(
			speech.ok && speech.samples > 0 && speech.words > 0,
			`Actual offscreen speech failed: ${JSON.stringify({ speech, policy })}`,
		).toBe(true)
		expect(
			policy.storageUnavailable && policy.before && !policy.after,
			`Offscreen policy persistence failed: ${JSON.stringify(policy)}`,
		).toBe(true)
		console.log(
			"Actual English offscreen load/synthesis and broker-owned GPU policy passed:",
			JSON.stringify({ speech, policy }),
		)
	})

	test("an open/paused client retains the host beyond its idle timeout", async () => {
		test.setTimeout(retentionMs + leaseMs + 120_000)
		await sleep(retentionMs + leaseMs + 250)
		expect((await hostTarget())?.targetId, "Open/paused client lost its speech host").toBe(initialTargetId)
		expect(await page.evaluate(clientConnected), "Idle host disconnected its open/paused client").toBe(true)
		console.log("An open/paused client retained the host beyond its idle timeout.")
	})

	test("the offscreen document closes after its final client disconnects", async () => {
		test.setTimeout((retentionMs / 1000 + 15) * 1000 + 60_000)
		await page.evaluate(disconnectHostClient)
		await waitClosed()
		console.log("The offscreen document closed after its final client disconnected.")
	})

	test("reopening after idle closure creates a fresh host", async () => {
		test.setTimeout(120_000)
		await page.evaluate(prepareHost)
		const reopened = await waitForHostTarget()
		expect(
			reopened && reopened.targetId !== initialTargetId,
			"A fresh host was not created after idle closure",
		).toBeTruthy()
		reopenedTargetId = reopened?.targetId ?? ""
		await page.evaluate(connectHostClient)
		await page.evaluate(disconnectHostClient)
	})

	test("a reserved preparation protects the delayed client connection across the idle deadline", async () => {
		test.setTimeout(retentionMs + leaseMs + (retentionMs / 1000 + 15) * 1000 + 120_000)
		// Reserve before expiry; the connect gap crosses the retention deadline, so the host must stay open.
		await sleep(Math.max(0, retentionMs - leaseMs / 2))
		await page.evaluate(prepareHost)
		await sleep(leaseMs * 0.75)
		expect((await hostTarget())?.targetId, "Idle closure beat a reserved preparation").toBe(reopenedTargetId)
		await page.evaluate(connectHostClient)
		expect(await page.evaluate(clientConnected), "The delayed client did not connect after the preparation lease").toBe(
			true,
		)
		console.log("A reserved preparation protected the delayed client connection across the idle deadline.")
		await page.evaluate(disconnectHostClient)
		await waitClosed()
	})

	test("an unused preparation lease expires and its empty document closes", async ({ browserVersion }) => {
		test.setTimeout((leaseMs / 1000 + 15) * 1000 + 120_000)
		await page.evaluate(prepareHost)
		await waitForHostTarget()
		await expect
			.poll(async () => hostTarget(), {
				timeout: leaseMs + 15_000,
				message: "Unused preparation lease did not expire",
			})
			.toBeUndefined()
		console.log("An unused preparation lease expired and its empty document closed.")
		await Bun.write(
			`${projectRoot}/.cache/evidence/host-lifecycle.json`,
			JSON.stringify(
				{
					recordedAt: new Date().toISOString(),
					browser: browserVersion,
					retentionMs,
					leaseMs,
					shortenedDeadlines: shortened,
					openClientRetainsHost: true,
					lastDisconnectClosesHost: true,
					reopeningCreatesFreshHost: true,
					preparationLeaseProtectsConnectGap: true,
					unusedLeaseClosesHost: true,
					actualSpeechAndPolicy: withSpeech,
					limits: `Real production broker and offscreen lifetime implementation, synthetic player-owned port${withSpeech ? ", cached English model and real PCM" : ", no voice model"}, no audio playback. Default deadlines are shortened in a copied test bundle; this does not measure actual two-minute retention or Chrome 140–149 behavior.`,
				},
				null,
				2,
			) + "\n",
		)
	})
})
