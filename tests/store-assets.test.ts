import { expect, test } from "bun:test"
import { join } from "node:path"

const dimensions: Array<[string, number, number]> = [
	["store/assets/icon-128.png", 128, 128],
	["store/assets/promo-small.png", 440, 280],
	["store/assets/promo-marquee.png", 1400, 560],
	["store/assets/reading-selection.png", 1280, 800],
	["store/assets/voices-english.png", 1280, 800],
	["store/assets/voices-czech.png", 1280, 800],
	...[16, 32, 48, 64, 96, 128].map((size): [string, number, number] => [`public/icons/icon-${size}.png`, size, size]),
]

test("store artwork and toolbar icons have the required PNG dimensions", async () => {
	for (const [path, width, height] of dimensions) {
		const bytes = await Bun.file(join(import.meta.dirname, "..", path)).arrayBuffer()
		const data = new DataView(bytes)
		expect(data.getUint32(0)).toBe(0x89_50_4e_47)
		expect(data.getUint32(16)).toBe(width)
		expect(data.getUint32(20)).toBe(height)
	}
})
