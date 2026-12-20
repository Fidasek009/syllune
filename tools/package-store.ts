import { buildVersion } from "@@/tools/release/release-version"
import { mkdir, readdir, stat } from "node:fs/promises"
import { join } from "node:path"

const entries = ["store", "assets/brand", "public/icons", "PRIVACY.md", "LICENSE", "NOTICE.md", "SOURCE_CODE_REVIEW.md"]

async function collect(files: Record<string, Blob>, root: string, entry: string): Promise<void> {
	const full = join(root, entry)
	if (!(await stat(full)).isDirectory()) {
		files[entry] = Bun.file(full)
		return
	}
	for (const name of await readdir(full, { recursive: true })) {
		const path = join(entry, name)
		if ((await stat(join(root, path))).isFile()) files[path] = Bun.file(join(root, path))
	}
}

export async function packageStoreAssets(root = join(import.meta.dir, "..")): Promise<string> {
	const files: Record<string, Blob> = {}
	for (const entry of entries) await collect(files, root, entry)
	await mkdir(join(root, ".output"), { recursive: true })
	const output = join(root, ".output", `read-aloud-${buildVersion()}-store-assets.zip`)
	// Bun.write replaces the archive, so removed files cannot linger in an updated one.
	await Bun.write(output, new Bun.Archive(files, { format: "zip" }))
	return output
}

if (import.meta.main) {
	const output = await packageStoreAssets()
	console.log(`Packaged ${output}`)
}
