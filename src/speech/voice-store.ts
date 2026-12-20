import type { VoiceConfig } from "./voice-config.ts"

export type VoiceModel = Blob | ArrayBuffer

export type StoredVoice = {
	id: string
	sourceHash: string
	model: VoiceModel
	config: VoiceConfig
}

export const voiceStore = {
	database: "read-aloud-voices",
	databaseVersion: 1,
	store: "voices",
	keyPath: "id",
} as const

export const voiceLock = (id: string) => `voice:${id}`

/** The voices store holds StoredVoice values under string id keys (keyPath "id"). */
type VoiceStoreAccess = {
	get(key: string): IDBRequest<StoredVoice | undefined>
	getAllKeys(): IDBRequest<Array<IDBValidKey>>
	put(value: StoredVoice): IDBRequest<IDBValidKey>
	delete(key: string): IDBRequest<undefined>
}

let database: Promise<IDBDatabase> | undefined
const opening = () =>
	(database ??= new Promise((resolve, reject) => {
		const request = indexedDB.open(voiceStore.database, voiceStore.databaseVersion)
		request.addEventListener("upgradeneeded", () =>
			request.result.createObjectStore(voiceStore.store, { keyPath: voiceStore.keyPath }),
		)
		request.addEventListener("success", () => resolve(request.result))
		request.addEventListener("error", () => {
			database = undefined
			reject(request.error)
		})
	}))

/** Resolve only after commit, including for writes whose request succeeds before abort. */
export async function voiceOperation<T>(
	mode: IDBTransactionMode,
	run: (store: VoiceStoreAccess) => IDBRequest<T>,
): Promise<T> {
	const db = await opening()
	return new Promise((resolve, reject) => {
		const transaction = db.transaction(voiceStore.store, mode)
		const request = run(transaction.objectStore(voiceStore.store))
		transaction.addEventListener("complete", () => resolve(request.result))
		const fail = () => reject(transaction.error ?? new Error("Voice storage failed"))
		transaction.addEventListener("abort", fail)
		transaction.addEventListener("error", fail)
	})
}
