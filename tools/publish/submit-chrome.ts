import { assertLicenseMaterials } from "@@/tools/license-materials"
import { parseVersion, resolveBuildVersion } from "@@/tools/release/release-version"

export function chromeSubmissionArgs(version: string, dryRun: boolean) {
	parseVersion(version, !dryRun)
	return [
		"submit",
		"--dry-run",
		String(dryRun),
		"--chrome-zip",
		`.output/read-aloud-${version}-chrome.zip`,
		"--chrome-skip-submit-review",
		"false",
		"--chrome-api-version",
		"v2",
		"--chrome-cancel-pending",
		"false",
		"--chrome-publish-type",
		"DEFAULT_PUBLISH",
	]
}

if (import.meta.main) {
	// eslint-disable-next-line typescript/prefer-nullish-coalescing -- Empty env must fall back
	const version = process.env.BUILD_VERSION || resolveBuildVersion()
	const dryRun = process.env.DRY_RUN === "true"
	if (!dryRun) {
		await assertLicenseMaterials()
		parseVersion(version, true)
	}
	const args = chromeSubmissionArgs(version, dryRun)
	const child = Bun.spawn([process.execPath, "--bun", "run", "wxt", ...args], {
		stdout: "inherit",
		stderr: "inherit",
	})
	process.exit(await child.exited)
}
