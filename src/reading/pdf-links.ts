export type PdfRect = readonly [number, number, number, number]

export type PdfLinkAnnotation = {
	rect: PdfRect
	quadPoints?: unknown
	overlaidText?: unknown
	url?: string
	dest?: unknown
}

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"])

export function isPdfLinkAnnotation(value: unknown): value is PdfLinkAnnotation {
	if (typeof value !== "object" || value == null) return false
	if (!("subtype" in value) || !("rect" in value)) return false
	if (value.subtype !== "Link" || ("hidden" in value && value.hidden === true)) return false
	const rect = value.rect
	if (!Array.isArray(rect) || rect.length !== 4 || !rect.every((entry) => Number.isFinite(entry))) return false
	if ("url" in value && typeof value.url === "string") return true
	if (!("dest" in value)) return false
	return typeof value.dest === "string" || (Array.isArray(value.dest) && value.dest.length > 0)
}

export function externalLinkTarget(value: string): URL | undefined {
	try {
		const url = new URL(value)
		return EXTERNAL_PROTOCOLS.has(url.protocol) ? url : undefined
	} catch {
		return undefined
	}
}

function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

// PDF.js normalizes each quad to [minX, maxY, maxX, maxY, minX, minY, maxX, minY].
function isArrayLike(value: unknown): value is ArrayLike<unknown> {
	return Array.isArray(value) || ArrayBuffer.isView(value)
}

function quadRects(value: unknown): Array<PdfRect> | undefined {
	if (!isArrayLike(value)) return undefined
	const points = value
	if (points.length === 0 || points.length % 8 !== 0) return undefined
	const rects: Array<PdfRect> = []
	for (let index = 0; index < points.length; index += 8) {
		const left = finite(points[index + 4])
		const bottom = finite(points[index + 5])
		const right = finite(points[index + 2])
		const top = finite(points[index + 3])
		if (left === undefined || bottom === undefined || right === undefined || top === undefined) return undefined
		rects.push([left, bottom, right, top])
	}
	return rects
}

// One hotspot per quad, so wrapped links don't cover inter-line gaps.
export function linkRects(link: PdfLinkAnnotation): ReadonlyArray<PdfRect> {
	return quadRects(link.quadPoints) ?? [link.rect]
}

function destinationMode(dest: ReadonlyArray<unknown>): unknown {
	const mode = dest[1]
	return typeof mode === "object" && mode != null && "name" in mode ? mode.name : undefined
}

export function destinationTop(dest: ReadonlyArray<unknown>): number | undefined {
	switch (destinationMode(dest)) {
		case "XYZ":
			return finite(dest[3])
		case "FitH":
		case "FitBH":
			return finite(dest[2])
		// FitR stores left, bottom, right, and top in that order, so dest[5] holds the top edge.
		case "FitR":
			return finite(dest[5])
		default:
			return undefined
	}
}
