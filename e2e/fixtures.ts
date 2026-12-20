import { extensionServiceWorkerId, launchExtensionContext } from "@@/tools/shared/extension-browser.ts"
import { copyProbeExtension } from "@@/tools/shared/harness.ts"
import { type BrowserContext, type Page, test as baseTest } from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export { expect } from "@playwright/test"

export type InstrumentExtension = (extensionDir: string) => Promise<void>

export type ExtensionWorkerFixtures = {
	extensionContext: BrowserContext
	extensionPage: Page
	extensionId: string
	browserVersion: string
	instrumentExtension: { install?: InstrumentExtension }
}

// Worker-scoped because suites are sequential narratives over shared extension state:
// voice downloads and player state persist across the tests in a file, exactly as the
// old beforeAll/afterAll harness behaved. One copied extension, one persistent context,
// and one page serve the whole file; teardown closes the context and removes the copy.
//
// Suites customize the copied extension before launch at file scope with
// `test.use({ instrumentExtension: { install: async (dir) => { ... } } })`.
// The hook is object-wrapped because Playwright excludes bare functions from option types.
// It receives the copied extension directory after copyProbeExtension and before launch.
export const test = baseTest.extend<{}, ExtensionWorkerFixtures>({
	instrumentExtension: [
		async ({}, use) => {
			await use({})
		},
		{ scope: "worker", option: true },
	],
	extensionContext: [
		async ({ instrumentExtension }, use) => {
			const extensionDir = await mkdtemp(join(tmpdir(), "syllune-e2e-extension-"))
			try {
				await copyProbeExtension("chrome", extensionDir)
				await instrumentExtension.install?.(extensionDir)
				const context = await launchExtensionContext(extensionDir)
				try {
					await use(context)
				} finally {
					await context.close()
				}
			} finally {
				await rm(extensionDir, { recursive: true, force: true })
			}
		},
		{ scope: "worker", timeout: 120_000 },
	],
	extensionPage: [
		async ({ extensionContext }, use) => {
			const page = await extensionContext.newPage()
			try {
				await use(page)
			} finally {
				await page.close()
			}
		},
		{ scope: "worker" },
	],
	extensionId: [
		async ({ extensionContext }, use) => {
			await use(await extensionServiceWorkerId(extensionContext))
		},
		{ scope: "worker" },
	],
	// Verified against chromium.launchPersistentContext here: context.browser() returns
	// the launched Browser, and Browser.version() is the Chromium version string. The
	// user-agent parse is only a fallback for a null browser.
	browserVersion: [
		async ({ extensionContext, extensionPage }, use) => {
			const version = extensionContext.browser()?.version()
			if (version) {
				await use(version)
				return
			}
			const userAgent = await extensionPage.evaluate(() => navigator.userAgent)
			await use(/Chrome\/([\d.]+)/u.exec(userAgent)?.[1] ?? userAgent)
		},
		{ scope: "worker" },
	],
})
