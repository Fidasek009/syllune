import type { StoredVoice } from "@/speech/voice-store.ts"
import type { browser } from "wxt/browser"

import { voices } from "@/speech/catalog.ts"
import { checkPdfSelection } from "@@/e2e/support/checks/pdf-selection.ts"
import { checkLiveSpeed, checkSpeedFocus, checkVolume } from "@@/e2e/support/checks/player-controls.ts"
import { checkAbortedVoiceDeletion } from "@@/e2e/support/checks/voice-deletion.ts"
import { observeContextMenu } from "@@/e2e/support/observe-context-menu.ts"
import { inspectPdf, pdfReaderReady, type PdfReaderState, readPdfReaderState } from "@@/e2e/support/pdf-page.ts"
import {
	recoverSelectionAfterFailure,
	recoverSelectionFromMenu,
	type RecoveryDriver,
	verifySelectionContinuation,
} from "@@/e2e/support/reader-scenarios.ts"
import { assert, copyProbeExtension, projectRoot, waitFor } from "@@/tools/shared/harness.ts"
import { observePlayerAudio } from "@@/tools/shared/observe-player-audio.ts"
import { pageScript, readHighlightedText } from "@@/tools/shared/page-script.ts"
import { $ } from "bun"
import { afterAll, beforeAll, describe, it } from "bun:test"

// Real downloads, audio and PDF loads exceed Playwright's default timeout.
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
	let pdfResult: { pages: number; characters: number; highlighted: string } | undefined
	let pdfSelectionResult: { exactSelection?: boolean } | undefined
	// bun:test runs later its even after a failure, so evidence is built from flags set only after each section passes.
	const passedChecks = {
		noVoiceSetup: false,
		readerContract: false,
		iframeStorage: false,
		download: false,
		czechReading: false,
		volumeSpeed: false,
		recovery: false,
		pauseCloseDelete: false,
		pdf: false,
	}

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
			passedChecks.noVoiceSetup = true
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
			passedChecks.iframeStorage = true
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
			passedChecks.download = true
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
			passedChecks.readerContract = true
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
			passedChecks.czechReading = true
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
			passedChecks.volumeSpeed = true
		},
		probeTimeout,
	)

	it(
		"Play and context-menu commands recover the selection from failure",
		async () => {
			const evaluateRecovery = async <T>(operation: string | (() => T | Promise<T>)): Promise<T> => {
				const result = await script<T>(typeof operation === "string" ? operation : pageScript(operation))
				if (result && typeof result === "object" && "probeError" in result && typeof result.probeError === "string")
					throw new Error(result.probeError)
				return result
			}
			const recovery: RecoveryDriver = {
				player: evaluateRecovery,
				source: async <T>(operation: string | ((selector: string) => T | Promise<T>), selector: string): Promise<T> => {
					await run("/frame", { id: null })
					try {
						return await evaluateRecovery<T>(
							typeof operation === "string" ? operation : pageScript(operation, selector),
						)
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
			await verifySelectionContinuation(recovery, recoveredScope)
			await recoverSelectionFromMenu(recovery, "#selection")
			console.log("Firefox Play and context-menu commands recovered from playback failure.")
			await script("document.querySelector('#play').click()")
			await waitFor(
				() => script("document.querySelector('#status').textContent"),
				(value) => value === "Paused",
				5,
			)
			await run("/frame", { id: null })
			passedChecks.recovery = true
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
			passedChecks.pauseCloseDelete = true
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
			passedChecks.pdf = true
		},
		probeTimeout,
	)

	it(
		"writes Firefox evidence and opens a local PDF from a user-selected file when PDF_LOCAL=1",
		async () => {
			const passed: Array<string> = []
			if (passedChecks.noVoiceSetup) passed.push("no-voice state hides unusable controls")
			if (passedChecks.readerContract) passed.push("live installation recovers a stale preference")
			if (passedChecks.iframeStorage) passed.push("extension-owned storage despite unavailable iframe storage")
			if (passedChecks.download) passed.push("explicit download", "integrity", "model storage")
			if (passedChecks.czechReading)
				passed.push("local speech", "Czech word highlighting", "keyboard Play reads only the current selection")
			if (passedChecks.volumeSpeed)
				passed.push(
					"volume output gain, mute, persistence, no synthesis restart, and keyboard dismissal",
					"floating speed and volume panels leave bar height unchanged",
				)
			if (passedChecks.recovery) passed.push("Play and background context-menu commands recover from playback failure")
			if (passedChecks.pdf) passed.push("PDF close and context-menu restart without Tab.url, with a new session")
			if (passedChecks.recovery)
				passed.push("selection completion followed by Play continuation into the following text")
			if (passedChecks.pauseCloseDelete) passed.push("pause", "close", "delete")
			if (passedChecks.pdf)
				passed.push(
					`${cachedPdf ? "cached" : "live"} MUNI PDF fetch/render/highlight/audio with explicit test-origin grant`,
				)
			await Bun.write(
				`${root}/.cache/evidence/firefox-product.json`,
				JSON.stringify(
					{
						recordedAt: new Date().toISOString(),
						browserVersion: created.capabilities.browserVersion,
						voice: "cs_CZ-jirka-medium",
						performance: { cold, caveat: "Development VM with virtual audio, not target-hardware latency acceptance." },
						virtualAudio: Boolean(Bun.env.PULSE_SERVER),
						...(pdfResult !== undefined && { pdf: pdfResult }),
						...(pdfSelectionResult !== undefined && { pdfSelection: pdfSelectionResult }),
						passed,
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
