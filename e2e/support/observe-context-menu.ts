import type { browser } from "wxt/browser"

import { pageScript } from "@@/tools/shared/page-script.ts"

// Callers serialize this function and prepend it to the background bundle. Keep it self-contained.
function installBackgroundProbe() {
	type Trace = Record<string, unknown>
	const globals = globalThis as unknown as { browser?: typeof browser; chrome?: typeof browser }
	const api = globals.browser ?? globals.chrome
	if (!api) throw Error("Extension API is unavailable")
	let omitTabUrl: number | undefined
	let omittedUrl = false
	let omitReaderUrls = false
	let omittedReaderUrls = false
	let trace: Array<Trace> = []
	const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))
	const messageType = (message: unknown) =>
		message && typeof message === "object" && "type" in message ? message.type : undefined
	const fromExtension = (sender: unknown) =>
		!!sender && typeof sender === "object" && "id" in sender && sender.id === api.runtime.id
	const isProbeMessage = (message: unknown, type: string): message is { type: string } =>
		!!message && typeof message === "object" && "type" in message && message.type === type

	const updateTab = async (id: number, changes: { url?: string }) => {
		const result = await api.tabs.update(id, changes)
		trace.push({ type: "update-tab", id, url: changes.url })
		return result
	}
	const sendTab = async (tab: number, ...args: Array<unknown>) => {
		try {
			const result = await (api.tabs.sendMessage as (...parameters: Array<unknown>) => Promise<unknown>)(tab, ...args)
			trace.push({ tab, type: messageType(args[0]), ok: true })
			return result
		} catch (error) {
			trace.push({ tab, type: messageType(args[0]), error: errorMessage(error) })
			throw error
		}
	}
	const sendRuntime = async (message: unknown) => {
		try {
			const result = await api.runtime.sendMessage(message)
			trace.push({ type: messageType(message), ok: true })
			return result
		} catch (error) {
			trace.push({ type: messageType(message), error: errorMessage(error) })
			throw error
		}
	}
	const getTab = async (id: number) => {
		const tab = await api.tabs.get(id)
		trace.push({ type: "get-tab", id, url: tab.url })
		if (omitReaderUrls && (tab.url ?? tab.pendingUrl)?.startsWith(api.runtime.getURL("/pdf.html"))) {
			const { url, pendingUrl, ...withoutUrl } = tab
			omittedReaderUrls = true
			return withoutUrl
		}
		if (id === omitTabUrl) {
			const { url, ...withoutUrl } = tab
			omittedUrl = true
			return withoutUrl
		}
		return tab
	}
	const addContextMenu = (listener: (info: unknown, tab: unknown) => unknown) => {
		api.contextMenus.onClicked.addListener(listener)
		const onMessage = (message: unknown, sender: unknown) => {
			if (!fromExtension(sender) || !isProbeMessage(message, "probe-context-menu")) return undefined
			if (!("tab" in message) || !message.tab || typeof message.tab !== "object") return undefined
			if (!("id" in message.tab) || typeof message.tab.id !== "number") return undefined
			const tabId = message.tab.id
			const info = "info" in message ? message.info : undefined
			const omitTab = "omitTabUrl" in message && message.omitTabUrl
			const omitReader = "omitReaderUrls" in message && message.omitReaderUrls === true
			return (async () => {
				omitTabUrl = omitTab ? tabId : undefined
				omittedUrl = false
				omitReaderUrls = omitReader
				omittedReaderUrls = false
				trace = []
				try {
					await listener(info, message.tab)
					// The production listener voids start(), which holds the "read-aloud-reading" lock
					// (readingLocks.session in src/reading/state.ts) for the whole routing. Queueing
					// behind it means the new scope (or the "!" badge) is settled before we reply.
					await globalThis.navigator.locks?.request("read-aloud-reading", () => {})
					const badge = await api.action.getBadgeText({ tabId })
					return {
						ok: badge !== "!",
						error: badge === "!" ? await api.action.getTitle({ tabId }) : undefined,
						omittedUrl,
						omittedReaderUrls,
						trace,
					}
				} finally {
					omitTabUrl = undefined
					omitReaderUrls = false
				}
			})()
		}
		api.runtime.onMessage.addListener(onMessage as Parameters<typeof api.runtime.onMessage.addListener>[0])
	}
	const addAction = (listener: (tab: unknown) => unknown) => {
		api.action.onClicked.addListener(listener)
		const onMessage = (message: unknown, sender: unknown) => {
			if (!fromExtension(sender) || !isProbeMessage(message, "probe-action-click")) return undefined
			if (!("tab" in message)) return undefined
			trace = []
			listener(message.tab)
			return new Promise((resolve) => {
				setTimeout(() => resolve({ ok: true, trace }), 500)
			})
		}
		api.runtime.onMessage.addListener(onMessage as Parameters<typeof api.runtime.onMessage.addListener>[0])
	}
	return {
		__probeAddContextMenu: addContextMenu,
		__probeAddAction: addAction,
		__probeGetTab: getTab,
		__probeUpdateTab: updateTab,
		__probeSendTab: sendTab,
		__probeSendRuntime: sendRuntime,
	}
}

// Apply this only to copied test packages. Never instrument a shipped build.
export async function observeContextMenu(directory: string) {
	const file = Bun.file(`${directory}/background.js`)
	const source = await file.text()
	const registration = /[\w$]+\.contextMenus\.onClicked\.addListener\(/gu
	const actionRegistration = /[\w$]+\.action\.onClicked\.addListener\(/gu
	if ([...source.matchAll(registration)].length !== 1) throw new Error("The background menu registration changed")
	if ([...source.matchAll(actionRegistration)].length !== 1)
		throw new Error("The background action registration changed")
	// Rewrite the registrations. Do not replace browser APIs.
	const instrumented = source
		.replace(registration, "__probeAddContextMenu(")
		.replace(actionRegistration, "__probeAddAction(")
		.replaceAll(/[\w$]+\.tabs\.get\(/gu, "__probeGetTab(")
		.replaceAll(/[\w$]+\.tabs\.update\(/gu, "__probeUpdateTab(")
		.replaceAll(/[\w$]+\.tabs\.sendMessage\(/gu, "__probeSendTab(")
		.replaceAll(/[\w$]+\.runtime\.sendMessage\(/gu, "__probeSendRuntime(")
	const probe = pageScript(installBackgroundProbe)
	await Bun.write(
		file,
		`const {__probeAddContextMenu,__probeAddAction,__probeGetTab,__probeUpdateTab,__probeSendTab,__probeSendRuntime}=${probe};\n${instrumented}`,
	)
}
