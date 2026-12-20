import { defineConfig } from "@playwright/test"

export default defineConfig({
	testDir: "./e2e",
	testMatch: "**/*.spec.ts",
	reporter: "list",
	forbidOnly: !!process.env.CI,
	outputDir: "test-results",
	// Extension suites are sequential narratives sharing one persistent context per file
	// (voice downloads persist across tests in a file). Parallel files would contend for
	// extension state, audio devices, and the single synthesis worker, so run serially.
	workers: 1,
	// Flakes are failures to diagnose, not noise to retry away.
	retries: 0,
	// Suites needing longer call test.setTimeout in the body instead of a giant global timeout.
	timeout: 120_000,
	projects: [
		{
			name: "chromium",
			// The extension persistent context comes from e2e/fixtures.ts, not the built-in
			// browser/context fixtures, so the project only needs to name the browser family.
			use: { browserName: "chromium" },
		},
	],
})
