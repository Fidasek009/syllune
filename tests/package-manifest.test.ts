import { buildVersion } from "@@/tools/release/release-version"
import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"

type Browser = "chrome" | "firefox"
type Manifest = {
	manifest_version?: number
	version?: string
	browser_specific_settings?: { gecko?: { id?: string } }
}

const audioPattern = /\.(wav|mp3|ogg|opus|m4a|webm)$/i

async function zipEntries(path: string): Promise<Map<string, File>> {
	return new Bun.Archive(Bun.file(path), { format: "zip" }).files()
}

async function writeZip(path: string, files: Record<string, string>): Promise<void> {
	await Bun.write(path, new Bun.Archive(files, { format: "zip" }))
}

async function entryText(entries: Map<string, File>, path: string): Promise<string> {
	const file = entries.get(path)
	if (!file) throw new Error(`Package is missing ${path}`)
	return file.text()
}

async function validatePackage(
	root: string,
	browser: Browser,
	version: string,
	firefoxExtensionId: string,
): Promise<void> {
	// Bun parses JSON without a known shape. The checks below use only these fields.
	const manifest = (await Bun.file(join(root, ".output", `${browser}-mv3`, "manifest.json")).json()) as Manifest
	if (manifest.manifest_version !== 3 || manifest.version !== version) throw new Error("Manifest/version mismatch")
	if (
		browser === "firefox" &&
		firefoxExtensionId !== "" &&
		manifest.browser_specific_settings?.gecko?.id !== firefoxExtensionId
	)
		throw new Error("Firefox identity mismatch")
	const entries = await zipEntries(join(root, ".output", `read-aloud-${version}-${browser}.zip`))
	const names = [...entries.keys()]
	if (names.some((file) => audioPattern.test(file)))
		throw new Error("Voice preview audio must not be bundled in the extension")
	const manifests = names.filter((file) => /(^|\/)manifest\.json$/i.test(file))
	if (manifests.length !== 1 || manifests[0] !== "manifest.json")
		throw new Error(`Package must have exactly one root manifest.json; found: ${manifests.join(", ")}`)
	const packaged: unknown = JSON.parse(await entryText(entries, "manifest.json"))
	if (!isDeepStrictEqual(packaged, manifest)) throw new Error("ZIP manifest differs from build")
	const notices = await entryText(entries, "notices.html")
	for (const [, path] of notices.matchAll(/href="([^"#:]+)"/g)) {
		if (path === undefined || path === "" || path.startsWith("/") || path.split("/").includes(".."))
			throw new Error("Invalid local license link")
		const linked = entries.get(path)
		if (!linked) throw new Error(`Package is missing linked license text: ${path}`)
		if (!(await linked.text()).trim()) throw new Error(`Empty packaged license text: ${path}`)
	}
	if (browser === "firefox") {
		const files = [...(await zipEntries(join(root, ".output", `read-aloud-${version}-sources.zip`))).keys()]
		for (const required of [
			"package.json",
			"bun.lock",
			"bunfig.toml",
			"SOURCE_CODE_REVIEW.md",
			"build/prepare-runtime.ts",
			"voice-previews/texts.json",
		])
			if (!files.includes(required)) throw new Error(`Reviewer sources missing ${required}`)
		if (files.some((file) => /(^|\/)(\.env[^/]*|node_modules|\.cache|\.git|\.output)(\/|$)/.test(file)))
			throw new Error("Reviewer archive contains private or generated files")
		if (files.some((file) => /^voice-previews\/.*\.(wav|mp3|ogg|opus|m4a|webm)$/i.test(file)))
			throw new Error("Preview recordings belong outside the reviewer source archive")
	}
}

test("package validation rejects nested manifests, missing notices and bundled preview audio in actual ZIPs", async () => {
	const directory = await mkdtemp(join(tmpdir(), "read-aloud-package-test-"))
	const manifest = JSON.stringify({ manifest_version: 3, version: "0.0.0" })
	const zip = join(directory, ".output/read-aloud-0.0.0-chrome.zip")
	const license = "runtime/licenses/read-aloud-MIT.txt"
	const inventory = "runtime/espeak-ng-data/data-index.json"
	try {
		await Bun.write(join(directory, ".output/chrome-mv3/manifest.json"), manifest)
		await writeZip(zip, { "manifest.json": manifest, "runtime/espeak-ng-data/manifest.json": "{}" })
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow(
			"Package must have exactly one root manifest.json",
		)
		await writeZip(zip, { "manifest.json": manifest, [inventory]: "{}" })
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow("Package is missing notices.html")
		const notices = `<a href="${license}">MIT</a><a href="https://example.invalid/source">Source</a>`
		await writeZip(zip, { "manifest.json": manifest, [inventory]: "{}", "notices.html": notices })
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow(
			`Package is missing linked license text: ${license}`,
		)
		await writeZip(zip, { "manifest.json": manifest, [inventory]: "{}", "notices.html": notices, [license]: "" })
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow(
			`Empty packaged license text: ${license}`,
		)
		const licenseText = await Bun.file(join(import.meta.dirname, "..", "LICENSE")).text()
		await writeZip(zip, {
			"manifest.json": JSON.stringify({ manifest_version: 3, version: "0.0.0", extra: true }),
			[inventory]: "{}",
			"notices.html": notices,
			[license]: licenseText,
		})
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow("ZIP manifest differs from build")
		await writeZip(zip, {
			"manifest.json": manifest,
			[inventory]: "{}",
			"notices.html": notices,
			[license]: licenseText,
		})
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).resolves.toBeUndefined()
		await writeZip(zip, {
			"manifest.json": manifest,
			[inventory]: "{}",
			"notices.html": notices,
			[license]: licenseText,
			"preview.wav": "unexpected bundled audio",
		})
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow(
			"Voice preview audio must not be bundled",
		)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test("package validation rejects a manifest whose version differs from the build version", async () => {
	const directory = await mkdtemp(join(tmpdir(), "read-aloud-package-test-"))
	try {
		await Bun.write(
			join(directory, ".output/chrome-mv3/manifest.json"),
			JSON.stringify({ manifest_version: 3, version: "9.9.9" }),
		)
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow("Manifest/version mismatch")
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test("package validation rejects a corrupt ZIP archive", async () => {
	const directory = await mkdtemp(join(tmpdir(), "read-aloud-package-test-"))
	try {
		await Bun.write(
			join(directory, ".output/chrome-mv3/manifest.json"),
			JSON.stringify({ manifest_version: 3, version: "0.0.0" }),
		)
		await Bun.write(join(directory, ".output/read-aloud-0.0.0-chrome.zip"), "not a zip archive")
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow()
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test("package validation rejects a corrupt CRC on an entry it never reads", async () => {
	const directory = await mkdtemp(join(tmpdir(), "read-aloud-package-test-"))
	const manifest = JSON.stringify({ manifest_version: 3, version: "0.0.0" })
	const zip = join(directory, ".output/read-aloud-0.0.0-chrome.zip")
	const license = "runtime/licenses/read-aloud-MIT.txt"
	const inventory = "runtime/espeak-ng-data/data-index.json"
	try {
		await Bun.write(join(directory, ".output/chrome-mv3/manifest.json"), manifest)
		const licenseText = await Bun.file(join(import.meta.dirname, "..", "LICENSE")).text()
		await writeZip(zip, {
			"manifest.json": manifest,
			[inventory]: "{}",
			"notices.html": `<a href="${license}">MIT</a>`,
			[license]: licenseText,
		})
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).resolves.toBeUndefined()
		// The validator never reads the inventory payload, but Bun Archive.files() rejects a corrupt entry CRC.
		const bytes = new Uint8Array(await Bun.file(zip).arrayBuffer())
		const name = new TextEncoder().encode(inventory)
		let at = bytes.length - name.length
		while (at > 0 && !name.every((byte, index) => bytes[at + index] === byte)) at--
		expect(at).toBeGreaterThan(30)
		bytes[at - 30] = ((bytes[at - 30] ?? 0) + 1) % 256
		await Bun.write(zip, bytes)
		await expect(validatePackage(directory, "chrome", "0.0.0", "")).rejects.toThrow()
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

test("firefox reviewer sources archive rejects missing, private and preview files", async () => {
	const directory = await mkdtemp(join(tmpdir(), "read-aloud-package-test-"))
	const firefoxId = "syllune@example.invalid"
	const manifest = JSON.stringify({
		manifest_version: 3,
		version: "0.0.0",
		browser_specific_settings: { gecko: { id: firefoxId } },
	})
	const sources = join(directory, ".output/read-aloud-0.0.0-sources.zip")
	const requiredFiles = [
		"package.json",
		"bun.lock",
		"bunfig.toml",
		"SOURCE_CODE_REVIEW.md",
		"build/prepare-runtime.ts",
		"voice-previews/texts.json",
	]
	try {
		await Bun.write(join(directory, ".output/firefox-mv3/manifest.json"), manifest)
		await writeZip(join(directory, ".output/read-aloud-0.0.0-firefox.zip"), {
			"manifest.json": manifest,
			"notices.html": '<a href="LICENSE">MIT</a>',
			LICENSE: "MIT text",
		})
		await expect(validatePackage(directory, "firefox", "0.0.0", "other@example.invalid")).rejects.toThrow(
			"Firefox identity mismatch",
		)
		await writeZip(sources, { "package.json": "{}" })
		await expect(validatePackage(directory, "firefox", "0.0.0", firefoxId)).rejects.toThrow(
			"Reviewer sources missing bun.lock",
		)
		const complete: Record<string, string> = {}
		for (const path of requiredFiles) complete[path] = "{}"
		await writeZip(sources, { ...complete, ".env": "secret" })
		await expect(validatePackage(directory, "firefox", "0.0.0", firefoxId)).rejects.toThrow(
			"Reviewer archive contains private or generated files",
		)
		await writeZip(sources, { ...complete, "voice-previews/preview.wav": "recording" })
		await expect(validatePackage(directory, "firefox", "0.0.0", firefoxId)).rejects.toThrow(
			"Preview recordings belong outside the reviewer source archive",
		)
		await writeZip(sources, complete)
		await expect(validatePackage(directory, "firefox", "0.0.0", firefoxId)).resolves.toBeUndefined()
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
})

const root = join(import.meta.dirname, "..")
const builtVersion = buildVersion()
const targetBrowser = process.env.TARGET_BROWSER

async function built(browser: Browser): Promise<boolean> {
	return (
		(await Bun.file(join(root, ".output", `${browser}-mv3`, "manifest.json")).exists()) &&
		(await Bun.file(join(root, ".output", `read-aloud-${builtVersion}-${browser}.zip`)).exists())
	)
}

// In the CI package job TARGET_BROWSER names the browser this leg built, so that test runs and fails when its output is missing instead of skipping.
test.if(targetBrowser === "chrome" || (await built("chrome")))("built chrome package is valid", async () => {
	await expect(validatePackage(root, "chrome", builtVersion, "")).resolves.toBeUndefined()
})

test.if(targetBrowser === "firefox" || (await built("firefox")))("built firefox package is valid", async () => {
	await expect(
		validatePackage(root, "firefox", builtVersion, process.env.FIREFOX_EXTENSION_ID ?? ""),
	).resolves.toBeUndefined()
})
