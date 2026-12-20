import type { SpeechPerformance } from "@/speech/diagnostics.ts"
import type { StoredVoice } from "@/speech/voice-store.ts"
import type { browser } from "wxt/browser"

import { readingChunks, sentenceTarget } from "@/reading/chunks.ts"
import { voices } from "@/speech/catalog.ts"
import {
	assert,
	chromeExtensionId,
	closeChromeProbe,
	copyProbeExtension,
	createChromeProbe,
	projectRoot,
	waitFor,
} from "@@/tests/support/browser.ts"
import { checkPdfSelection } from "@@/tests/support/checks/check-pdf-selection.ts"
import {
	checkLiveSpeed,
	checkSpeedFocus,
	checkSpeedPanel,
	checkVolume,
	observePlayerAudio,
} from "@@/tests/support/checks/check-player-controls.ts"
import { checkAbortedVoiceDeletion } from "@@/tests/support/checks/check-voice-deletion.ts"
import { observeContextMenu } from "@@/tests/support/observe-context-menu.ts"
import { pageScript, readHighlightedText } from "@@/tests/support/page-script.ts"
import { inspectPdf, pdfReaderReady, type PdfReaderState, readPdfReaderState } from "@@/tests/support/pdf-page.ts"
import {
	recoverSelectionAfterFailure,
	recoverSelectionFromMenu,
	type RecoveryDriver,
	type SelectionScope,
	verifySelectionReplay,
} from "@@/tests/support/reader-scenarios.ts"
import { $ } from "bun"
import { afterAll, beforeAll, describe, it } from "bun:test"

// Product probes run real browsers, downloads, audio, and PDF loads. The old
// runners had no per-phase deadline beyond their internal waits.
const probeTimeout = 600_000

async function requireBuild(browserName: "chrome" | "firefox") {
	const build = `${projectRoot}/.output/${browserName}-mv3/manifest.json`
	if (!(await Bun.file(build).exists()))
		throw new Error(
			`Missing ${browserName} extension build at ${build}. Run "bun run build${browserName === "firefox" ? ":firefox" : ""}" before "bun test e2e"; product prerequisites are not optional.`,
		)
}

type Evaluate = (expression: string) => Promise<any>

async function assertSetupView(player: Evaluate, message: string) {
	assert(
		await player("document.querySelector('#playback').hidden && !document.querySelector('#setup').hidden"),
		message,
	)
}

async function assertVoicePicker(player: Evaluate, voiceId: string, message: string) {
	assert(await player(`document.querySelector('#voice').dataset.value==='${voiceId}'`), message)
}

async function downloadVoice(voicesPage: Evaluate, voiceId: string) {
	await voicesPage(`document.querySelector('[data-voice="${voiceId}"] .primary').click()`)
	await waitFor(() => voicesPage(`!!document.querySelector('[data-voice="${voiceId}"] .danger')`), Boolean, 120)
	assert(
		await voicesPage("document.querySelector('#status').textContent===''"),
		"Download added a page-level success notice",
	)
}

async function verifyAbortedAndStaleDeletion(args: {
	player: Evaluate
	voicesPage: Evaluate
	staleExpression: string
	voiceId: string
	abortedMessage: string
	staleMessage: string
	logMessage: string
}) {
	await args.voicesPage(checkAbortedVoiceDeletion(args.voiceId))
	const reading = `document.querySelector('#voice').dataset.value==='${args.voiceId}' && document.querySelector('#status').textContent==='Reading'`
	assert(await args.player(reading), args.abortedMessage)
	console.log(args.logMessage)
	await args.player(args.staleExpression)
	await Bun.sleep(500)
	assert(await args.player(reading), args.staleMessage)
}

async function verifyVolumeDismissal(args: {
	player: Evaluate
	pressEscape: () => Promise<void>
	clickOutside: () => Promise<void>
	restoreVolumeExpression: string
	escapeMessage: string
	outsideMessage: string
}) {
	await args.pressEscape()
	assert(
		await args.player(
			"!document.querySelector('#volume-panel').matches(':popover-open') && !!document.querySelector('#bar')",
		),
		args.escapeMessage,
	)
	await args.player("document.querySelector('#sound').click()")
	await args.clickOutside()
	assert(await args.player("!document.querySelector('#volume-panel').matches(':popover-open')"), args.outsideMessage)
	await args.player(args.restoreVolumeExpression)
}

async function verifySpeed(player: Evaluate, label: string) {
	console.log(`${label}Speed panel:`, JSON.stringify(await player(checkSpeedFocus)))
	const liveSpeed = await player(checkLiveSpeed)
	console.log(`${label}Live speed:`, JSON.stringify(liveSpeed))
	return liveSpeed
}

/** Self-contained for pageScript. */
async function chromeReaderContract() {
	const api = (globalThis as unknown as { chrome: typeof browser }).chrome
	const tab = await api.tabs.getCurrent()
	if (tab?.id === undefined) return { noTab: true }
	const tabId = tab.id
	const send = (session: string, command: object) =>
		api.tabs.sendMessage(tabId, { type: "reader", session, ...command }, { frameId: 0 })
	const session = location.hash.slice(1)
	return {
		tab: tabId,
		document: await send(session, { command: "document" }),
		invalid: await send(session, { command: "highlight", start: 2, end: 1 }),
		stale: await send("stale", { command: "close" }),
	}
}

type HighlightRange = { start: number; end: number }

function observeHighlightCommands() {
	const probe = globalThis as unknown as {
		chrome: typeof browser
		probeHighlights: Array<HighlightRange>
	}
	probe.probeHighlights = []
	const send = probe.chrome.tabs.sendMessage.bind(probe.chrome.tabs)
	probe.chrome.tabs.sendMessage = ((...args: Parameters<typeof send>) => {
		const message: unknown = args[1]
		if (
			message &&
			typeof message === "object" &&
			"command" in message &&
			message.command === "highlight" &&
			"start" in message &&
			"end" in message &&
			typeof message.start === "number" &&
			typeof message.end === "number"
		)
			probe.probeHighlights.push({ start: message.start, end: message.end })
		return send(...args)
	}) as typeof send
}

function pauseOnFirstHighlight() {
	const probe = globalThis as unknown as {
		chrome: typeof browser
		probeWords: Array<HighlightRange>
		freezeOnHighlight: boolean
	}
	probe.probeWords = []
	probe.freezeOnHighlight = true
	const send = probe.chrome.tabs.sendMessage.bind(probe.chrome.tabs)
	probe.chrome.tabs.sendMessage = ((...args: Parameters<typeof send>) => {
		const message: unknown = args[1]
		if (
			message &&
			typeof message === "object" &&
			"command" in message &&
			message.command === "highlight" &&
			"start" in message &&
			"end" in message &&
			typeof message.start === "number" &&
			typeof message.end === "number" &&
			message.end > message.start
		) {
			probe.probeWords.push({ start: message.start, end: message.end })
			if (probe.freezeOnHighlight) {
				probe.freezeOnHighlight = false
				document.querySelector<HTMLButtonElement>("#play")?.click()
			}
		}
		return send(...args)
	}) as typeof send
}

function advanceWithHighlightProbe() {
	const probe = globalThis as unknown as {
		probeWords: Array<HighlightRange>
		freezeOnHighlight: boolean
	}
	probe.probeWords.length = 0
	probe.freezeOnHighlight = true
	document.querySelector<HTMLButtonElement>("#next")?.click()
}

// pageScript serializes this function and runs it in the extension page.
async function firefoxReaderContract() {
	const api = (globalThis as unknown as { browser: typeof browser }).browser
	const session = location.hash.slice(1)
	return {
		document: await api.runtime.sendMessage({ type: "reader", session, command: "document" }),
		stale: await api.runtime.sendMessage({ type: "reader", session: "stale", command: "close" }),
	}
}

type SavedVoiceWindow = Window & { __probeSavedVoice?: StoredVoice }

async function saveInstalledVoice() {
	// Resolved in the extension page, where copyProbeExtension bundles voice-fixtures.js.
	const voiceFixturesSpecifier: string = "./voice-fixtures.js"
	const { readStoredVoice } = await import(voiceFixturesSpecifier)
	const page = window as SavedVoiceWindow
	const voice = await readStoredVoice("cs_CZ-jirka-medium")
	if (!voice) throw Error("Installed voice fixture is unavailable")
	page.__probeSavedVoice = voice
}

// pageScript serializes this function, so the cast that reads the browser global stays inside it.
async function restoreInstalledVoice() {
	// Resolved in the extension page, where copyProbeExtension bundles voice-fixtures.js.
	const voiceFixturesSpecifier: string = "./voice-fixtures.js"
	const { writeStoredVoice } = await import(voiceFixturesSpecifier)
	const page = window as SavedVoiceWindow
	const voice = page.__probeSavedVoice
	if (!voice) throw Error("Saved voice fixture is unavailable")
	await writeStoredVoice(voice)
	delete page.__probeSavedVoice
	const api = (globalThis as unknown as { browser: typeof browser }).browser
	await api.storage.local.set({ voice: "cs_CZ-jirka-medium" })
}

describe("chrome product probe", () => {
	type CdpTarget = { targetId: string; type: string; url: string }
	type CdpTargets = { targetInfos: Array<CdpTarget> }
	type CdpSession = { sessionId: string }
	type ProbeMenuResult = { ok?: boolean; error?: string }
	type LastPerformance = { lastSpeechPerformance?: SpeechPerformance }

	const root = projectRoot
	let view!: Awaited<ReturnType<typeof createChromeProbe>>
	let server!: ReturnType<typeof Bun.serve>
	let extension = ""
	let extensionId = ""
	let sessionId = ""
	let playerSession = ""
	let tab!: { id: number }
	let call!: (session: string, method: string, params?: object) => Promise<any>
	let remote!: (session: string, expression: string, userGesture?: boolean, contextId?: number) => Promise<any>
	let evaluate!: (expression: string, contextId?: number) => Promise<any>
	let player!: (expression: string, userGesture?: boolean) => Promise<any>
	const contexts: Array<{ id: number; origin: string; auxData?: { isDefault?: boolean } }> = []
	let cold: SpeechPerformance | undefined
	let warm: SpeechPerformance | undefined
	let liveSpeed: unknown
	let recovery!: RecoveryDriver
	let recoveredScope!: SelectionScope
	let selectedText = ""
	let mdCaptureMs = 0
	let mdControl!: (expression: string, userGesture?: boolean) => Promise<any>

	const lastSpeechPerformance = async () =>
		(await view.evaluate<LastPerformance>("chrome.storage.local.get('lastSpeechPerformance')")).lastSpeechPerformance

	beforeAll(
		async () => {
			await requireBuild("chrome")
			extension = `${root}/.cache/product-probe/chromium`
			await copyProbeExtension("chrome", extension)
			await observePlayerAudio(extension)
			await observeContextMenu(extension)
			const manifest = await Bun.file(`${extension}/manifest.json`).json()
			assert(!manifest.host_permissions?.length, "The product must not request access to all sites")
			manifest.host_permissions = ["http://127.0.0.1/*", "https://filipkrasa.salonek.org/*"]
			await Bun.write(`${extension}/manifest.json`, JSON.stringify(manifest))
			server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () =>
					new Response(
						`<!doctype html><title>Reading fixture</title><nav>Navigation should not be read</nav><main><h1>Local reading</h1><p id="selection">One <em>natural voice</em> on your device. A second sentence keeps reading while you switch tabs. Your text stays private.</p><p id="warm-selection">Fresh words start a new selection. A second sentence keeps reading while you switch tabs. Your text stays private.</p>${"<p>Good design makes listening effortless. We can pause and continue without losing our place.</p>".repeat(12)}</main>`,
						{ headers: { "Content-Type": "text/html" } },
					),
			})
			view = await createChromeProbe(extension, ["--enable-unsafe-extension-debugging"])

			let sequence = 0
			// CDP responses vary by method. The transport returns any and callers read their own fields.
			const calls = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
			view.addEventListener("Target.receivedMessageFromTarget", (event: any) => {
				const message = JSON.parse(event.data.message)
				if (message.method === "Runtime.exceptionThrown")
					console.log("Browser exception:", message.params.exceptionDetails.exception?.description?.slice(0, 1000))
				if (message.id) {
					const pending = calls.get(message.id)
					calls.delete(message.id)
					if (message.error) pending?.reject(new Error(message.error.message))
					else pending?.resolve(message.result)
				}
			})
			call = async (session: string, method: string, params: object = {}): Promise<any> => {
				const id = ++sequence
				const result = new Promise((resolve, reject) => {
					const timer = setTimeout(() => {
						calls.delete(id)
						reject(new Error(`CDP ${method} did not answer`))
					}, 30_000)
					calls.set(id, {
						resolve: (value) => {
							clearTimeout(timer)
							resolve(value)
						},
						reject: (error) => {
							clearTimeout(timer)
							reject(error)
						},
					})
				})
				await view.cdp("Target.sendMessageToTarget", {
					sessionId: session,
					message: JSON.stringify({ id, method, params }),
				})
				return result
			}
			remote = async (session: string, expression: string, userGesture = false, contextId?: number) => {
				const result = await call(session, "Runtime.evaluate", {
					expression,
					returnByValue: true,
					awaitPromise: true,
					userGesture,
					...(contextId ? { contextId } : undefined),
				})
				if (result.exceptionDetails)
					throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
				return result.result.value
			}

			await view.navigate("about:blank")
			extensionId = chromeExtensionId(extension)
			await view.navigate(`chrome-extension://${extensionId}/voices.html`)
			await waitFor(
				() => view.evaluate<number>("document.querySelectorAll('section').length"),
				(value) => value === voices.length,
			)
			console.log("Voice catalog loaded; no model download requested.")
			const catalogShot = await view.cdp<{ data: string }>("Page.captureScreenshot", { format: "png" })
			await Bun.write(`${root}/.cache/product-probe/voices-compact.png`, Uint8Array.fromBase64(catalogShot.data))
			assert(
				await view.evaluate(
					"document.querySelector('#language-menu [role=option][data-value=\"cs-CZ\"]')?.textContent==='Czech'",
				),
				"Redundant Czech region label remains",
			)
			await view.evaluate("chrome.storage.local.set({voice:'en_US-ljspeech-medium#999'})")
			tab = await view.evaluate<{ id: number }>(
				`chrome.tabs.create({url:${JSON.stringify(server.url.href)}, active:true})`,
			)
			const targets = await view.cdp<CdpTargets>("Target.getTargets")
			const target = targets.targetInfos.find(
				(candidate) => candidate.type === "page" && candidate.url.startsWith(server.url.href),
			)
			assert(target, "Fixture tab missing")
			const { sessionId: attachedSessionId } = await view.cdp<CdpSession>("Target.attachToTarget", {
				targetId: target.targetId,
				flatten: false,
			})
			sessionId = attachedSessionId
			evaluate = (expression: string, contextId?: number) => remote(sessionId, expression, false, contextId)
			await waitFor(
				() => evaluate("document.readyState === 'complete' && !!document.querySelector('#selection')"),
				Boolean,
			)
			await view.evaluate(
				`chrome.scripting.executeScript({target:{tabId:${tab.id}},files:['content-scripts/reader.js']})`,
			)
			await evaluate("window.getSelection().selectAllChildren(document.querySelector('#selection'))")
			view.addEventListener("Target.receivedMessageFromTarget", (event: any) => {
				const m = JSON.parse(event.data.message)
				if (event.data.sessionId === sessionId && m.method === "Runtime.executionContextCreated")
					contexts.push(m.params.context)
			})
			await call(sessionId, "Runtime.enable")
			const started = await view.evaluate<ProbeMenuResult>(
				`chrome.runtime.sendMessage({type:'probe-context-menu',info:{menuItemId:'read-selection'},tab:{id:${tab.id}}})`,
			)
			assert(started?.ok, started?.error ?? "Reader did not start")
			const playerTarget = await waitFor<{ targetId: string } | undefined>(
				async () => {
					const candidateTargets = await view.cdp<CdpTargets>("Target.getTargets")
					return candidateTargets.targetInfos.find((candidate) =>
						candidate.url.startsWith(`chrome-extension://${extensionId}/player.html`),
					)
				},
				Boolean,
				15,
			)
			assert(playerTarget, "The embedded player target is missing")
			const playerAttached = await view.cdp<CdpSession>("Target.attachToTarget", {
				targetId: playerTarget.targetId,
				flatten: false,
			})
			playerSession = playerAttached.sessionId
			await call(playerSession, "Runtime.enable")
			player = (expression: string, userGesture = false) => remote(playerSession, expression, userGesture)
			await call(sessionId, "Page.bringToFront")
		},
		{ timeout: probeTimeout },
	)

	afterAll(
		async () => {
			if (view) await closeChromeProbe(view)
			if (server) await server.stop(true)
		},
		{ timeout: probeTimeout },
	)

	it(
		"shows the no-voice setup in dark and narrow layouts",
		async () => {
			await waitFor(
				() => player("document.querySelector('#bar')?.dataset.view"),
				(value) => value === "setup",
			)
			await assertSetupView(player, "No-voice state exposes empty playback controls")
			await player("indexedDB.open=()=>{throw Error('Embedded frame storage is unavailable')}")
			for (const [name, width, dark] of [
				["setup-dark", 1000, true],
				["setup-narrow", 360, false],
			] as const) {
				await call(sessionId, "Emulation.setDeviceMetricsOverride", {
					width,
					height: 600,
					deviceScaleFactor: 1,
					mobile: false,
				})
				await call(playerSession, "Emulation.setEmulatedMedia", {
					features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
				})
				await call(sessionId, "Emulation.setEmulatedMedia", {
					features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
				})
				await waitFor(
					() => player("Math.abs(innerHeight-document.querySelector('#bar').getBoundingClientRect().height)<2"),
					Boolean,
				)
				const layout = await player(
					"({width:innerWidth,content:document.documentElement.scrollWidth,height:innerHeight,actions:Array.from(document.querySelectorAll('button,a,input,select')).filter(el=>el.getClientRects().length).map(el=>el.id)})",
				)
				assert(
					layout.content <= layout.width && layout.height < 100 && layout.actions.join(",") === "setup,close",
					JSON.stringify(layout),
				)
				const shot = await call(sessionId, "Page.captureScreenshot", { format: "png" })
				await Bun.write(`${root}/.cache/product-probe/${name}.png`, Uint8Array.fromBase64(shot.data))
			}
			await call(sessionId, "Emulation.clearDeviceMetricsOverride")
			await call(playerSession, "Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-color-scheme", value: "light" }],
			})
			await call(sessionId, "Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-color-scheme", value: "light" }],
			})
			await player("document.querySelector('#setup').focus()")
			await call(sessionId, "Input.dispatchKeyEvent", {
				type: "keyDown",
				key: "Tab",
				code: "Tab",
				windowsVirtualKeyCode: 9,
			})
			await call(sessionId, "Input.dispatchKeyEvent", {
				type: "keyUp",
				key: "Tab",
				code: "Tab",
				windowsVirtualKeyCode: 9,
			})
			assert(await player("document.activeElement.id==='close'"), "Setup does not tab directly to Close")
			console.log("No-voice layout passed in dark and narrow views; only Choose a voice and Close are visible.")
		},
		probeTimeout,
	)

	it(
		"downloads the English voice on explicit click",
		async () => {
			await downloadVoice((expression) => view.evaluate(expression), "en_US-ljspeech-medium")
			console.log("Explicit download passed integrity check and persisted.")
		},
		probeTimeout,
	)

	it(
		"starts reading with the downloaded voice and highlights the source",
		async () => {
			await waitFor(
				() => player("document.querySelector('#bar')?.dataset.view"),
				(value) => value === "playback",
			)
			await assertVoicePicker(player, "en_US-ljspeech-medium", "Stale preference left the voice picker empty")
			const directReader = await player(pageScript(chromeReaderContract))
			assert(
				directReader.tab === tab.id &&
					typeof directReader.document?.text === "string" &&
					directReader.invalid?.error &&
					directReader.stale?.error,
				`Direct Chrome reader contract failed: ${JSON.stringify(directReader)}`,
			)
			await player(pageScript(observeHighlightCommands))
			const status = await waitFor(
				() => player("document.querySelector('#status')?.textContent"),
				(value) => typeof value === "string" && !value.includes("Preparing") && !value.includes("Getting"),
				120,
			)
			console.log("Player status:", status)
			console.log("Visibility:", await evaluate("document.visibilityState"), await player("document.visibilityState"))
			assert(/Reading|Press Play/.test(status), `Player failed: ${status}`)
			await waitFor(
				() =>
					player("probeHighlights.length > 1 || document.querySelector('#status').textContent.includes('Press Play')"),
				Boolean,
				5,
			)
			if ((await player("document.querySelector('#status').textContent")).includes("Press Play")) {
				console.log("Programmatic entry requires a trusted Play gesture; native context-menu autoplay is not covered.")
				await player("document.querySelector('#play').click()", true)
			}
			const highlight = await waitFor(
				() => evaluate(readHighlightedText),
				(value) => typeof value === "string" && value.length > 0,
				10,
			).catch(async (error: unknown) => {
				console.log(
					"Highlight diagnostics:",
					await player(
						"({status:document.querySelector('#status').textContent,messages:probeHighlights,visible:document.visibilityState})",
					),
					contexts,
				)
				for (const context of contexts.filter((candidate) => !candidate.auxData?.isDefault)) {
					try {
						console.log("Isolated world highlights:", await evaluate("Array.from(CSS.highlights.keys())", context.id))
					} catch {
						// This context may not expose CSS highlights.
					}
				}
				const shot = await call(sessionId, "Page.captureScreenshot", { format: "png" })
				await Bun.write(`${root}/.cache/product-probe/reading.png`, Uint8Array.fromBase64(shot.data))
				throw error
			})
			console.log("Highlighted source word:", highlight)
		},
		probeTimeout,
	)

	it(
		"aborted and stale voice deletion retain the voice and reading",
		async () => {
			await verifyAbortedAndStaleDeletion({
				player,
				voicesPage: (expression) => view.evaluate(expression),
				staleExpression:
					"chrome.storage.local.set({voiceChange:{id:'en_US-ljspeech-medium',deleted:true,revision:crypto.randomUUID()}})",
				voiceId: "en_US-ljspeech-medium",
				abortedMessage: "An aborted deletion interrupted the installed voice",
				staleMessage: "A stale deletion notification interrupted an installed voice",
				logMessage: "Aborted voice deletion retained the voice and active reader without a committed notification.",
			})
			cold = await lastSpeechPerformance()
			console.log("Cold first-buffer timings:", JSON.stringify(cold))
		},
		probeTimeout,
	)

	it(
		"volume panel dismisses on Escape and outside click; speed changes live",
		async () => {
			const volume = await player(checkVolume)
			console.log("Volume controls:", JSON.stringify(volume))
			const volumeShot = await call(sessionId, "Page.captureScreenshot", { format: "png" })
			await Bun.write(`${root}/.cache/product-probe/volume-open.png`, Uint8Array.fromBase64(volumeShot.data))
			await verifyVolumeDismissal({
				player,
				pressEscape: async () => {
					await call(sessionId, "Input.dispatchKeyEvent", {
						type: "keyDown",
						key: "Escape",
						code: "Escape",
						windowsVirtualKeyCode: 27,
					})
					await call(sessionId, "Input.dispatchKeyEvent", {
						type: "keyUp",
						key: "Escape",
						code: "Escape",
						windowsVirtualKeyCode: 27,
					})
				},
				clickOutside: async () => {
					await call(sessionId, "Input.dispatchMouseEvent", {
						type: "mousePressed",
						x: 10,
						y: 180,
						button: "left",
						clickCount: 1,
					})
					await call(sessionId, "Input.dispatchMouseEvent", {
						type: "mouseReleased",
						x: 10,
						y: 180,
						button: "left",
						clickCount: 1,
					})
				},
				restoreVolumeExpression:
					"document.querySelector('#volume').value='100';document.querySelector('#volume').dispatchEvent(new Event('input'));document.querySelector('#volume').dispatchEvent(new Event('change'))",
				escapeMessage: "Escape closed the player instead of the volume panel",
				outsideMessage: "Clicking the source page left the volume panel open",
			})
			liveSpeed = await verifySpeed(player, "")
		},
		probeTimeout,
	)

	it(
		"keeps playback bar layouts compact in dark and narrow views",
		async () => {
			await player("document.querySelector('#play').click()")
			for (const [name, width] of [
				["playback-dark", 1000],
				["playback-narrow", 360],
			] as const) {
				await call(sessionId, "Emulation.setDeviceMetricsOverride", {
					width,
					height: 600,
					deviceScaleFactor: 1,
					mobile: false,
				})
				await call(playerSession, "Emulation.setEmulatedMedia", {
					features: [{ name: "prefers-color-scheme", value: "dark" }],
				})
				await call(sessionId, "Emulation.setEmulatedMedia", {
					features: [{ name: "prefers-color-scheme", value: "dark" }],
				})
				await waitFor(
					() => player("Math.abs(innerHeight-document.querySelector('#bar').getBoundingClientRect().height)<2"),
					Boolean,
				)
				const layout = await player(
					"({width:innerWidth,content:document.documentElement.scrollWidth,height:innerHeight,quiet:document.querySelector('#message').classList.contains('quiet')})",
				)
				assert(
					layout.quiet && layout.content <= layout.width && layout.height < (width > 500 ? 55 : 120),
					JSON.stringify(layout),
				)
				const shot = await call(sessionId, "Page.captureScreenshot", { format: "png" })
				await Bun.write(`${root}/.cache/product-probe/${name}.png`, Uint8Array.fromBase64(shot.data))
				if (name === "playback-dark") {
					await player("document.querySelector('#rate').click()")
					await waitFor(
						() => player("innerHeight>document.querySelector('#bar').getBoundingClientRect().height+50"),
						Boolean,
					)
					const panelShot = await call(sessionId, "Page.captureScreenshot", { format: "png" })
					await Bun.write(`${root}/.cache/product-probe/speed-dark.png`, Uint8Array.fromBase64(panelShot.data))
					await player("document.querySelector('#speed-panel').hidePopover()")
				}
			}
			await call(sessionId, "Emulation.clearDeviceMetricsOverride")
			await call(playerSession, "Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-color-scheme", value: "light" }],
			})
			await call(sessionId, "Emulation.setEmulatedMedia", {
				features: [{ name: "prefers-color-scheme", value: "light" }],
			})
			await player("document.querySelector('#play').click()")
		},
		probeTimeout,
	)

	it(
		"hash change and toolbar activation do not restart the reader",
		async () => {
			const paddingBefore = await evaluate("document.documentElement.style.paddingTop")
			const hostCountBefore = await evaluate("document.querySelectorAll('[data-read-aloud]').length")
			await evaluate("history.replaceState(null, '', '#section')")
			await Bun.sleep(400)
			assert(
				(await evaluate("document.querySelectorAll('[data-read-aloud]').length")) === 1,
				"A hash change closed the reader",
			)
			await view.evaluate(`chrome.runtime.sendMessage({type:'probe-action-click',tab:{id:${tab.id}}})`)
			assert(
				(await evaluate("document.documentElement.style.paddingTop")) === paddingBefore,
				"Toolbar activation changed page padding",
			)
			assert(
				(await evaluate("document.querySelectorAll('[data-read-aloud]').length")) === hostCountBefore,
				"Toolbar activation duplicated controls",
			)
			const barSize = await player(
				"({width:document.querySelector('#rate').getBoundingClientRect().width,height:document.querySelector('#bar').getBoundingClientRect().height,viewport:innerHeight})",
			)
			assert(
				barSize.width <= 80 && barSize.viewport < 140,
				`Playback controls grew unexpectedly: ${JSON.stringify(barSize)}`,
			)
			await waitFor(() => player("!document.querySelector('#play').disabled"), Boolean)
			if ((await player("document.querySelector('#play').getAttribute('aria-label')")) === "Pause") {
				await player("document.querySelector('#play').click()")
				await waitFor(
					() => player("document.querySelector('#status').textContent"),
					(playerStatus) => playerStatus === "Paused",
				)
			}
		},
		probeTimeout,
	)

	it(
		"a new selection recovers from a forced playback failure",
		async () => {
			recovery = {
				player,
				source: evaluate,
				pressPlay: async () => {
					await player("document.querySelector('#play').click()", true)
				},
				readSelectionFromMenu: async () => {
					const result = await view.evaluate<{ ok?: boolean }>(
						`chrome.runtime.sendMessage({type:'probe-context-menu',tab:{id:${tab.id}},info:{menuItemId:'read-selection',pageUrl:${JSON.stringify(server.url.href)}}})`,
					)
					assert(result?.ok, `Selection menu failed: ${JSON.stringify(result)}`)
				},
			}
			recoveredScope = await recoverSelectionAfterFailure(recovery, "#warm-selection", async () => {
				await call(sessionId, "Emulation.setDeviceMetricsOverride", {
					width: 360,
					height: 600,
					deviceScaleFactor: 1,
					mobile: false,
				})
				await waitFor(
					() =>
						player(
							"innerWidth<360 && Math.abs(innerHeight-document.querySelector('#bar').getBoundingClientRect().height)<2",
						),
					Boolean,
				)
				console.log("Narrow error-state speed panel:", JSON.stringify(await player(checkSpeedPanel)))
				await call(sessionId, "Emulation.clearDeviceMetricsOverride")
			})
			selectedText = recoveredScope.text
			await waitFor(
				async () => (await lastSpeechPerformance())?.recordedAt,
				(value) => value !== cold?.recordedAt,
			)
			warm = await lastSpeechPerformance()
			console.log("Warm first-buffer timings:", JSON.stringify(warm))
			// Chrome may suspend the paused worker; its death must not evict speech.
			await player("document.querySelector('#play').click()")
			await view.cdp("ServiceWorker.enable")
			const worker = (await view.cdp<CdpTargets>("Target.getTargets")).targetInfos.find(
				(candidate) =>
					candidate.type === "service_worker" && candidate.url.startsWith(`chrome-extension://${extensionId}/`),
			)
			assert(worker, "Extension service worker was not found before the restart check")
			await view.cdp("ServiceWorker.stopAllWorkers")
			await waitFor(
				async () =>
					(await view.cdp<CdpTargets>("Target.getTargets")).targetInfos.some(
						(candidate) => candidate.targetId === worker.targetId,
					),
				(exists) => !exists,
			)
			await player("document.querySelector('#next').click()")
			await waitFor(
				async () => (await lastSpeechPerformance())?.recordedAt,
				(value) => value !== warm?.recordedAt,
			)
			const resumed = await lastSpeechPerformance()
			assert(resumed?.reusedSession === true, "Worker shutdown evicted the paused reader's speech session")
			if ((await player("document.querySelector('#play').getAttribute('aria-label')")) === "Play")
				await player("document.querySelector('#play').click()")
			console.log("Paused reader retained its speech session after service-worker termination.")
			assert(
				(await player("!document.querySelector('#message').classList.contains('quiet')")) === false,
				"Recovered player retained its error",
			)
			console.log("A new selection recovered from a forced playback failure.")
		},
		probeTimeout,
	)

	it(
		"sentence navigation and selection replay stay within the selection",
		async () => {
			const waitWord = async (word: string) => {
				try {
					await waitFor(
						() =>
							player(
								`probeHighlights.some(word=>word.start===${selectedText.indexOf(word)}&&word.end===${selectedText.indexOf(word) + word.length})`,
							),
						Boolean,
					)
				} catch (error) {
					console.log(
						"Navigation failure:",
						word,
						await player(
							"({status:document.querySelector('#status').textContent,play:document.querySelector('#play').getAttribute('aria-label'),disabled:document.querySelector('#play').disabled,sources:window.__probeAudio.sources,elements:window.__probeAudio.elements.map(e=>({paused:e.paused,time:e.currentTime,ready:e.readyState})),highlights:probeHighlights.slice(-10)})",
						),
					)
					throw error
				}
			}
			await evaluate("window.getSelection().selectAllChildren(document.querySelector('#warm-selection'))")
			await player("probeHighlights.length=0")
			const navigationReset = await view.evaluate<ProbeMenuResult>(
				`chrome.runtime.sendMessage({type:'probe-context-menu',tab:{id:${tab.id}},info:{menuItemId:'read-selection',pageUrl:${JSON.stringify(server.url.href)}}})`,
			)
			assert(navigationReset?.ok, `Selection restart failed: ${JSON.stringify(navigationReset)}`)
			await waitWord("Fresh")
			await player("probeHighlights.length=0;document.querySelector('#next').click()")
			await waitWord("A")
			await player("probeHighlights.length=0;document.querySelector('#next').click()")
			await waitWord("Your")
			await player("probeHighlights.length=0;document.querySelector('#previous').click()")
			await waitWord("A")
			await player("document.querySelector('#next').click()")
			await player("probeHighlights.length=0")
			await verifySelectionReplay(recovery, recoveredScope)
			await waitWord("Fresh")
			await recoverSelectionFromMenu(recovery, "#selection")
			console.log("The context-menu command recovered the existing reader from failure.")
			const shot = await call(sessionId, "Page.captureScreenshot", { format: "png" })
			await Bun.write(`${root}/.cache/product-probe/reading.png`, Uint8Array.fromBase64(shot.data))
			await player("document.querySelector('#play').click()")
			assert((await player("document.querySelector('#status').textContent")) === "Paused", "Pause state did not update")
		},
		probeTimeout,
	)

	it(
		"close, reinjection, and tab close remove the reader and player",
		async () => {
			await player("document.querySelector('#close').click()")
			await waitFor(() => evaluate("document.querySelector('[data-read-aloud]') === null"), Boolean)
			for (let n = 0; n < 2; n++)
				await view.evaluate(
					`chrome.scripting.executeScript({target:{tabId:${tab.id}},files:['content-scripts/reader.js']})`,
				)
			await evaluate("window.getSelection().selectAllChildren(document.querySelector('#warm-selection'))")
			await view.evaluate(
				`chrome.runtime.sendMessage({type:'probe-context-menu',info:{menuItemId:'read-selection'},tab:{id:${tab.id}}})`,
			)
			assert(
				(await evaluate("document.querySelectorAll('[data-read-aloud]').length")) === 1,
				"Reinjection left stale message listeners",
			)
			await view.evaluate(`chrome.tabs.remove(${tab.id})`)
			await waitFor(
				async () =>
					(await view.cdp<CdpTargets>("Target.getTargets")).targetInfos.some((candidate) =>
						candidate.url.startsWith(`chrome-extension://${extensionId}/player.html`),
					),
				(exists) => !exists,
			)
		},
		probeTimeout,
	)

	it(
		"navigates sentences on the actual MD Dash benchmark",
		async () => {
			console.log("Testing sentence navigation on the actual MD Dash benchmark.")
			const mdTab = await view.evaluate<{ id: number }>(
				`chrome.tabs.create({url:'https://filipkrasa.salonek.org/projects/md-dash/',active:true})`,
			)
			const mdTarget = await waitFor(
				async () =>
					(await view.cdp<CdpTargets>("Target.getTargets")).targetInfos.find(
						(candidate) => candidate.url === "https://filipkrasa.salonek.org/projects/md-dash/",
					),
				Boolean,
			)
			assert(mdTarget, "MD Dash target is missing")
			const mdSession = (
				await view.cdp<CdpSession>("Target.attachToTarget", { targetId: mdTarget.targetId, flatten: false })
			).sessionId
			await waitFor(
				() =>
					remote(
						mdSession,
						"document.readyState === 'complete' && location.href === 'https://filipkrasa.salonek.org/projects/md-dash/' && !!document.querySelector('main')",
					),
				Boolean,
			)
			await view.evaluate(
				`chrome.scripting.executeScript({target:{tabId:${mdTab.id}},files:['content-scripts/reader.js']})`,
			)
			const captureStarted = performance.now()
			const mdStarted = await view.evaluate<ProbeMenuResult>(
				`chrome.runtime.sendMessage({type:'probe-context-menu',info:{menuItemId:'read-article'},tab:{id:${mdTab.id}}})`,
			)
			mdCaptureMs = performance.now() - captureStarted
			assert(mdStarted?.ok, mdStarted?.error ?? "MD Dash article capture failed")
			console.log("MD Dash article capture and reader creation:", mdCaptureMs.toFixed(1), "ms")
			const mdPlayer = await waitFor(
				async () =>
					(await view.cdp<CdpTargets>("Target.getTargets")).targetInfos.find((candidate) =>
						candidate.url.startsWith(`chrome-extension://${extensionId}/player.html`),
					),
				Boolean,
			)
			assert(mdPlayer, "MD Dash player target is missing")
			const mdPlayerSession = (
				await view.cdp<CdpSession>("Target.attachToTarget", { targetId: mdPlayer.targetId, flatten: false })
			).sessionId
			mdControl = (expression: string, userGesture = false) => remote(mdPlayerSession, expression, userGesture)
			await call(mdSession, "Page.bringToFront")
			await mdControl(pageScript(pauseOnFirstHighlight))
			const mdStatus = await waitFor(
				() => mdControl("document.querySelector('#status')?.textContent ?? ''"),
				(value) => /Reading|Press Play|Paused|failed/i.test(value),
				90,
			)
			if (mdStatus.includes("Press Play")) await mdControl("document.querySelector('#play').click()", true)
			await waitFor(
				() => mdControl("document.querySelector('#status').textContent"),
				(value) => value === "Paused",
			)
			await waitFor(
				() => mdControl("window.__probeAudio.sources"),
				(value: number) => value >= 2,
				90,
			)
			const mdSource = await mdControl(
				"chrome.runtime.sendMessage({type:'reader',session:location.hash.slice(1),command:'document'})",
			)
			const mdChunks = readingChunks(mdSource.text, "en-US")
			let mdCursor = 0
			for (let n = 0; n < 5; n++) {
				mdCursor = sentenceTarget(mdChunks, mdCursor, 1)
				assert(mdCursor > 0, "MD Dash must have several sentence boundaries")
				await mdControl(pageScript(advanceWithHighlightProbe))
				await waitFor(() => mdControl("!document.querySelector('#play').disabled"), Boolean)
				await mdControl("document.querySelector('#play').click()")
				const mdChunk = mdChunks[mdCursor]
				assert(mdChunk, "MD Dash target chunk is missing")
				await waitFor(
					() => mdControl("probeWords.at(-1)?.start??-1"),
					(value) => value >= mdChunk.start && value < mdChunk.end,
					30,
				)
			}
			mdCursor = sentenceTarget(mdChunks, mdCursor, -1)
			assert(mdCursor > 0, "The previous MD Dash sentence should not be the article start")
			await mdControl("probeWords.length=0;freezeOnHighlight=true;document.querySelector('#previous').click()")
			await waitFor(() => mdControl("!document.querySelector('#play').disabled"), Boolean)
			await mdControl("document.querySelector('#play').click()")
			const previousMdChunk = mdChunks[mdCursor]
			assert(previousMdChunk, "MD Dash target chunk is missing")
			await waitFor(
				() => mdControl("probeWords.at(-1)?.start??-1"),
				(value) => value >= previousMdChunk.start && value < previousMdChunk.end,
				30,
			)
			const mdShot = await call(mdSession, "Page.captureScreenshot", { format: "png" })
			await Bun.write(`${root}/.cache/product-probe/md-dash.png`, Uint8Array.fromBase64(mdShot.data))
			console.log("MD Dash next/previous navigation passed without restarting at the article beginning.")
		},
		probeTimeout,
	)

	it(
		"deleting the last voice restores setup and writes evidence",
		async () => {
			await view.evaluate("document.querySelector('section .danger').click()")
			await waitFor(() => view.evaluate<boolean>("!document.querySelector('section .danger')"), Boolean)
			await waitFor(
				() => mdControl("document.querySelector('#bar')?.dataset.view"),
				(value) => value === "setup",
			)
			await assertSetupView(mdControl, "Deleting the last voice did not restore setup")
			await mdControl("document.querySelector('#close').click()")
			console.log("Pause, close, and voice deletion passed.")
			await Bun.write(
				`${root}/.cache/evidence/chrome-product.json`,
				JSON.stringify(
					{
						recordedAt: new Date().toISOString(),
						browser: await view.cdp("Browser.getVersion"),
						voice: "en_US-ljspeech-medium",
						performance: {
							cold,
							warm,
							mdCaptureMs,
							liveSpeed,
							caveat:
								"Development VM first-buffer readiness, not target-hardware audible latency; warm uses a different opening sentence in the same live engine.",
						},
						passed: [
							"no-voice state hides unusable controls",
							"live voice installation and deletion transitions",
							"stale voice preference recovery",
							"extension-owned storage despite unavailable iframe storage",
							"explicit download",
							"integrity",
							"model storage",
							"compact language and voice labels",
							"volume output gain, mute, persistence, no synthesis restart, and keyboard dismissal",
							"floating speed and volume panels leave bar height unchanged",
							"Play and background context-menu commands recover from playback failure",
							"local speech",
							"word highlighting",
							"Play replaces the previous scope with the current selection",
							"selection completion and replay stay within the selection",
							"pause",
							"close",
							"delete",
							"repeat activation without padding changes or duplicate controls",
							"next/previous sentence",
							"actual MD Dash article sentence navigation",
						],
						limitations: [
							"Scripted entry with test-only localhost and MD Dash grants; native activeTab/context-menu activation not tested",
							"Trusted Play gesture supplied if autoplay is blocked",
							"GPU, Windows, target-device performance, and audio quality not tested",
						],
					},
					null,
					2,
				) + "\n",
			)
		},
		probeTimeout,
	)
})

describe("firefox product probe", () => {
	const root = projectRoot
	const uuid = "a262307b-99ad-4b6b-a2c0-8d5dff090785"
	const out = `${root}/.cache/product-probe/firefox`
	const cachedPdf = Bun.env.PDF_CACHED === "1" ? Bun.file(`${root}/.cache/benchmarks/muni-thesis.pdf`) : undefined

	function spawnGeckodriver() {
		return Bun.spawn(
			[
				Bun.env.GECKODRIVER ?? "/snap/bin/geckodriver",
				"--port",
				"0",
				"--profile-root",
				`${root}/.cache/product-probe/profiles`,
				"--allow-system-access",
			],
			{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
		)
	}

	let driver!: ReturnType<typeof spawnGeckodriver>
	let readers: Array<Promise<void>> = []
	let driverLog = ""
	let endpoint = ""
	let session = ""
	let server!: ReturnType<typeof Bun.serve>
	let manifest: any
	let pdfSource = ""
	let voicesHandle = ""
	let sourceHandle = ""
	let frame: any
	let tab!: { id: number }
	let created!: { sessionId: string; capabilities: { browserVersion: string } }
	let cold: unknown
	let pdfResult!: { pages: number; characters: number; highlighted: string }
	let pdfSelectionResult!: { exactSelection?: boolean }

	const consume = async (stream: ReadableStream<Uint8Array>) => {
		const decoder = new TextDecoder()
		for await (const chunk of stream) driverLog += decoder.decode(chunk, { stream: true })
	}
	// WebDriver returns JSON with no static shape. Callers pass T when they read fields, and the default stays any.
	async function command<T = any>(path: string, body?: unknown, method = "POST"): Promise<T> {
		const response = await fetch(`${endpoint}${path}`, {
			method,
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? undefined : { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(180_000),
		})
		const result = (await response.json()) as { value: T }
		if (!response.ok) throw new Error(`WebDriver ${response.status}: ${JSON.stringify(result.value).slice(0, 1000)}`)
		return result.value
	}
	const run = <T = any>(path: string, body?: unknown) => command<T>(`/session/${session}${path}`, body)
	const script = <T = any>(expression: string, args: Array<unknown> = []): Promise<T> =>
		run("/execute/sync", {
			script: `return (${expression});`,
			args,
		})
	const inVoicesWindow: Evaluate = async (expression) => {
		await run("/window", { handle: voicesHandle })
		return script(expression)
	}
	const inPlayerFrame: Evaluate = async (expression) => {
		await run("/window", { handle: sourceHandle })
		await run("/frame", { id: frame })
		return script(expression)
	}
	const pressPlayByKeyboard = async () => {
		await script("document.querySelector('#play').focus()")
		await run("/actions", {
			actions: [
				{
					type: "key",
					id: "keyboard",
					actions: [
						{ type: "keyDown", value: "\uE007" },
						{ type: "keyUp", value: "\uE007" },
					],
				},
			],
		})
	}

	beforeAll(
		async () => {
			await requireBuild("firefox")
			if (
				cachedPdf &&
				(!(await cachedPdf.exists()) ||
					new Bun.CryptoHasher("sha256").update(await cachedPdf.arrayBuffer()).digest("hex") !==
						"30b7977a1a52b029a691ad75b4b425162cf3570f5c94de9858ece7464f494c32")
			)
				throw new Error("Provision the pinned original MUNI thesis before using PDF_CACHED=1")
			await copyProbeExtension("firefox", out)
			await $`mkdir -p ${root + "/.cache/product-probe/profiles"}`.quiet()
			await observePlayerAudio(out)
			await observeContextMenu(out)
			manifest = await Bun.file(`${out}/manifest.json`).json()
			// Test-only grant; native activation is a separate gate.
			manifest.host_permissions = ["http://127.0.0.1/*", "https://is.muni.cz/*"]
			await Bun.write(`${out}/manifest.json`, JSON.stringify(manifest))
			server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: (request) => {
					const path = new URL(request.url).pathname
					if (cachedPdf && path === "/thesis.pdf")
						return new Response(cachedPdf, { headers: { "Content-Type": "application/pdf" } })
					return new Response(
						'<!doctype html><main><h1>Čtení na vašem zařízení</h1><p id="selection">Dobrý den. Čtení běží přímo ve vašem počítači a váš text zůstává v soukromí, zatímco přirozený hlas pokračuje ve čtení této delší věty, abychom mohli ověřit ovládání přehrávání.</p><p id="warm-selection">Jenom tento výběr.</p><p>Další věta pro ověření přehrávání.</p></main>',
						{ headers: { "Content-Type": "text/html;charset=utf-8" } },
					)
				},
			})
			pdfSource = cachedPdf ? new URL("thesis.pdf", server.url).href : "https://is.muni.cz/th/wdhgd/bc.pdf"
			driver = spawnGeckodriver()
			readers = [consume(driver.stdout), consume(driver.stderr)]

			endpoint = await waitFor(
				async () => {
					if (driver.exitCode !== null) throw new Error(driverLog.slice(-1000))
					const match = driverLog.match(/Listening on (127\.0\.0\.1:\d+)/)
					return match ? `http://${match[1]}` : ""
				},
				Boolean,
				30,
			)
			created = await command<{ sessionId: string; capabilities: { browserVersion: string } }>("/session", {
				capabilities: {
					alwaysMatch: {
						browserName: "firefox",
						"moz:firefoxOptions": {
							binary: Bun.env.FIREFOX_BINARY ?? "/snap/firefox/current/usr/lib/firefox/firefox",
							args: ["-headless"],
							prefs: {
								// This preference enables OS key injection for the test only. It does not set media eligibility.
								"media.mediacontrol.testingevents.enabled": true,
								"extensions.webextensions.uuids": JSON.stringify({
									[manifest.browser_specific_settings.gecko.id]: uuid,
								}),
							},
						},
					},
				},
			})
			session = created.sessionId
			await run("/timeouts", { script: 150_000, pageLoad: 30_000 })
			await run("/moz/addon/install", { path: out, temporary: true })
			await waitFor(
				async () => {
					for (const handle of await command<Array<string>>(`/session/${session}/window/handles`, undefined, "GET")) {
						await run("/window", { handle })
						if (
							(await command<string>(`/session/${session}/url`, undefined, "GET")) ===
							`moz-extension://${uuid}/voices.html`
						) {
							voicesHandle = handle
							return true
						}
					}
					return false
				},
				Boolean,
				15,
			)
			await waitFor(
				() => script<number>("document.querySelectorAll('section').length"),
				(value) => value === voices.length,
			)
			await script("browser.storage.local.set({voice:'cs_CZ-jirka-medium#999'})")
			tab = await script<{ id: number }>(`browser.tabs.create({url:${JSON.stringify(server.url.href)},active:true})`)
			await waitFor(
				async () => {
					for (const handle of await command<Array<string>>(`/session/${session}/window/handles`, undefined, "GET")) {
						await run("/window", { handle })
						if ((await command<string>(`/session/${session}/url`, undefined, "GET")).startsWith(server.url.href)) {
							sourceHandle = handle
							return true
						}
					}
					return false
				},
				Boolean,
				15,
			)
			await waitFor(
				() => script("document.readyState"),
				(value) => value === "complete",
			)
			await script("window.getSelection().selectAllChildren(document.querySelector('#selection'))")
			await run("/window", { handle: voicesHandle })
			await script(`browser.scripting.executeScript({target:{tabId:${tab.id}},files:['content-scripts/reader.js']})`)
			const started = await script(
				`browser.runtime.sendMessage({type:'probe-context-menu',info:{menuItemId:'read-selection'},tab:{id:${tab.id}}})`,
			)
			assert(started.ok, started.error ?? "Reader did not start")
			await run("/window", { handle: sourceHandle })
			frame = await waitFor(
				() => script("document.querySelector('[data-read-aloud]')?.shadowRoot?.querySelector('iframe')"),
				Boolean,
				15,
			)
			await run("/frame", { id: frame })
			try {
				await waitFor(
					() => script("document.querySelector('#bar')?.dataset.view"),
					(value) => value === "setup",
				)
			} catch (error) {
				console.error(
					"Firefox player initialization:",
					await script(
						"({view:document.querySelector('#bar')?.dataset.view,status:document.querySelector('#status').textContent,error:document.documentElement.dataset.probeError,rejection:document.documentElement.dataset.probeRejection,hasTabs:!!browser.tabs})",
					),
				)
				throw error
			}
		},
		{ timeout: probeTimeout },
	)

	afterAll(
		async () => {
			if (driver) {
				// The session may already be gone. Cleanup must still run, so a failed delete stays silent here.
				if (session) await command(`/session/${session}`, undefined, "DELETE").catch(() => {})
				driver.kill()
				await driver.exited
				await Promise.all(readers)
				await Bun.write(`${root}/.cache/product-probe/geckodriver.log`, driverLog)
				await $`rm -rf ${root + "/.cache/product-probe/profiles"}`.quiet()
			}
			if (server) await server.stop(true)
		},
		{ timeout: probeTimeout },
	)

	it(
		"no-voice setup tabs from Setup to Close",
		async () => {
			await assertSetupView((expression) => script(expression), "Firefox exposed empty playback controls")
			await script("document.querySelector('#setup').focus()")
			await run("/actions", {
				actions: [
					{
						type: "key",
						id: "setup-keyboard",
						actions: [
							{ type: "keyDown", value: "\uE004" },
							{ type: "keyUp", value: "\uE004" },
						],
					},
				],
			})
			assert(await script("document.activeElement.id==='close'"), "Firefox setup keyboard order is incorrect")
		},
		probeTimeout,
	)

	it(
		"initial context-menu route reaches the player despite unavailable iframe storage",
		async () => {
			await script("indexedDB.open=()=>{throw Error('Embedded frame storage is unavailable')}")
			await run("/frame", { id: null })
			await script("window.getSelection().selectAllChildren(document.querySelector('#selection'))")
			await run("/frame", { id: frame })
			const initialMenu = await script(
				`browser.runtime.sendMessage({type:'probe-context-menu',tab:{id:${tab.id}},info:{menuItemId:'read-selection',pageUrl:${JSON.stringify(server.url.href)}}})`,
			)
			assert(initialMenu?.ok, `Firefox initial context-menu route failed: ${JSON.stringify(initialMenu)}`)
			await waitFor(
				() => script("document.body.dataset.probeControlChange"),
				(value) => value === "message",
				5,
			)
			await run("/frame", { id: null })
		},
		probeTimeout,
	)

	it(
		"downloads the Czech voice on explicit click and persists it",
		async () => {
			await run("/window", { handle: voicesHandle })
			await downloadVoice((expression) => script(expression), "cs_CZ-jirka-medium")
			console.log("Firefox Czech voice download, integrity check, and persistence passed.")
			console.log(
				"Firefox origin storage persistence:",
				await script("navigator.storage?.persisted ? navigator.storage.persisted() : 'unavailable'"),
			)
		},
		probeTimeout,
	)

	it(
		"reveals playback with the downloaded voice and passes the reader contract",
		async () => {
			await run("/window", { handle: sourceHandle })
			await run("/frame", { id: frame })
			await waitFor(
				() => script("document.querySelector('#bar')?.dataset.view"),
				(value) => value === "playback",
			)
			await assertVoicePicker(
				(expression) => script(expression),
				"cs_CZ-jirka-medium",
				"Firefox stale preference left an empty voice picker",
			)
			const directReader = await script<{ document?: { text?: string }; stale?: { error?: string } }>(
				pageScript(firefoxReaderContract),
			)
			assert(
				typeof directReader.document?.text === "string" && directReader.stale?.error,
				`Firefox reader contract failed: ${JSON.stringify(directReader)}`,
			)
		},
		probeTimeout,
	)

	it(
		"reads in Czech with highlighting; keyboard Play activates trusted click",
		async () => {
			let status = await waitFor(
				() => script<string>("document.querySelector('#status')?.textContent"),
				(value) => typeof value === "string" && !/Getting|Preparing/.test(value),
				120,
			)
			assert(/Reading|Press Play/.test(status), status)
			await Bun.sleep(400)
			status = await script("document.querySelector('#status').textContent")
			console.log("Firefox player status:", status)
			await script(
				"document.addEventListener('click',event=>document.body.setAttribute('data-probe-target',event.target.id+':'+event.isTrusted),true)",
			)
			if (
				status.includes("Press Play") ||
				(await script("document.querySelector('#play').getAttribute('aria-label')")) === "Play"
			) {
				// Gecko reports wrong pointer coordinates for this transformed shadow iframe, so the probe uses the keyboard.
				await pressPlayByKeyboard()
				console.log("Firefox click target:", await script("document.body.getAttribute('data-probe-target')"))
				assert(
					await script("document.body.getAttribute('data-probe-target') === 'play:true'"),
					"Keyboard did not activate Play",
				)
			}
			await run("/frame", { id: null })
			const highlight = await waitFor(() => script<string>(readHighlightedText), Boolean, 15).catch(
				async (error: unknown) => {
					console.log(
						"Firefox page highlights:",
						await script(
							"({keys:Array.from(CSS.highlights.keys()),text:document.querySelector('#selection').textContent})",
						),
					)
					await run("/frame", { id: frame })
					console.log(
						"Firefox playback:",
						await script(
							"({status:document.querySelector('#status').textContent,visibility:document.visibilityState})",
						),
					)
					await run("/frame", { id: null })
					const shot = await command<string>(`/session/${session}/screenshot`, undefined, "GET")
					await Bun.write(`${root}/.cache/product-probe/firefox-reading.png`, Uint8Array.fromBase64(shot))
					throw error
				},
			)
			console.log("Firefox highlighted Czech source word:", highlight)
		},
		probeTimeout,
	)

	it(
		"aborted and stale voice deletion retain the voice; media keys route pause/play",
		async () => {
			await verifyAbortedAndStaleDeletion({
				player: inPlayerFrame,
				voicesPage: inVoicesWindow,
				staleExpression:
					"browser.storage.local.set({voiceChange:{id:'cs_CZ-jirka-medium',deleted:true,revision:crypto.randomUUID()}})",
				voiceId: "cs_CZ-jirka-medium",
				abortedMessage: "An aborted deletion interrupted the Firefox voice",
				staleMessage: "A stale deletion notification interrupted the installed Firefox voice",
				logMessage: "Firefox aborted deletion retained the voice and reader without a committed notification.",
			})
			cold = (await inPlayerFrame("browser.storage.local.get('lastSpeechPerformance')")).lastSpeechPerformance
			console.log("Firefox cold first-buffer timings:", JSON.stringify(cold))
			// MediaControlService routes the OS keys, so the probe sends keys through that service instead of calling JS directly.
			console.log(
				"Firefox media elements:",
				await script(
					"window.__probeAudio.elements.map(e=>({duration:e.duration,time:e.currentTime,paused:e.paused,volume:e.volume,ready:e.readyState}))",
				),
			)
			await run("/moz/context", { context: "chrome" })
			console.log(
				"Firefox controller:",
				await script(
					"({enabled:Services.prefs.getBoolPref('media.hardwaremediakeys.enabled'),active:gBrowser.selectedBrowser.browsingContext.mediaController.isActive,audible:gBrowser.selectedBrowser.browsingContext.mediaController.isAudible,keys:gBrowser.selectedBrowser.browsingContext.mediaController.supportedKeys})",
				),
			)
			const mediaState = await waitFor(
				() => script("MediaControlService.getCurrentMediaSessionPlaybackState()"),
				(value) => value === "playing",
				15,
			)
			assert(mediaState === "playing", "Firefox has no active playing media controller")
			await script("MediaControlService.generateMediaControlKey('pause')")
			await run("/moz/context", { context: "content" })
			await waitFor(
				() => script("document.querySelector('#play')?.getAttribute('aria-label')"),
				(value) => value === "Play",
			)
			await run("/moz/context", { context: "chrome" })
			await script("MediaControlService.generateMediaControlKey('play')")
			await run("/moz/context", { context: "content" })
			await waitFor(
				() => script("document.querySelector('#play')?.getAttribute('aria-label')"),
				(value) => value === "Pause",
			)
			console.log("Firefox media-control service routed pause/play through the active controller.")
		},
		probeTimeout,
	)

	it(
		"volume panel dismisses on Escape and outside click; speed changes live",
		async () => {
			const volume = await script(checkVolume)
			assert(volume?.muted, "Firefox volume failed: " + JSON.stringify(volume))
			console.log("Firefox volume controls:", JSON.stringify(volume))
			await verifyVolumeDismissal({
				player: (expression) => script(expression),
				pressEscape: async () => {
					await run("/actions", {
						actions: [
							{
								type: "key",
								id: "volume-keyboard",
								actions: [
									{ type: "keyDown", value: "\uE00C" },
									{ type: "keyUp", value: "\uE00C" },
								],
							},
						],
					})
				},
				clickOutside: async () => {
					await run("/frame", { id: null })
					await run("/actions", {
						actions: [
							{
								type: "pointer",
								id: "volume-outside",
								parameters: { pointerType: "mouse" },
								actions: [
									{ type: "pointerMove", duration: 0, x: 10, y: 180 },
									{ type: "pointerDown", button: 0 },
									{ type: "pointerUp", button: 0 },
								],
							},
						],
					})
					await run("/frame", { id: frame })
				},
				restoreVolumeExpression:
					"(()=>{document.querySelector('#volume').value='100';document.querySelector('#volume').dispatchEvent(new Event('input'));document.querySelector('#volume').dispatchEvent(new Event('change'))})()",
				escapeMessage: "Firefox Escape closed the player instead of the volume panel",
				outsideMessage: "Firefox source-page click left the volume panel open",
			})
			await verifySpeed((expression) => script(expression), "Firefox ")
		},
		probeTimeout,
	)

	it(
		"Play and context-menu commands recover the selection from failure",
		async () => {
			const evaluateRecovery = async <T>(expression: string): Promise<T> => {
				const result = await script<T>(expression)
				if (result && typeof result === "object" && "probeError" in result && typeof result.probeError === "string")
					throw new Error(result.probeError)
				return result
			}
			const recovery: RecoveryDriver = {
				player: evaluateRecovery,
				source: async <T>(expression: string): Promise<T> => {
					await run("/frame", { id: null })
					try {
						return await evaluateRecovery<T>(expression)
					} finally {
						await run("/frame", { id: frame })
					}
				},
				pressPlay: pressPlayByKeyboard,
				readSelectionFromMenu: async () => {
					const result = await evaluateRecovery<{ ok?: boolean }>(
						`browser.runtime.sendMessage({type:'probe-context-menu',tab:{id:${tab.id}},info:{menuItemId:'read-selection',pageUrl:${JSON.stringify(server.url.href)}}})`,
					)
					assert(result?.ok, `Firefox selection menu failed: ${JSON.stringify(result)}`)
				},
			}
			const recoveredScope = await recoverSelectionAfterFailure(recovery, "#warm-selection")
			await verifySelectionReplay(recovery, recoveredScope)
			await recoverSelectionFromMenu(recovery, "#selection")
			console.log("Firefox Play and context-menu commands recovered from playback failure.")
			await script("document.querySelector('#play').click()")
			await waitFor(
				() => script("document.querySelector('#status').textContent"),
				(value) => value === "Paused",
				5,
			)
			await run("/frame", { id: null })
		},
		probeTimeout,
	)

	it(
		"pause, close, and voice deletion restore setup; the voice fixture is restored",
		async () => {
			await run("/window", { handle: voicesHandle })
			await script(pageScript(saveInstalledVoice))
			await script(`document.querySelector('[data-voice="cs_CZ-jirka-medium"] .danger').click()`)
			await waitFor(
				() => script<boolean>("!document.querySelector('[data-voice=\"cs_CZ-jirka-medium\"] .danger')"),
				Boolean,
			)
			await run("/window", { handle: sourceHandle })
			await run("/frame", { id: frame })
			await waitFor(
				() => script("document.querySelector('#bar')?.dataset.view"),
				(value) => value === "setup",
			)
			await assertSetupView((expression) => script(expression), "Firefox deletion left unusable playback controls")
			await script("document.querySelector('#close').click()")
			await run("/frame", { id: null })
			await waitFor(() => script("!document.querySelector('[data-read-aloud]')"), Boolean)
			await run("/window", { handle: voicesHandle })
			console.log("Firefox pause, close, and deletion passed.")
			await script(pageScript(restoreInstalledVoice))
		},
		probeTimeout,
	)

	it(
		"PDF fetch, text mapping, highlighting, and selection preserve the original tab",
		async () => {
			const originalPdf = await script<{ id: number }>(
				`browser.tabs.create({url:${JSON.stringify(pdfSource)},active:false})`,
			)
			await script(
				`browser.tabs.create({url:browser.runtime.getURL('/pdf.html')+'?src='+encodeURIComponent(${JSON.stringify(pdfSource)}),active:true})`,
			)
			await waitFor(
				async () => {
					for (const handle of await command<Array<string>>(`/session/${session}/window/handles`, undefined, "GET")) {
						await run("/window", { handle })
						if (
							(await command<string>(`/session/${session}/url`, undefined, "GET")).startsWith(
								`moz-extension://${uuid}/pdf.html`,
							)
						)
							return true
					}
					return false
				},
				Boolean,
				20,
			)
			const pdfStatus = await waitFor(() => script<PdfReaderState>(readPdfReaderState), pdfReaderReady, 90)
			assert(pdfStatus.player && !pdfStatus.status, `Firefox PDF fetch failed: ${pdfStatus.status}`)
			pdfResult = await script<{ pages: number; characters: number; highlighted: string }>(
				pageScript(inspectPdf, "Virtual Research Environment"),
			)
			assert(
				pdfResult.pages === 60 &&
					pdfResult.characters > 50_000 &&
					pdfResult.highlighted === "Virtual Research Environment",
				`Firefox PDF mapping failed: ${JSON.stringify(pdfResult)}`,
			)
			pdfSelectionResult = await script<{ exactSelection?: boolean }>(checkPdfSelection)
			assert(pdfSelectionResult.exactSelection, `Firefox PDF selection failed: ${JSON.stringify(pdfSelectionResult)}`)
			await waitFor(
				() => script<number>("document.querySelector('iframe')?.contentWindow?.__probeAudio?.sources ?? 0"),
				(value) => value > 0,
				90,
			)
			await run("/window", { handle: voicesHandle })
			assert(
				await script(`browser.tabs.get(${originalPdf.id}).then(()=>true,()=>false)`),
				"The original PDF tab was closed",
			)
			console.log(
				`Firefox ${cachedPdf ? "cached" : "live"} MUNI PDF fetch, text mapping, highlighting, and original-tab preservation passed.`,
			)
		},
		probeTimeout,
	)

	it(
		"writes Firefox evidence and opens a local PDF from a user-selected file when PDF_LOCAL=1",
		async () => {
			await Bun.write(
				`${root}/.cache/evidence/firefox-product.json`,
				JSON.stringify(
					{
						recordedAt: new Date().toISOString(),
						browserVersion: created.capabilities.browserVersion,
						voice: "cs_CZ-jirka-medium",
						performance: { cold, caveat: "Development VM with virtual audio, not target-hardware latency acceptance." },
						virtualAudio: Boolean(Bun.env.PULSE_SERVER),
						pdf: pdfResult,
						pdfSelection: pdfSelectionResult,
						passed: [
							"no-voice state hides unusable controls",
							"live installation recovers a stale preference",
							"extension-owned storage despite unavailable iframe storage",
							"explicit download",
							"integrity",
							"model storage",
							"local speech",
							"Czech word highlighting",
							"keyboard Play reads only the current selection",
							"volume output gain, mute, persistence, no synthesis restart, and keyboard dismissal",
							"floating speed and volume panels leave bar height unchanged",
							"Play and background context-menu commands recover from playback failure",
							"PDF close and context-menu restart without Tab.url, with a new session",
							"selection completion and replay stay within the selection",
							"pause",
							"close",
							"delete",
							`${cachedPdf ? "cached" : "live"} MUNI PDF fetch/render/highlight/audio with explicit test-origin grant`,
						],
						limitations: [
							"Scripted entry with localhost and MUNI test-origin grants; native activeTab/context menu and permission dialog not tested",
							"Virtual audio sink; not a physical device performance or quality test",
							"GPU and Windows not tested",
						],
					},
					null,
					2,
				) + "\n",
			)
			if (Bun.env.PDF_LOCAL === "1") {
				await run("/url", {
					url: `moz-extension://${uuid}/pdf.html?src=${encodeURIComponent(Bun.pathToFileURL(`${root}/.cache/benchmarks/muni-thesis.pdf`).href)}`,
				})
				await waitFor(() => script<boolean>("!!document.querySelector('#status input[type=file]')"), Boolean)
				const input = await run<Record<string, string>>("/element", {
					using: "css selector",
					value: "input[type=file]",
				})
				const element = input["element-6066-11e4-a52e-4f735466cecf"]
				assert(element, "Local PDF chooser is missing")
				await run(`/element/${element}/value`, { text: `${root}/.cache/benchmarks/muni-thesis.pdf` })
				await waitFor(
					() =>
						script<boolean>(
							"document.querySelector('#status').textContent==='' && document.querySelectorAll('.pdf-page').length===60",
						),
					Boolean,
					90,
				)
				console.log("Firefox local PDF opened from a user-selected File without file URL permissions.")
			}
		},
		probeTimeout,
	)
})
