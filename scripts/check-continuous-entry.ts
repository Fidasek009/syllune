import type { ReaderCommand } from "@/reading/host.ts"
import type { browser } from "wxt/browser"

/** Runs only in the copied player, through its normal runtime-to-source transport. */
export function installContinuousEntryProbe() {
	const globals = globalThis as unknown as { chrome: typeof browser; browser?: typeof browser }
	const api = globals.browser ?? globals.chrome
	const session = location.hash.slice(1)
	const expected = "Entry word. " + "Following sentence. ".repeat(600) + "End."
	const send = (command: ReaderCommand) => api.runtime.sendMessage({ type: "reader", session, ...command })
	const errorText = (error: unknown): string => {
		if (error instanceof Error) return error.message
		return typeof error === "string" ? error : "Unknown probe error"
	}
	const report = (phase: string, error?: unknown) =>
		parent.postMessage(
			{
				type: "probe-continuous-entry",
				phase,
				...(error ? { error: errorText(error) } : undefined),
			},
			"*",
		)
	async function read(phase: string, wanted: string, command: "document" | "selection") {
		let scope = await send({ command })
		if (!scope || typeof scope.text !== "string" || !scope.text.startsWith(wanted.slice(0, 10))) return
		if (!scope.more || scope.text.length > 4001) throw new Error("Initial entry was not a bounded continuous scope")
		while (scope.more) {
			const next = await send({ command: "extend", offset: scope.text.length })
			if (next.error) throw new Error(next.error)
			scope = await send({ command: "document" })
		}
		if (scope.text !== wanted) throw new Error("The installed reader lost text after first open or Play selection")
		if ((await send({ command: "continue" })).text !== null)
			throw new Error("A completed continuous scope repeated its remainder")
		report(phase)
	}
	window.addEventListener("message", (event) => {
		if (event.source === parent && event.data?.type === "probe-continuous-play") {
			void read("selection", expected.slice(6), "selection").catch((error: unknown) => report("selection", error))
		}
	})
	void read("initial", expected, "document").catch((error: unknown) => report("initial", error))
}

/** Uses the installed menu route and real content-script/player transport, without a voice fixture. */
export async function checkContinuousEntry(sourceUrl: string) {
	const globals = globalThis as unknown as { chrome: typeof browser; browser?: typeof browser }
	const api = globals.browser ?? globals.chrome
	const tab = await api.tabs.create({ url: sourceUrl, active: true })
	if (tab.id === undefined) throw new Error("Source fixture tab unavailable")
	const tabId = tab.id
	try {
		const deadline = performance.now() + 10_000
		while (performance.now() < deadline) {
			const current = await api.tabs.get(tabId)
			if (current.status === "complete" && current.url === sourceUrl) break
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 25)
			})
		}
		await api.scripting.executeScript({ target: { tabId }, files: ["/content-scripts/reader.js"] })
		const [selection] = await api.scripting.executeScript({
			target: { tabId },
			world: "MAIN",
			func: () => {
				window.addEventListener("error", (event) => {
					document.documentElement.dataset.entryError = event.message
				})
				const paragraph = document.querySelector("p")
				const node = paragraph?.firstChild
				if (!(node instanceof Text)) throw new Error("Source text unavailable")
				const select = (start: number, end: number) => {
					const range = document.createRange()
					range.setStart(node, start)
					range.setEnd(node, end)
					window.getSelection()?.removeAllRanges()
					window.getSelection()?.addRange(range)
				}
				window.addEventListener("message", (event) => {
					try {
						const frame = document.querySelector("[data-read-aloud]")?.shadowRoot?.querySelector("iframe")
						if (event.data?.type !== "probe-continuous-entry") return
						if (event.source !== frame?.contentWindow) return
						if (event.data.error) {
							document.documentElement.dataset.entryError = String(event.data.error)
							return
						}
						if (event.data.phase === "initial") {
							select(6, 10)
							frame.contentWindow?.postMessage({ type: "probe-continuous-play" }, "*")
						} else document.documentElement.dataset.entryDone = "true"
					} catch (error) {
						document.documentElement.dataset.entryError = error instanceof Error ? error.message : String(error)
					}
				})
				select(0, 5)
				return window.getSelection()?.toString()
			},
		})
		if (selection?.result !== "Entry") throw new Error("Entry selection unavailable")
		const started = await api.runtime.sendMessage({
			type: "probe-context-menu",
			tab,
			info: { menuItemId: "read-selection", pageUrl: sourceUrl },
		})
		if (!started?.ok) throw new Error(`Initial web entry failed: ${JSON.stringify(started)}`)
		const began = performance.now()
		let lastState: unknown
		while (performance.now() - began < 10_000) {
			const [state] = await api.scripting.executeScript({
				target: { tabId },
				func: () => ({
					error: document.documentElement.dataset.entryError,
					done: document.documentElement.dataset.entryDone,
					frame: !!document.querySelector("[data-read-aloud]")?.shadowRoot?.querySelector("iframe"),
				}),
			})
			lastState = state?.result
			if (state?.result?.error) throw new Error(state.result.error)
			if (state?.result?.done) return { initialMenuScope: true, playSelectionScope: true, scopeTextPreserved: true }
			await new Promise<void>((resolve) => {
				setTimeout(resolve, 25)
			})
		}
		throw new Error(`Installed continuous entry did not complete: ${JSON.stringify(lastState)}`)
	} finally {
		await api.tabs.remove(tabId)
	}
}
