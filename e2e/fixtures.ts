import { extensionServiceWorkerId, launchExtensionContext } from "@@/tools/shared/extension-browser.ts"
import { copyProbeExtension } from "@@/tools/shared/harness.ts"
import { type BrowserContext, type Page, test as baseTest } from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export { expect } from "@playwright/test"

export type PrepareExtensionDir = (extensionDir: string) => Promise<void>

export type ExtensionWorkerFixtures = {
	extensionContext: BrowserContext
	extensionPage: Page
	extensionId: string
	browserVersion: string
	prepareExtensionDir: { install?: PrepareExtensionDir }
}

// Worker-scoped: tests in a file share voice downloads and player state, so one copied
// extension and context serve the file. Playwright excludes bare functions from option
// types, so the prepareExtensionDir install hook is object-wrapped.
export const test = baseTest.extend<{}, ExtensionWorkerFixtures>({
	prepareExtensionDir: [
		async ({}, use) => {
			await use({})
		},
		{ scope: "worker", option: true },
	],
	extensionContext: [
		async ({ prepareExtensionDir }, use) => {
			const extensionDir = await mkdtemp(join(tmpdir(), "syllune-e2e-extension-"))
			try {
				await copyProbeExtension("chrome", extensionDir)
				await prepareExtensionDir.install?.(extensionDir)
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
	// context.browser() can be null; the user-agent parse is the fallback.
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
