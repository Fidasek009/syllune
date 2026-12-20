import type { SpeechClient } from "@/speech/client.ts"
import type { SpeechRequest, SpeechResponse } from "@/speech/protocol.ts"

import { SpeechService } from "@/speech/service.ts"
import { expect, test } from "bun:test"

const inactive = () => {}

async function fixture(browser: "chrome" | "firefox") {
	const inputs: Array<string> = []
	const loads: Array<string> = []
	const service = new SpeechService(
		{
			diagnostics: {},
			load: async (voice) => void loads.push(voice),
			synthesize: async (text) => {
				inputs.push(text)
				return { pcm: Float32Array.of(0.25), sampleRate: 22_050, words: [] }
			},
			cancelQueued() {},
			clearClips() {},
			dispose() {},
		},
		"structured",
	)
	const ports: Array<{ disconnect(): void }> = []
	let preparations = 0
	let beforePrepare: (() => void | Promise<void>) | undefined
	function connect() {
		const client = String(ports.length)
		let receive: (response: SpeechResponse) => void = inactive
		let disconnect: () => void = inactive
		let closed = false
		const port = {
			onMessage: {
				addListener(listener: typeof receive) {
					receive = listener
				},
			},
			onDisconnect: {
				addListener(listener: typeof disconnect) {
					disconnect = listener
				},
			},
			postMessage(request: SpeechRequest) {
				if (closed) throw new Error("Port is disconnected")
				void (async () => {
					const response = await service.request(client, request)
					if (!closed) receive(response)
				})()
			},
			disconnect() {
				if (closed) return
				closed = true
				service.release(client)
				disconnect()
			},
		}
		ports.push(port)
		return port
	}
	const runtime = {
		connect,
		async sendMessage() {
			preparations++
			await beforePrepare?.()
			return { ok: true }
		},
	}
	const key = `speech-client-test-${browser}-${crypto.randomUUID()}`
	Reflect.set(globalThis, key, { runtime })
	// Bundle each browser branch without replacing wxt/browser for other tests.
	const build = await Bun.build({
		entrypoints: ["./src/speech/client.ts"],
		target: "bun",
		define: { "import.meta.env.BROWSER": JSON.stringify(browser) },
		plugins: [
			{
				name: "speech-client-browser",
				setup(builder) {
					builder.onResolve({ filter: /^wxt\/browser$/u }, () => ({ path: key, namespace: "fixture" }))
					builder.onLoad({ filter: /.*/u, namespace: "fixture" }, () => ({
						contents: `export const browser = globalThis[${JSON.stringify(key)}]`,
						loader: "js",
					}))
				},
			},
		],
	})
	if (!build.success) throw new AggregateError(build.logs)
	const output = build.outputs[0]
	if (!output) throw new Error("Expected a client build output")
	const module = (await import(
		`data:text/javascript;base64,${Buffer.from(await output.text()).toString("base64")}`
	)) as { SpeechClient: typeof SpeechClient }
	Reflect.deleteProperty(globalThis, key)
	const speech = new module.SpeechClient()
	return {
		speech,
		ports,
		inputs,
		loads,
		get preparations() {
			return preparations
		},
		beforePrepare(callback: () => void | Promise<void>) {
			beforePrepare = callback
		},
	}
}

for (const browser of ["chrome", "firefox"] as const) {
	test(`${browser}: synthesis reconnects an idle session with its selected voice`, async () => {
		const f = await fixture(browser)
		try {
			await f.speech.load("cs_CZ-jirka-medium")
			await f.speech.synthesize("První věta.", 1)
			const firstPort = f.ports[0]
			if (!firstPort) throw new Error("Expected a connected port")
			firstPort.disconnect()
			const clip = await f.speech.synthesize("Druhá věta.", 1)
			expect([...clip.pcm]).toEqual([0.25])
			expect(f.inputs).toEqual(["První věta.", "Druhá věta."])
			expect(f.loads).toEqual(["cs_CZ-jirka-medium", "cs_CZ-jirka-medium"])
			expect(f.ports).toHaveLength(2)
			expect(f.preparations).toBe(browser === "chrome" ? 2 : 0)
			await f.speech.synthesize("Třetí věta.", 1)
			expect(f.loads).toHaveLength(2)
		} finally {
			f.speech.dispose()
		}
	})
}

test("closing while reconnecting does not load a voice or synthesize late audio", async () => {
	const f = await fixture("chrome")
	try {
		await f.speech.load("en_US-ljspeech-medium")
		const firstPort = f.ports[0]
		if (!firstPort) throw new Error("Expected a connected port")
		firstPort.disconnect()
		f.beforePrepare(() => f.speech.dispose())
		await expect(f.speech.synthesize("Must not play.", 1)).rejects.toMatchObject({ name: "AbortError" })
		expect(f.ports).toHaveLength(1)
		expect(f.loads).toEqual(["en_US-ljspeech-medium"])
		expect(f.inputs).toEqual([])
	} finally {
		f.speech.dispose()
	}
})

for (const request of ["load", "synthesize"] as const) {
	test(`a voice change cancels a reconnecting ${request} before loading the superseded voice`, async () => {
		const f = await fixture("chrome")
		const ready = Promise.withResolvers<void>()
		try {
			await f.speech.load("en_US-ljspeech-medium")
			const firstPort = f.ports[0]
			if (!firstPort) throw new Error("Expected a connected port")
			firstPort.disconnect()
			f.beforePrepare(() => ready.promise)
			const previous =
				request === "load" ? f.speech.load("en_US-ljspeech-medium") : f.speech.synthesize("Superseded text.", 1)
			const previousResult = previous.then(
				() => "completed",
				(error: unknown) => error,
			)
			const selected = f.speech.load("cs_CZ-jirka-medium")
			ready.resolve()
			expect(await previousResult).toMatchObject({ name: "AbortError" })
			await selected
			expect(f.loads).toEqual(["en_US-ljspeech-medium", "cs_CZ-jirka-medium"])
			expect(f.inputs).toEqual([])
			await f.speech.synthesize("Nová věta.", 1)
			expect(f.inputs).toEqual(["Nová věta."])
			expect(f.speech.voice).toBe("cs_CZ-jirka-medium")
		} finally {
			ready.resolve()
			f.speech.dispose()
		}
	})
}
