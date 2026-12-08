import type { ReaderSession } from "./session.ts"

import { concatDocuments, type ReadingDocument } from "./document.ts"
import { isReaderRequest, type ReaderHost, type ReaderResponse } from "./host.ts"
import { readerSize } from "./layout.ts"

interface ReaderSurface {
	session: ReaderSession<ReadingDocument>
	selection(): ReadingDocument | undefined | (() => Promise<ReadingDocument>)
	continuation(): ReadingDocument | undefined | Promise<ReadingDocument | undefined>
	extend?(): ReadingDocument | undefined | Promise<ReadingDocument | undefined>
	replaced(): void
	close(): void
	resize(size: ReturnType<typeof readerSize>): void
	highlight(start: number, end: number): void | Promise<void>
}

/** One command contract and scope-replacement rule for web pages and PDF pages. */
export function createReaderDispatcher(surface: ReaderSurface): (message: unknown) => ReturnType<ReaderHost> {
	let extending: { source: ReadingDocument; result: Promise<ReaderResponse> } | undefined
	return async (message) => {
		if (!isReaderRequest(message)) return { error: "Invalid reading request." }
		const session = surface.session
		if (!session.id || message.session !== session.id) return { error: "This reading session has ended." }
		try {
			switch (message.command) {
				case "document":
					if (!session.source) throw new Error("This reading session has no text.")
					return { text: session.source.text, more: session.source.more ?? false }
				case "extend": {
					const source = session.source
					if (!source || message.offset !== source.text.length) throw new Error("The reading scope has changed.")
					if (extending?.source === source) return await extending.result
					if (!source.more) return { text: null, more: false }
					const revision = session.revision
					const pending = {
						source,
						result: (async (): Promise<ReaderResponse> => {
							const next = await surface.extend?.()
							if (!session.isCurrent(revision)) return { error: "This reading session has ended." }
							const more = next?.more ?? false
							session.replace({ ...concatDocuments(next ? [source, next] : [source]), more })
							return { text: next?.text ?? null, more }
						})(),
					}
					extending = pending
					try {
						return await pending.result
					} finally {
						if (extending === pending) extending = undefined
					}
				}
				case "selection":
				case "continue": {
					const captured = message.command === "selection" ? surface.selection() : surface.continuation()
					if (!captured) return { text: null }
					const revision = message.command === "selection" ? session.invalidate() : session.revision
					const next = await (typeof captured === "function" ? captured() : captured)
					if (!session.isCurrent(revision)) return { error: "This reading session has ended." }
					if (!next) return { text: null }
					session.replace(next)
					surface.replaced()
					return { text: next.text, more: next.more ?? false }
				}
				case "close":
					surface.close()
					break
				case "resize":
					surface.resize(readerSize(message.height, message.width))
					break
				case "highlight":
					await surface.highlight(message.start, message.end)
					break
			}
			return { ok: true }
		} catch (error) {
			return { error: error instanceof Error ? error.message : "This reading request could not be completed." }
		}
	}
}
