import { buildVersion } from "@@/build/release-version"
import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function listFiles(directory: string) {
	return Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: directory, onlyFiles: true, dot: true })).then((paths) =>
		paths.toSorted(),
	)
}

const root = join(import.meta.dirname, "..")
const version = buildVersion()
const targetBrowser = process.env.TARGET_BROWSER

async function builtFirefox(): Promise<boolean> {
	return (
		(await Bun.file(join(root, ".output", `read-aloud-${version}-firefox.zip`)).exists()) &&
		(await Bun.file(join(root, ".output", `read-aloud-${version}-sources.zip`)).exists())
	)
}

// In the CI package job TARGET_BROWSER names the browser this leg built, so that test runs and fails when its output is missing instead of skipping.
test.if(targetBrowser === "firefox" || (await builtFirefox()))(
	"reviewer sources rebuild byte-for-byte",
	async () => {
		// Keep source and extracted trees apart. One shared tree would hide rebuild differences.
		const original = join(root, `.output/read-aloud-${version}-firefox.zip`)
		const sources = join(root, `.output/read-aloud-${version}-sources.zip`)
		const manifestFile = (await new Bun.Archive(Bun.file(original), { format: "zip" }).files("manifest.json")).get(
			"manifest.json",
		)
		if (!manifestFile) throw new Error("Original Firefox package manifest lacks version or permanent ID")
		const manifestJson: unknown = JSON.parse(await manifestFile.text())
		const settings: unknown = isRecord(manifestJson) ? manifestJson["browser_specific_settings"] : undefined
		const gecko: unknown = isRecord(settings) ? settings["gecko"] : undefined
		const manifestVersion: unknown = isRecord(manifestJson) ? manifestJson["version"] : undefined
		const firefoxId: unknown = isRecord(gecko) ? gecko["id"] : undefined
		if (
			typeof manifestVersion !== "string" ||
			manifestVersion === "" ||
			typeof firefoxId !== "string" ||
			firefoxId === ""
		)
			throw new Error("Original Firefox package manifest lacks version or permanent ID")
		const temp = await mkdtemp(join(tmpdir(), "read-aloud-review-"))
		const source = join(temp, "source")
		const extracted = join(temp, "original")
		try {
			await new Bun.Archive(Bun.file(sources), { format: "zip" }).extract(source)
			await new Bun.Archive(Bun.file(original), { format: "zip" }).extract(extracted)
			const env: Record<string, string> = {}
			for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
			delete env.GITHUB_REF_TYPE
			delete env.GITHUB_REF_NAME
			env.RELEASE_VERSION = manifestVersion
			env.BUN_INSTALL_CACHE_DIR = join(temp, "bun-cache")
			env.FIREFOX_EXTENSION_ID = firefoxId
			for (const args of [
				["install", "--frozen-lockfile"],
				["run", "zip:firefox"],
			] as const) {
				const child = Bun.spawn([process.execPath, ...args], { cwd: source, env, stdout: "inherit", stderr: "inherit" })
				if ((await child.exited) !== 0) throw new Error(`Reviewer rebuild failed: bun ${args.join(" ")}`)
			}
			const rebuilt = join(source, ".output/firefox-mv3")
			const expected = await listFiles(extracted)
			const actual = await listFiles(rebuilt)
			if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error("Reviewer rebuild file list differs")
			const differences: Array<string> = []
			for (const file of expected) {
				const left = new Bun.CryptoHasher("sha256")
					.update(await Bun.file(join(extracted, file)).arrayBuffer())
					.digest("hex")
				const right = new Bun.CryptoHasher("sha256")
					.update(await Bun.file(join(rebuilt, file)).arrayBuffer())
					.digest("hex")
				if (left !== right) differences.push(file)
			}
			if (differences.length) throw new Error(`Reviewer rebuild bytes differ: ${differences.join(", ")}`)
			expect(differences).toEqual([])
			console.log(
				`Reviewer rebuild matches all ${expected.length} packaged files byte-for-byte (ZIP metadata excluded).`,
			)
		} finally {
			await rm(temp, { recursive: true, force: true })
		}
	},
	600_000,
)
