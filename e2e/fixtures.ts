import { type BrowserContext, chromium, type Page, test as baseTest } from "@playwright/test"
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

export { expect } from "@playwright/test"

const projectRoot = resolve(import.meta.dir, "..")

async function copyProbeExtension(destination: string) {
	await rm(destination, { recursive: true, force: true })
	await mkdir(destination, { recursive: true })
	// With an existing empty destination, fs.cp copies the source contents into it, matching `cp -R src/. dest`.
	await cp(`${projectRoot}/.output/chrome-mv3`, destination, { recursive: true })
	const bundled = await Bun.build({
		entrypoints: [projectRoot + "/e2e/support/voice-fixtures.ts"],
		outdir: destination,
		naming: "voice-fixtures.js",
		target: "browser",
		format: "esm",
	})
	if (!bundled.success) throw new AggregateError(bundled.logs, "Voice fixture helpers failed to bundle")
}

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
				await copyProbeExtension(extensionDir)
				await prepareExtensionDir.install?.(extensionDir)
				const context = await chromium.launchPersistentContext("", {
					channel: "chromium",
					args: [
						`--disable-extensions-except=${extensionDir}`,
						`--load-extension=${extensionDir}`,
						// CI runners and this VM cannot run Chromium sandbox.
						"--no-sandbox",
						"--password-store=basic",
					],
				})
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
			const [serviceWorker] = extensionContext.serviceWorkers()
			await use(new URL((serviceWorker ?? (await extensionContext.waitForEvent("serviceworker"))).url()).host)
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
