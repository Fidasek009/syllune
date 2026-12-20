import { firefoxMetadata } from "@@/tools/publish/firefox-metadata"
import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const metadataFiles = ["store/listing.md", "NOTICE.md", "LICENSE", "vendor/espeak-ng/licenses/COPYING"]

async function withFixture(run: (root: string) => Promise<void>, listing?: string) {
	const root = await mkdtemp(join(tmpdir(), "firefox-metadata-test-"))
	try {
		for (const file of metadataFiles) await Bun.write(join(root, file), Bun.file(file))
		if (listing !== undefined) await Bun.write(join(root, "store/listing.md"), listing)
		await run(root)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

test("AMO metadata is built from the store listing sections", async () => {
	await withFixture(async (root) => {
		const metadata = await firefoxMetadata("0.1.0", root)
		expect(metadata.name).toEqual({ "en-US": "Syllune: Offline Text to Speech" })
		expect(metadata.default_locale).toBe("en-US")
		expect(metadata.summary["en-US"].length).toBeLessThanOrEqual(250)
		expect(metadata.description["en-US"]).toContain("Natural-sounding voices. On your computer.")
		expect(metadata.homepage).toEqual({ "en-US": "https://github.com/Fidasek009/syllune" })
		expect(metadata.support_url).toEqual({ "en-US": "https://github.com/Fidasek009/syllune/issues" })
		expect(metadata.categories).toEqual({ firefox: ["other"] })
		expect(metadata.requires_payment).toBe(false)
	})
})

test("version metadata carries compatibility, custom license, reviewer notes and release notes", async () => {
	await withFixture(async (root) => {
		const metadata = await firefoxMetadata("0.1.0", root)
		expect(metadata.version.compatibility).toEqual(["firefox"])
		expect(metadata.version.custom_license.name).toEqual({
			"en-US": "MIT source; GPL-3.0-or-later combined distribution",
		})
		for (const file of ["NOTICE.md", "LICENSE", "vendor/espeak-ng/licenses/COPYING"])
			expect(metadata.version.custom_license.text["en-US"]).toContain(await Bun.file(file).text())
		expect(metadata.version.approval_notes).toContain("Download a supported English or Czech voice model.")
		expect(metadata.version.approval_notes).toContain(
			"https://github.com/Fidasek009/syllune/blob/v0.1.0/SOURCE_CODE_REVIEW.md",
		)
		expect(metadata.version.release_notes).toEqual({
			"en-US": "Syllune 0.1.0. Changes and source: https://github.com/Fidasek009/syllune/releases/tag/v0.1.0",
		})
		expect(JSON.stringify(metadata)).not.toContain('"license":"MIT"')
	})
})

test("an over-length AMO summary fails before submission", async () => {
	const listing = (await Bun.file(join(import.meta.dirname, "..", "store/listing.md")).text()).replace(
		/^Natural-sounding voices.*$/m,
		"x".repeat(251),
	)
	await withFixture(async (root) => {
		await expect(firefoxMetadata("0.1.0", root)).rejects.toThrow("AMO summary exceeds 250 characters")
	}, listing)
})

test("a missing store listing section fails", async () => {
	await withFixture(async (root) => {
		await expect(firefoxMetadata("0.1.0", root)).rejects.toThrow("Missing store listing section: Short description")
	}, "# Store submission copy\n")
})

test("a malformed version fails", async () => {
	await withFixture(async (root) => {
		await expect(firefoxMetadata("0.1", root)).rejects.toThrow("Expected stable semantic version X.Y.Z")
	})
})
