import { expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// CI gate: workflows run this test file before publication, so the check lives here instead of in publishers.
const requiredFiles = [
	"LICENSE",
	"NOTICE.md",
	"public/notices.html",
	"vendor/source/README.md",
	"vendor/source/SOURCE-ACCESS.md",
	"vendor/espeak-ng/licenses/COPYING",
	"vendor/espeak-ng/licenses/COPYING.APACHE",
	"vendor/espeak-ng/licenses/COPYING.BSD2",
	"vendor/espeak-ng/licenses/COPYING.UCD",
	"vendor/espeak-ng/licenses/FILE-NOTICES.txt",
	"vendor/wxt/LICENSE",
	"vendor/onnxruntime/LICENSE",
	"vendor/onnxruntime/ThirdPartyNotices.txt",
	"vendor/onnx/LICENSE",
	"vendor/emscripten/LICENSE",
	"vendor/emscripten/musl-COPYRIGHT",
	"vendor/emscripten/libcxx-LICENSE",
	"vendor/emscripten/libcxxabi-LICENSE",
]

// This check confirms that the deliverable files exist. It does not certify rights. See docs/licensing.md.
async function inspectLicenseMaterials(root = process.cwd()): Promise<Array<string>> {
	const errors: Array<string> = []
	async function checkFile(path: string, sha256?: string) {
		if (path.startsWith("/") || path.split(/[\\/]/).includes("..")) throw new Error("Invalid source path")
		const file = Bun.file(join(root, path))
		if (!(await file.exists()) || file.size === 0) {
			errors.push(`Missing license/source material: ${path}`)
			return
		}
		if (
			sha256 !== undefined &&
			sha256 !== "" &&
			new Bun.CryptoHasher("sha256").update(await file.arrayBuffer()).digest("hex") !== sha256
		)
			errors.push(`Source checksum mismatch: ${path}`)
	}
	for (const path of requiredFiles) await checkFile(path)
	// Bun parses JSON without a known shape. The checks below validate each field used.
	const provenance = (await Bun.file(join(root, "vendor/source/provenance.json")).json()) as Record<
		string,
		{ version?: string; archive?: string; sha256?: string } | undefined
	>
	const pkg = (await Bun.file(join(root, "package.json")).json()) as {
		dependencies?: Record<string, string>
		devDependencies?: Record<string, string>
	}
	for (const [id, name] of [
		["spellophone", "@spelling-creator/spellophone"],
		["espeakNg", null],
		["wxt", "wxt"],
		["onnxRuntime", "onnxruntime-web"],
		["pdfJs", "pdfjs-dist"],
	] as const) {
		const source = provenance[id]
		if (source?.version === undefined || source.version === "") throw new Error(`Missing source provenance: ${id}`)
		if (name !== null && (pkg.dependencies?.[name] ?? pkg.devDependencies?.[name]) !== source.version)
			errors.push(`Update source materials for ${name}: dependency and provenance versions differ`)
		if (id === "spellophone" || id === "espeakNg" || id === "wxt") {
			if (!/^[a-z0-9-]+\.tar\.gz$/.test(source.archive ?? "") || !/^[a-f0-9]{64}$/.test(source.sha256 ?? ""))
				throw new Error(`Invalid source archive provenance: ${id}`)
			await checkFile(`vendor/source/${source.archive ?? ""}`, source.sha256)
		}
	}
	const sources = (await Bun.file(join(root, "vendor/source/remote-sources.json")).json()) as {
		preservedRecipes?: Array<{ path?: string; sha256?: string }>
	}
	if (!Array.isArray(sources.preservedRecipes) || sources.preservedRecipes.length === 0)
		throw new Error("Missing supplier build recipes")
	for (const recipe of sources.preservedRecipes) {
		if (
			recipe.path === undefined ||
			!recipe.path.startsWith("vendor/source/recipes/") ||
			!/^[a-f0-9]{64}$/.test(recipe.sha256 ?? "")
		)
			throw new Error("Invalid supplier build recipe")
		await checkFile(recipe.path, recipe.sha256)
	}
	return errors
}

async function assertLicenseMaterials(root = process.cwd()) {
	const errors = await inspectLicenseMaterials(root)
	if (errors.length) throw new Error(`License/source materials check failed:\n${errors.join("\n")}`)
}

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

test("missing LICENSE fails the materials check", async () => {
	await withMaterials(async (directory) => {
		await Bun.file(join(directory, "LICENSE")).delete()
		const errors = await inspectLicenseMaterials(directory)
		expect(errors).toContain("Missing license/source material: LICENSE")
		await expect(assertLicenseMaterials(directory)).rejects.toThrow("License/source materials check failed")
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
