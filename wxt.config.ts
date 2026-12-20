import { defineConfig } from "wxt"

import { prepareRuntime } from "./build/prepare-runtime"
import { adaptPdfMain } from "./build/runtime-adapters"
import { productDescription, productName, storeName } from "./src/extension/brand"
import { buildVersion } from "./tools/release/release-version"

export default defineConfig({
	srcDir: "src",
	manifestVersion: 3,
	vite: () => ({
		plugins: [
			{
				name: "packaged-pdf-worker",
				transform(code, id) {
					if (id.endsWith("/pdfjs-dist/build/pdf.mjs")) return adaptPdfMain(code)
					return undefined
				},
			},
		],
	}),
	zip: {
		artifactTemplate: "read-aloud-{{version}}-{{browser}}{{modeSuffix}}.zip",
		sourcesTemplate: "read-aloud-{{version}}-sources{{modeSuffix}}.zip",
		includeSources: [
			"src/**",
			"build/**",
			"tools/**",
			"assets/brand/**",
			"store/assets/reading-selection.png",
			"public/**",
			"vendor/**",
			"docs/**",
			"voice-previews/texts.json",
			"voice-previews/README.md",
			"package.json",
			"bun.lock",
			"bunfig.toml",
			"tsconfig*.json",
			"wxt.config.ts",
			"README.md",
			"SOURCE_CODE_REVIEW.md",
			"LICENSE",
			"NOTICE.md",
		],
		excludeSources: ["public/runtime/**", "public/pdf-runtime/**", "voice-previews/*.wav"],
	},
	hooks: {
		"prepare:publicPaths": (_, paths) => {
			// The build:before hook generates these files after WXT prepares asset types. Declare the paths before WXT runs.
			for (const path of [
				"runtime/cpu/speech.js",
				"runtime/cpu/decoder.js",
				"runtime/gpu/speech.js",
				"runtime/instrument.js",
			])
				if (!paths.includes(path)) paths.push(path)
		},
		"build:before": () => prepareRuntime(),
	},
	manifest: ({ browser }) => ({
		name: storeName,
		short_name: productName,
		version: buildVersion(),
		icons: {
			16: "icons/icon-16.png",
			32: "icons/icon-32.png",
			48: "icons/icon-48.png",
			96: "icons/icon-96.png",
			128: "icons/icon-128.png",
		},
		description: productDescription,
		permissions: [
			"activeTab",
			"scripting",
			"contextMenus",
			"storage",
			"unlimitedStorage",
			...(browser === "chrome" ? ["offscreen" as const] : []),
		],
		...(browser === "chrome" && {
			// Typed-array encoding APIs require Chrome 140.
			minimum_chrome_version: "140",
			cross_origin_embedder_policy: { value: "require-corp" as const },
			cross_origin_opener_policy: { value: "same-origin" as const },
		}),
		optional_host_permissions: ["https://*/*", "http://*/*", "file:///*"],
		action: { default_title: "Read this page" },
		options_ui: { page: "voices.html", open_in_tab: true },
		web_accessible_resources: [{ resources: ["player.html"], matches: ["<all_urls>"] }],
		content_security_policy: {
			extension_pages:
				"script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; worker-src 'self'; connect-src 'self' http: https: file:",
		},
		...(browser === "firefox" && {
			browser_specific_settings: {
				gecko: {
					// eslint-disable-next-line typescript/prefer-nullish-coalescing -- Empty environment values must fall back to the default ID.
					id: process.env.FIREFOX_EXTENSION_ID || "read-aloud@fidasek009.github.io",
					// AMO also checks data consent on Android 142. Omit gecko_android because Syllune supports desktop only.
					// CSS anchor positioning is the default in Firefox 147. That default sets the minimum version below.
					strict_min_version: "147.0",
					data_collection_permissions: { required: ["none"] },
				},
			},
		}),
	}),
})
