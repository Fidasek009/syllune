import { productName, productTagline } from "@/extension/brand.ts"
import { captureStoreReading } from "@@/e2e/support/checks/store-reading.ts"
import { observePlayerAudio } from "@@/e2e/support/observe-player-audio.ts"
import { ok as assert } from "node:assert/strict"
import { resolve } from "node:path"

import { expect, test } from "./fixtures.ts"

const projectRoot = resolve(import.meta.dir, "..")
const brandOnly = process.env.STORE_ASSETS_BRAND_ONLY === "1"
let extensionSkipReason = ""
if (!process.env.GENERATE_STORE_ASSETS) extensionSkipReason = "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork"
else if (brandOnly) extensionSkipReason = "Brand-only run: unset STORE_ASSETS_BRAND_ONLY to capture extension screens"

const brandPage = (body: string, style = "") =>
	`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}body{font-family:Arial,sans-serif}${style}</style>${body}`

// The reading capture needs the audio probe and a localhost-only host grant on
// its extension copy. The fixture installs both before launching the context.
test.use({
	prepareExtensionDir: {
		install: async (extensionDir: string) => {
			await observePlayerAudio(extensionDir)
			const manifest = await Bun.file(`${extensionDir}/manifest.json`).json()
			assert(manifest.manifest_version === 3, "Invalid capture manifest")
			manifest.host_permissions = ["http://127.0.0.1/*"]
			await Bun.write(`${extensionDir}/manifest.json`, JSON.stringify(manifest))
		},
	},
})

test.describe.configure({ mode: "serial" })

test.describe("store assets", () => {
	test.describe("brand artwork", () => {
		// Describe-level skip keeps the default run from launching any browser.
		test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")

		test("generates toolbar icons", async ({ page }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			const logo = await Bun.file(resolve(projectRoot, "assets/brand/syllune.svg")).text()
			let html = ""
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
			})
			try {
				for (const size of [16, 32, 48, 64, 96, 128]) {
					html = brandPage(logo, "svg{display:block;width:100%;height:100%}")
					await page.goto(server.url.href)
					await page.setViewportSize({ width: size, height: size })
					// omitBackground: the icons need transparency.
					await page.screenshot({
						path: resolve(projectRoot, `public/icons/icon-${size}.png`),
						omitBackground: true,
					})
				}
				await Bun.write(
					resolve(projectRoot, "store/assets/icon-128.png"),
					Bun.file(resolve(projectRoot, "public/icons/icon-128.png")),
				)
			} finally {
				await server.stop(true)
			}
		})

		test("generates promo tiles", async ({ page }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			const logo = await Bun.file(resolve(projectRoot, "assets/brand/syllune.svg")).text()
			let html = ""
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
			})
			try {
				for (const [width, height, file] of [
					[440, 280, "promo-small.png"],
					[1400, 560, "promo-marquee.png"],
				] as const) {
					const large = width > 500
					html = brandPage(
						`<div class="brand">${logo}<b>${productName}</b></div><div class="copy"><h1>${productTagline.replace(". ", ".<br>")}</h1><p>Download a voice once. Speech runs offline.</p><span>Text to speech for Chrome &amp; Firefox</span></div>${large ? `<div class="mark" aria-hidden="true">${logo}</div>` : ""}`,
						`body{background:#f5efe4;color:#24211e;padding:${large ? "40px 64px" : "22px 26px"}}.brand{display:flex;align-items:center;gap:10px;font-size:${large ? 30 : 22}px;letter-spacing:-.8px}.brand svg{width:${large ? 56 : 40}px;height:${large ? 56 : 40}px}.copy{margin-top:${large ? 64 : 28}px;position:relative;z-index:1}h1{font-family:Georgia,serif;font-size:${large ? 80 : 34}px;font-weight:400;letter-spacing:${large ? -3 : -1.1}px;line-height:1.12;margin:0 0 ${large ? 40 : 26}px}p{font-size:${large ? 23 : 13}px;margin:0 0 ${large ? 16 : 10}px}span{font-size:${large ? 16 : 11}px;color:#62594e}.mark{position:absolute;right:70px;top:108px;width:350px;transform:rotate(-8deg)}.mark svg{width:100%;height:100%}`,
					)
					await page.goto(server.url.href)
					await page.setViewportSize({ width, height })
					await page.screenshot({ path: resolve(projectRoot, `store/assets/${file}`) })
				}
			} finally {
				await server.stop(true)
			}
		})
	})

	test.describe("extension captures", () => {
		// Describe-level skip keeps the default run from launching any browser.
		test.skip(!!extensionSkipReason, extensionSkipReason)

		test("captures voices screens", async ({ extensionId, extensionPage }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			test.skip(
				process.env.STORE_ASSETS_BRAND_ONLY === "1",
				"Brand-only run: unset STORE_ASSETS_BRAND_ONLY to capture extension screens",
			)
			await extensionPage.setViewportSize({ width: 1280, height: 800 })
			await extensionPage.emulateMedia({ colorScheme: "light" })
			await extensionPage.goto(`chrome-extension://${extensionId}/voices.html`)
			await expect
				.poll(() => extensionPage.evaluate(() => document.querySelectorAll("#voices section").length), {
					timeout: 60_000,
				})
				.toBeGreaterThan(0)
			for (const [language, file] of [
				["en-US", "voices-english.png"],
				["cs-CZ", "voices-czech.png"],
			] as const) {
				await extensionPage.locator("#language").click()
				await extensionPage.locator(`#language-menu [role=option][data-value="${language}"]`).click()
				await extensionPage.evaluate(async () => {
					await document.fonts.ready
				})
				await extensionPage.screenshot({ path: resolve(projectRoot, `store/assets/${file}`) })
			}
			console.log("Captured actual voice management UI; no voices or samples downloaded.")
		})

		test("captures reading screenshot", async ({ extensionId, extensionPage }) => {
			test.skip(!process.env.GENERATE_STORE_ASSETS, "Set GENERATE_STORE_ASSETS=1 to regenerate store artwork")
			test.skip(
				process.env.STORE_ASSETS_BRAND_ONLY === "1",
				"Brand-only run: unset STORE_ASSETS_BRAND_ONLY to capture extension screens",
			)
			// The voice download and local synthesis exceed the default timeout.
			test.setTimeout(600_000)
			await captureStoreReading(extensionPage, extensionId, resolve(projectRoot, "store/assets/reading-selection.png"))
		})
	})
})
