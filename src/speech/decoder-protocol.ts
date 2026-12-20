/** Speech worker to vocoder worker contract, validated on both sides. */

export type DecoderRequest =
	| { id: number; type: "load"; model: ArrayBuffer }
	| { id: number; type: "decode"; latent: Float32Array<ArrayBuffer>; dims: [number, number, number] }

export type DecoderResponse =
	| { id: number; ok: true; type: "load"; loadMs: number }
	| { id: number; ok: true; type: "decode"; pcm: Float32Array<ArrayBuffer> }
	| { id: number; ok: false; error: string }

function isFloat32Array(value: unknown): value is Float32Array {
	return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Float32Array]"
}

function isDims(value: unknown): value is [number, number, number] {
	return Array.isArray(value) && value.length === 3 && value.every((dim) => Number.isSafeInteger(dim) && dim > 0)
}

export function isDecoderRequest(value: unknown): value is DecoderRequest {
	if (value == null || typeof value !== "object" || !("id" in value) || !Number.isSafeInteger(value.id)) return false
	if (!("type" in value)) return false
	if (value.type === "load")
		return "model" in value && Object.prototype.toString.call(value.model) === "[object ArrayBuffer]"
	if (value.type !== "decode" || !("dims" in value)) return false
	const dims = value.dims
	if (!isDims(dims)) return false
	return "latent" in value && isFloat32Array(value.latent) && value.latent.length === dims[0] * dims[1] * dims[2]
}

export function isDecoderResponse(value: unknown): value is DecoderResponse {
	if (value == null || typeof value !== "object" || !("id" in value) || !Number.isSafeInteger(value.id)) return false
	if (!("ok" in value)) return false
	if (value.ok === false) return "error" in value && typeof value.error === "string"
	if (!("type" in value)) return false
	if (value.type === "load") return "loadMs" in value && typeof value.loadMs === "number" && value.loadMs >= 0
	return (
		value.type === "decode" &&
		"pcm" in value &&
		ArrayBuffer.isView(value.pcm) &&
		Object.prototype.toString.call(value.pcm) === "[object Float32Array]"
	)
}
