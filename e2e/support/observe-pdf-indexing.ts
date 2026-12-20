import { pageScript } from "@@/tools/shared/page-script.ts"

export type IndexingGate = {
	held: number
	release(): void
}
export type IndexingWindow = Window & { __pdfIndexingGate?: IndexingGate }

/** Holds PDF.js requests for pages after page 1. Page 1 stays usable. */
function installIndexingGate() {
	if (!new URLSearchParams(location.search).has("probeIndexing")) return
	window.addEventListener("error", (event) => {
		document.documentElement.dataset.probeError = event.message
	})
	window.addEventListener("unhandledrejection", (event) => {
		document.documentElement.dataset.probeError = String(event.reason)
	})
	const waiting: Array<() => void> = []
	let released = false
	const gate: IndexingGate = {
		held: 0,
		release() {
			released = true
			for (const send of waiting.splice(0)) send()
		},
	}
	;(window as IndexingWindow).__pdfIndexingGate = gate
	const post = Worker.prototype.postMessage
	// Forward the original arguments without matching each postMessage overload.
	Worker.prototype.postMessage = function (message: unknown, ...options: Array<unknown>) {
		const send = () => post.apply(this, [message, ...options] as Parameters<typeof post>)
		if (
			!released &&
			message &&
			typeof message === "object" &&
			"action" in message &&
			message.action === "GetTextContent" &&
			"data" in message &&
			message.data &&
			typeof message.data === "object" &&
			"pageIndex" in message.data &&
			typeof message.data.pageIndex === "number" &&
			message.data.pageIndex > 0
		) {
			gate.held++
			waiting.push(send)
		} else send()
	}
}

export async function observePdfIndexing(directory: string) {
	await Bun.write(`${directory}/probe-pdf-indexing.js`, pageScript(installIndexingGate))
	const html = Bun.file(`${directory}/pdf.html`)
	await Bun.write(html, (await html.text()).replace("<head>", '<head><script src="probe-pdf-indexing.js"></script>'))
}
