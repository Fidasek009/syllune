import { productName } from "@/extension/brand.ts"

export function bindMediaSession(
	session: MediaSession | undefined,
	actions: Pick<Record<MediaSessionAction, () => void>, "play" | "pause" | "previoustrack" | "nexttrack" | "stop">,
) {
	// Some runtimes have a media session but no MediaMetadata.
	if (session && typeof MediaMetadata !== "undefined") session.metadata = new MediaMetadata({ title: productName })
	const registered: Array<MediaSessionAction> = []
	const supported = ["play", "pause", "previoustrack", "nexttrack", "stop"] as const
	for (const action of supported) {
		try {
			session?.setActionHandler(action, actions[action])
			registered.push(action)
		} catch (error) {
			// Browsers may expose Media Session without supporting every action.
			if (!(error instanceof DOMException) || error.name !== "NotSupportedError") throw error
		}
	}
	return {
		update(state: MediaSessionPlaybackState) {
			if (session) session.playbackState = state
		},
		dispose() {
			if (!session) return
			for (const action of registered) session.setActionHandler(action, null)
			registered.length = 0
			session.playbackState = "none"
			session.metadata = null
		},
	}
}
