import { type StoredVoice, voiceOperation } from "@/speech/voice-store.ts"

/** Uses the production schema and store boundary. */
export const readStoredVoice = (id: string) =>
	voiceOperation<StoredVoice | undefined>("readonly", (store) => store.get(id))

export const writeStoredVoice = (voice: StoredVoice) => voiceOperation("readwrite", (store) => store.put(voice))
