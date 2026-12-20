import { assertLicenseMaterials, inspectLicenseMaterials } from "@@/tools/license-materials"
import { expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

type Provenance = { espeakNg: { archive: string } }
type PackageJson = { dependencies: Record<string, string> }
type RemoteSources = { preservedRecipes: Array<{ path: string }> }

async function withMaterials(check: (directory: string) => Promise<void>) {
	const directory = await mkdtemp(join(tmpdir(), "license-materials-test-"))
	try {
		for (const path of ["LICENSE", "NOTICE.md", "public/notices.html", "package.json", "vendor"])
			await cp(path, join(directory, path), { recursive: true })
		await check(directory)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

test("license notices and pinned source materials are supplied", async () => {
	expect(await inspectLicenseMaterials()).toEqual([])
	await expect(assertLicenseMaterials()).resolves.toBeUndefined()
})

test("ordinary application edits need no licensing approval refresh", async () => {
	await withMaterials(async (directory) => {
		await Bun.write(join(directory, "src/speech/catalog.ts"), "// ordinary application edit\n")
		await Bun.write(join(directory, "bun.lock"), "unrelated development-tool change")
		await expect(assertLicenseMaterials(directory)).resolves.toBeUndefined()
	})
})

test("missing notices, corrupt sources and changed runtime versions fail with actionable errors", async () => {
	await withMaterials(async (directory) => {
		await Bun.file(join(directory, "NOTICE.md")).delete()
		const provenance = (await Bun.file(join(directory, "vendor/source/provenance.json")).json()) as Provenance
		await Bun.write(join(directory, `vendor/source/${provenance.espeakNg.archive}`), "corrupted archive")
		const pkg = (await Bun.file(join(directory, "package.json")).json()) as PackageJson
		pkg.dependencies["onnxruntime-web"] = "0.0.1"
		await Bun.write(join(directory, "package.json"), JSON.stringify(pkg))
		const errors = await inspectLicenseMaterials(directory)
		expect(errors).toContain("Missing license/source material: NOTICE.md")
		expect(errors).toContain(`Source checksum mismatch: vendor/source/${provenance.espeakNg.archive}`)
		expect(errors).toContain("Update source materials for onnxruntime-web: dependency and provenance versions differ")
		await expect(assertLicenseMaterials(directory)).rejects.toThrow("License/source materials check failed")
	})
})

// CI and release workflows run this test file as the license gate before any store submission.
test("missing LICENSE fails the materials check", async () => {
	await withMaterials(async (directory) => {
		await Bun.file(join(directory, "LICENSE")).delete()
		const errors = await inspectLicenseMaterials(directory)
		expect(errors).toContain("Missing license/source material: LICENSE")
		await expect(assertLicenseMaterials(directory)).rejects.toThrow("License/source materials check failed")
	})
})

// CI and release workflows run this test file as the license gate before any store submission.
test("standalone live publishers reject missing license materials before invoking publishing tools", async () => {
	await withMaterials(async (directory) => {
		await Bun.file(join(directory, "LICENSE")).delete()
		const repoRoot = join(import.meta.dirname, "..")
		const cases = [
			{
				name: "submit-chrome",
				script: join(repoRoot, "tools/publish/submit-chrome.ts"),
				args: [] as Array<string>,
				env: { BUILD_VERSION: "0.1.0", DRY_RUN: "false" },
			},
			{
				name: "github-release",
				script: join(repoRoot, "tools/release/github-release.ts"),
				args: [] as Array<string>,
				env: { RELEASE_TAG: "v0.1.0" },
			},
			{
				name: "firefox-publishing",
				script: join(repoRoot, "tools/publish/firefox-publishing.ts"),
				args: ["--publish", join(directory, "amo-metadata.json")],
				env: {
					FIREFOX_EXTENSION_ID: "read-aloud@example.invalid",
					FIREFOX_JWT_ISSUER: "issuer",
					FIREFOX_JWT_SECRET: "secret",
				},
			},
		]
		for (const { script, args, env: extra } of cases) {
			const env: Record<string, string> = {}
			for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
			delete env.RELEASE_VERSION
			env.GITHUB_REF_TYPE = "tag"
			env.GITHUB_REF_NAME = "v0.1.0"
			Object.assign(env, extra)
			const child = Bun.spawn([process.execPath, script, ...args], {
				cwd: directory,
				env,
				stdout: "pipe",
				stderr: "pipe",
			})
			const stderr = await new Response(child.stderr).text()
			expect(await child.exited).not.toBe(0)
			expect(stderr).toContain("License/source materials check failed")
			expect(stderr).toContain("LICENSE")
		}
	})
})

test("missing supplier build recipes fail the materials check", async () => {
	await withMaterials(async (directory) => {
		const sources = (await Bun.file(join(directory, "vendor/source/remote-sources.json")).json()) as RemoteSources
		const recipe = sources.preservedRecipes[0]
		if (!recipe) throw new Error("Expected a preserved recipe")
		await Bun.file(join(directory, recipe.path)).delete()
		expect(await inspectLicenseMaterials(directory)).toContain(`Missing license/source material: ${recipe.path}`)
	})
})
