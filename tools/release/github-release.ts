import { assertLicenseMaterials } from "@@/tools/license-materials"
import { versionFromTag } from "@@/tools/release/release-version"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

type Result = {
	exitCode: number
	stdout: string
}
type Run = (args: Array<string>) => Promise<Result>
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseReleaseView(json: string): { isDraft: boolean; assets: Array<{ name: string }> } {
	let parsed: unknown
	try {
		parsed = JSON.parse(json)
	} catch {
		throw new Error("Unexpected GitHub release view output")
	}
	if (!isRecord(parsed)) throw new Error("Unexpected GitHub release view output")
	const isDraft: unknown = parsed["isDraft"]
	const assets: unknown = parsed["assets"]
	if (typeof isDraft !== "boolean" || !Array.isArray(assets)) throw new Error("Unexpected GitHub release view output")
	const names: Array<{ name: string }> = []
	for (const asset of assets) {
		if (!isRecord(asset) || typeof asset["name"] !== "string") throw new Error("Unexpected GitHub release view output")
		names.push({ name: asset["name"] })
	}
	return { isDraft, assets: names }
}

const runGh: Run = async (args) => {
	const child = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "inherit" })
	const stdout = await new Response(child.stdout).text()
	return { exitCode: await child.exited, stdout }
}

export async function publishRelease(tag: string, files: Array<string>, run: Run = runGh) {
	async function checked(args: Array<string>) {
		const result = await run(args)
		if (result.exitCode !== 0) throw new Error(`GitHub release command failed: ${args.slice(0, 2).join(" ")}`)
		return result.stdout
	}
	const view = await run(["release", "view", tag, "--json", "isDraft,assets"])
	let json = view.exitCode === 0 ? view.stdout : ""
	if (!json) {
		// Notes generation happens before assets/publication. A failed creation is safe to retry.
		await checked(["release", "create", tag, "--draft", "--verify-tag", "--generate-notes"])
		json = await checked(["release", "view", tag, "--json", "isDraft,assets"])
	}
	const release = parseReleaseView(json)
	if (release.isDraft) {
		await checked(["release", "upload", tag, ...files, "--clobber"])
		await checked(["release", "edit", tag, "--draft=false", "--latest"])
		return
	}
	// Prior publish may have succeeded despite a lost response; verify bytes, never overwrite.
	const temp = await mkdtemp(join(tmpdir(), "read-aloud-release-"))
	try {
		for (const file of files) {
			const name = basename(file)
			if (!release.assets.some((asset) => asset.name === name)) {
				await checked(["release", "upload", tag, file])
				continue
			}
			await checked(["release", "download", tag, "--pattern", name, "--dir", temp])
			const downloaded = await Bun.file(join(temp, name)).arrayBuffer()
			const expected = await Bun.file(file).arrayBuffer()
			if (!Buffer.from(downloaded).equals(Buffer.from(expected))) throw new Error(`Published asset differs: ${name}`)
		}
	} finally {
		await rm(temp, { recursive: true, force: true })
	}
}

if (import.meta.main) {
	await assertLicenseMaterials()
	const tag = process.env.RELEASE_TAG
	if (!tag) throw new Error("RELEASE_TAG is required")
	const version = versionFromTag(tag)
	const artifactsDir = join(import.meta.dir, "..", "..", "artifacts")
	const zips = (await Array.fromAsync(new Bun.Glob("*.zip").scan({ cwd: artifactsDir })))
		.toSorted()
		.map((file) => join(artifactsDir, file))
	const expected = ["chrome", "firefox", "sources", "store-assets"]
		.map((kind) => join(artifactsDir, `read-aloud-${version}-${kind}.zip`))
		.toSorted()
	if (JSON.stringify(zips) !== JSON.stringify(expected))
		throw new Error("Release artifacts do not match the tag version")
	const sums = await Promise.all(
		zips.map(
			async (file) =>
				`${new Bun.CryptoHasher("sha256").update(await Bun.file(file).arrayBuffer()).digest("hex")}  ${basename(file)}`,
		),
	)
	const sumsPath = join(artifactsDir, "SHA256SUMS")
	await Bun.write(sumsPath, `${sums.join("\n")}\n`)
	await publishRelease(tag, [...zips, sumsPath])
}
