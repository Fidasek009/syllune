import type { browser } from "wxt/browser"

import { voiceStore } from "@/speech/voice-store.ts"

import { pageScript } from "./page-script.ts"

/** Abort a real IDB delete in the catalog; this is injected only into test copies. */
async function abortVoiceDeletion(id: string, schema: typeof voiceStore) {
	const page = window as Window & { browser?: typeof browser; chrome?: typeof browser }
	const api = page.browser ?? page.chrome
	if (!api) throw new Error("Extension API is unavailable")
	const card = document.querySelector<HTMLElement>(`[data-voice="${CSS.escape(id)}"]`)
	const button = card?.querySelector<HTMLButtonElement>(".danger")
	if (!card || !button) throw new Error("Installed voice is missing from the catalog")
	let notifications = 0
	const changed: Parameters<typeof api.storage.onChanged.addListener>[0] = (changes, area) => {
		const change: unknown = changes.voiceChange?.newValue
		if (
			area === "local" &&
			change &&
			typeof change === "object" &&
			"id" in change &&
			change.id === id &&
			"deleted" in change &&
			change.deleted === true
		)
			notifications++
	}
	api.storage.onChanged.addListener(changed)
	const nativeTransaction = IDBDatabase.prototype.transaction
	let aborted = false
	IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof nativeTransaction>) {
		const transaction = nativeTransaction.apply(this, args)
		if (
			!aborted &&
			this.name === schema.database &&
			args[1] === "readwrite" &&
			transaction.objectStoreNames.contains(schema.store)
		) {
			aborted = true
			queueMicrotask(() => transaction.abort())
		}
		return transaction
	}
	try {
		button.click()
		const deadline = performance.now() + 5000
		// Set asynchronously by the patched transaction above; poll until deadline.
		for (;;) {
			if (aborted && !button.disabled && card.textContent?.includes("could not be deleted")) break
			if (performance.now() >= deadline) break
			await new Promise((resolve) => {
				setTimeout(resolve, 25)
			})
		}
		if (!aborted || button.disabled || !card.textContent?.includes("could not be deleted"))
			throw new Error("Failed deletion did not recover its inline action")
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(schema.database, schema.databaseVersion)
			request.addEventListener("success", () => resolve(request.result))
			request.addEventListener("error", () => reject(request.error))
		})
		try {
			const retained = await new Promise<IDBValidKey | undefined>((resolve, reject) => {
				const request = db.transaction(schema.store).objectStore(schema.store).getKey(id)
				request.addEventListener("success", () => resolve(request.result))
				request.addEventListener("error", () => reject(request.error))
			})
			if (retained !== id || notifications !== 0)
				throw new Error("Aborted deletion removed the voice or published a committed change")
		} finally {
			db.close()
		}
		return { retained: true, committedNotifications: notifications }
	} finally {
		IDBDatabase.prototype.transaction = nativeTransaction
		api.storage.onChanged.removeListener(changed)
	}
}

export const checkAbortedVoiceDeletion = (id: string) => pageScript(abortVoiceDeletion, id, voiceStore)
