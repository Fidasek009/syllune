import type { BrowserContext, Page } from "playwright-core"

import { productName, productTagline } from "@/extension/brand"
import { extensionServiceWorkerId, launchExtensionContext } from "@@/tools/shared/extension-browser.ts"
import { projectRoot, waitFor } from "@@/tools/shared/harness.ts"

import { captureStoreReading } from "./capture-store-reading"

const page = (body: string, style = "") =>
	`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden}body{font-family:Arial,sans-serif}${style}</style>${body}`

// Playwright serializes this function. Keep the function self-contained.
function selectLanguage(language: string) {
	const trigger = document.querySelector<HTMLButtonElement>("#language")
	const option = document.querySelector<HTMLElement>(`#language-menu [role=option][data-value="${language}"]`)
	if (!trigger || !option) throw Error("Language filter is missing")
	trigger.click()
	option.click()
}

export async function main() {
	const logo = await Bun.file(`${projectRoot}/assets/brand/syllune.svg`).text()
	let html = ""
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response(html, { headers: { "Content-Type": "text/html" } }),
	})
	const extension = `${projectRoot}/.output/chrome-mv3`
	const context: BrowserContext = await launchExtensionContext(extension)
	const view: Page = await context.newPage()
	view.setDefaultTimeout(60_000)
	view.setDefaultNavigationTimeout(60_000)

	async function screenshot(path: string, width: number, height: number, transparent = false) {
		await view.setViewportSize({ width, height })
		// omitBackground: the icons need transparency.
		await Bun.write(`${projectRoot}/${path}`, await view.screenshot({ omitBackground: transparent }))
	}
	try {
		for (const size of [16, 32, 48, 64, 96, 128]) {
			html = page(logo, "svg{display:block;width:100%;height:100%}")
			await view.goto(server.url.href)
			await screenshot(`public/icons/icon-${size}.png`, size, size, true)
		}
		await Bun.write(`${projectRoot}/store/assets/icon-128.png`, Bun.file(`${projectRoot}/public/icons/icon-128.png`))
		for (const [width, height, file] of [
			[440, 280, "promo-small.png"],
			[1400, 560, "promo-marquee.png"],
		] as const) {
			const large = width > 500
			html = page(
				`<div class="brand">${logo}<b>${productName}</b></div><div class="copy"><h1>${productTagline.replace(". ", ".<br>")}</h1><p>Download a voice once. Speech runs offline.</p><span>Text to speech for Chrome &amp; Firefox</span></div>${large ? `<div class="mark" aria-hidden="true">${logo}</div>` : ""}`,
				`body{background:#f5efe4;color:#24211e;padding:${large ? "40px 64px" : "22px 26px"}}.brand{display:flex;align-items:center;gap:10px;font-size:${large ? 30 : 22}px;letter-spacing:-.8px}.brand svg{width:${large ? 56 : 40}px;height:${large ? 56 : 40}px}.copy{margin-top:${large ? 64 : 28}px;position:relative;z-index:1}h1{font-family:Georgia,serif;font-size:${large ? 80 : 34}px;font-weight:400;letter-spacing:${large ? -3 : -1.1}px;line-height:1.12;margin:0 0 ${large ? 40 : 26}px}p{font-size:${large ? 23 : 13}px;margin:0 0 ${large ? 16 : 10}px}span{font-size:${large ? 16 : 11}px;color:#62594e}.mark{position:absolute;right:70px;top:108px;width:350px;transform:rotate(-8deg)}.mark svg{width:100%;height:100%}`,
			)
			await view.goto(server.url.href)
			await screenshot(`store/assets/${file}`, width, height)
		}
		if (!process.argv.includes("--brand-only")) {
			await view.setViewportSize({ width: 1280, height: 800 })
			await view.emulateMedia({ colorScheme: "light" })
			await view.goto(`chrome-extension://${await extensionServiceWorkerId(context)}/voices.html`)
			await waitFor(
				() => view.evaluate(() => document.querySelectorAll("#voices section").length),
				(count) => count > 0,
			)
			for (const [language, file] of [
				["en-US", "voices-english.png"],
				["cs-CZ", "voices-czech.png"],
			] as const) {
				await view.evaluate(selectLanguage, language)
				await view.evaluate(async () => {
					await document.fonts.ready
				})
				await screenshot(`store/assets/${file}`, 1280, 800)
			}
			console.log("Captured actual voice management UI; no voices or samples downloaded.")
		}
	} finally {
		await context.close()
		await server.stop(true)
	}
	if (!process.argv.includes("--brand-only")) await captureStoreReading()
}

if (import.meta.main) await main()
