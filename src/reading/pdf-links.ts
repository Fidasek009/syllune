export type PdfRect = readonly [number, number, number, number]

/** A PDF.js link annotation reduced to the fields the reader acts on. */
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

/** Accept only absolute external addresses the browser can open safely. */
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

/** One hotspot per quadrilateral so wrapped links do not cover the gaps between lines. */
export function linkRects(link: PdfLinkAnnotation): ReadonlyArray<PdfRect> {
	return quadRects(link.quadPoints) ?? [link.rect]
}

function destinationMode(dest: ReadonlyArray<unknown>): unknown {
	const mode = dest[1]
	return typeof mode === "object" && mode != null && "name" in mode ? mode.name : undefined
}

/** PDF user-space y of the view top, or undefined when the destination page starts at the top. */
export function destinationTop(dest: ReadonlyArray<unknown>): number | undefined {
	switch (destinationMode(dest)) {
		case "XYZ":
			return finite(dest[3])
		case "FitH":
		case "FitBH":
			return finite(dest[2])
		// FitR carries [left, bottom, right, top]; anchor the visible rectangle's top edge.
		case "FitR":
			return finite(dest[5])
		default:
			return undefined
	}
}
