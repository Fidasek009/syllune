import { expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const tag = "v1.2.3"
const version = "1.2.3"
const artifactNames = [
	`read-aloud-${version}-chrome.zip`,
	`read-aloud-${version}-firefox.zip`,
	`read-aloud-${version}-sources.zip`,
	`read-aloud-${version}-store-assets.zip`,
	"SHA256SUMS",
]
const scriptPath = resolve(import.meta.dir, "../build/publish-release.sh")

const fakeGh = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_FAKE_LOG"
args="$*"
case "$2" in
view)
	if test "$GH_FAKE_EXISTS" != 1 && ! test -f "$GH_FAKE_CREATED"; then
		echo "release not found" >&2
		exit 1
	fi
	case "$args" in
	*isDraft*)
		if test -f "$GH_FAKE_CREATED"; then echo true; else echo "$GH_FAKE_DRAFT"; fi
		;;
	*assets*)
		for file in "$GH_FAKE_PUBLISHED_DIR"/*; do basename "$file"; done
		;;
	esac
	;;
create)
	touch "$GH_FAKE_CREATED"
	;;
download)
	pattern=""
	dir=""
	while test $# -gt 0; do
		case "$1" in
		--pattern) pattern="$2"; shift 2 ;;
		--dir) dir="$2"; shift 2 ;;
		*) shift ;;
		esac
	done
	cp "$GH_FAKE_PUBLISHED_DIR/$pattern" "$dir/$pattern"
	;;
upload|edit) ;;
*) exit 1 ;;
esac
`

type Published = { name: string; content?: string }

async function runPublish(input: { exists: boolean; published?: Array<Published> }) {
	const root = await mkdtemp(join(tmpdir(), "read-aloud-release-publish-"))
	try {
		const artifacts = join(root, "artifacts")
		const publishedDir = join(root, "published")
		const bin = join(root, "bin")
		for (const directory of [artifacts, publishedDir, bin]) await mkdir(directory, { recursive: true })
		for (const name of artifactNames) await Bun.write(join(artifacts, name), `artifact ${name}\n`)
		const published: Array<Published> = input.published ?? artifactNames.map((name) => ({ name }))
		for (const file of published)
			await Bun.write(join(publishedDir, file.name), file.content ?? `artifact ${file.name}\n`)
		const gh = join(bin, "gh")
		await Bun.write(gh, fakeGh)
		await chmod(gh, 0o755)
		const log = join(root, "gh-calls.log")
		await Bun.write(log, "")
		const env: Record<string, string> = {}
		for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
		env.PATH = `${bin}:${env.PATH ?? ""}`
		env.GH_TOKEN = "test-token"
		env.GH_REPO = "owner/repo"
		env.RELEASE_TAG = tag
		env.GH_FAKE_EXISTS = input.exists ? "1" : "0"
		env.GH_FAKE_DRAFT = "false"
		env.GH_FAKE_LOG = log
		env.GH_FAKE_CREATED = join(root, "created")
		env.GH_FAKE_PUBLISHED_DIR = publishedDir
		const child = Bun.spawn(["bash", scriptPath], { cwd: root, env, stdout: "pipe", stderr: "pipe" })
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		])
		const calls = (await Bun.file(log).text()).split("\n").filter(Boolean)
		return { code, stdout, stderr, calls }
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

const matchingPublished = (): Array<Published> => artifactNames.map((name) => ({ name }))

test("creates a draft, uploads all artifacts with --clobber, then publishes", async () => {
	const result = await runPublish({ exists: false })
	expect(result.code).toBe(0)
	const create = `release create ${tag} --draft --verify-tag --generate-notes`
	const uploads = result.calls.filter((call) => call.startsWith("release upload "))
	expect(uploads).toEqual([
		`release upload ${tag} ${artifactNames.map((name) => `artifacts/${name}`).join(" ")} --clobber`,
	])
	expect(result.calls.indexOf(create)).toBeGreaterThanOrEqual(0)
	expect(result.calls.indexOf(create)).toBeLessThan(result.calls.indexOf(uploads[0] ?? ""))
	expect(result.calls.indexOf(`release edit ${tag} --draft=false --latest`)).toBeGreaterThan(
		result.calls.indexOf(uploads[0] ?? ""),
	)
})

test("fails without uploads when a published asset differs", async () => {
	const published = matchingPublished()
	const first = published[0]
	if (first) first.content = "different\n"
	const result = await runPublish({ exists: true, published })
	expect(result.code).toBe(1)
	expect(result.stderr).toContain(`Published asset differs: ${artifactNames[0]}`)
	expect(result.calls.filter((call) => call.startsWith("release upload "))).toEqual([])
})

test("succeeds without uploads when every published asset matches", async () => {
	const result = await runPublish({ exists: true, published: matchingPublished() })
	expect(result.code).toBe(0)
	expect(result.calls.filter((call) => call.startsWith("release upload "))).toEqual([])
})

test("uploads only the missing asset from a published release, without --clobber", async () => {
	const missing = artifactNames[1] ?? ""
	const result = await runPublish({
		exists: true,
		published: matchingPublished().filter((file) => file.name !== missing),
	})
	expect(result.code).toBe(0)
	expect(result.calls.filter((call) => call.startsWith("release upload "))).toEqual([
		`release upload ${tag} artifacts/${missing}`,
	])
	expect(result.calls.some((call) => call.includes("--clobber"))).toBe(false)
})
