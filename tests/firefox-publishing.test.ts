import { firefoxMetadata } from "@@/release/firefox-metadata"
import {
	type AmoFetch,
	assertAmoCredentials,
	assertFirefoxPackage,
	attachListingAssets,
	createAmoRequester,
	getExistingAddon,
	publishFirefox,
	uploadExactFirefoxPackage,
} from "@@/release/firefox-publishing"
import { expect, test } from "bun:test"
import { createHmac, timingSafeEqual } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const metadataFiles = ["store/listing.md", "NOTICE.md", "LICENSE", "vendor/espeak-ng/licenses/COPYING"]

async function withFixture(run: (root: string) => Promise<void>, listing?: string) {
	const root = await mkdtemp(join(tmpdir(), "firefox-metadata-test-"))
	try {
		for (const file of metadataFiles) await Bun.write(join(root, file), Bun.file(file))
		if (listing !== undefined) await Bun.write(join(root, "store/listing.md"), listing)
		await run(root)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

test("AMO metadata is built from the store listing sections", async () => {
	await withFixture(async (root) => {
		const metadata = await firefoxMetadata("0.1.0", root)
		expect(metadata.name).toEqual({ "en-US": "Syllune: Offline Text to Speech" })
		expect(metadata.default_locale).toBe("en-US")
		expect(metadata.summary["en-US"].length).toBeLessThanOrEqual(250)
		expect(metadata.description["en-US"]).toContain("Natural-sounding voices. On your computer.")
		expect(metadata.homepage).toEqual({ "en-US": "https://github.com/Fidasek009/syllune" })
		expect(metadata.support_url).toEqual({ "en-US": "https://github.com/Fidasek009/syllune/issues" })
		expect(metadata.categories).toEqual({ firefox: ["other"] })
		expect(metadata.requires_payment).toBe(false)
	})
})

test("version metadata carries compatibility, custom license, reviewer notes and release notes", async () => {
	await withFixture(async (root) => {
		const metadata = await firefoxMetadata("0.1.0", root)
		expect(metadata.version.compatibility).toEqual(["firefox"])
		expect(metadata.version.custom_license.name).toEqual({
			"en-US": "MIT source; GPL-3.0-or-later combined distribution",
		})
		for (const file of ["NOTICE.md", "LICENSE", "vendor/espeak-ng/licenses/COPYING"])
			expect(metadata.version.custom_license.text["en-US"]).toContain(await Bun.file(file).text())
		expect(metadata.version.approval_notes).toContain("Download a supported English or Czech voice model.")
		expect(metadata.version.approval_notes).toContain(
			"https://github.com/Fidasek009/syllune/blob/v0.1.0/SOURCE_CODE_REVIEW.md",
		)
		expect(metadata.version.release_notes).toEqual({
			"en-US": "Syllune 0.1.0. Changes and source: https://github.com/Fidasek009/syllune/releases/tag/v0.1.0",
		})
		expect(JSON.stringify(metadata)).not.toContain('"license":"MIT"')
	})
})

test("an over-length AMO summary fails before submission", async () => {
	const listing = (await Bun.file(join(import.meta.dirname, "..", "store/listing.md")).text()).replace(
		/^Natural-sounding voices.*$/m,
		"x".repeat(251),
	)
	await withFixture(async (root) => {
		await expect(firefoxMetadata("0.1.0", root)).rejects.toThrow("AMO summary exceeds 250 characters")
	}, listing)
})

test("a missing store listing section fails", async () => {
	await withFixture(async (root) => {
		await expect(firefoxMetadata("0.1.0", root)).rejects.toThrow("Missing store listing section: Short description")
	}, "# Store submission copy\n")
})

test("a malformed version fails", async () => {
	await withFixture(async (root) => {
		await expect(firefoxMetadata("0.1", root)).rejects.toThrow("Expected stable semantic version X.Y.Z")
	})
})

function requestUrl(input: RequestInfo | URL) {
	return input instanceof URL ? input : new URL(input instanceof Request ? input.url : input)
}

const credentials = { issuer: "user:123:456", secret: "test-only-secret" }
const validProfile = { id: 123, read_dev_agreement: "2026-01-01T00:00:00Z" }

function authorizationHeader(headers: HeadersInit | undefined): string | undefined {
	if (!headers) return undefined
	if (headers instanceof Headers) return headers.get("Authorization") ?? undefined
	if (Array.isArray(headers)) return headers.find(([name]) => name.toLowerCase() === "authorization")?.[1]
	return headers["Authorization"]
}

function expectAmoJwt(authorization: string | undefined) {
	expect(authorization?.startsWith("JWT ")).toBe(true)
	const parts = (authorization?.slice(4) ?? "").split(".")
	expect(parts).toHaveLength(3)
	const headerPart = parts[0]
	const payloadPart = parts[1]
	const signaturePart = parts[2]
	if (!headerPart || !payloadPart || !signaturePart) throw new Error("Expected a three-part AMO JWT")
	const header: unknown = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"))
	expect(header).toEqual({ alg: "HS256" })
	const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as {
		iss?: unknown
		iat?: unknown
		exp?: unknown
	}
	expect(payload.iss).toBe(credentials.issuer)
	expect(typeof payload.iat).toBe("number")
	expect(typeof payload.exp).toBe("number")
	const lifetime = (payload.exp as number) - (payload.iat as number)
	expect(lifetime).toBeGreaterThan(0)
	expect(lifetime).toBeLessThanOrEqual(300)
	const expected = createHmac("sha256", credentials.secret).update(`${headerPart}.${payloadPart}`).digest()
	const actual = Buffer.from(signaturePart, "base64url")
	expect(actual).toHaveLength(expected.length)
	expect(timingSafeEqual(actual, expected)).toBe(true)
}

test.each([
	{ id: "123", read_dev_agreement: "2026-01-01T00:00:00Z" },
	{ id: 12.5, read_dev_agreement: "2026-01-01T00:00:00Z" },
	{ id: 123, read_dev_agreement: null },
	{ id: 123, read_dev_agreement: false },
	{ id: 123, read_dev_agreement: "" },
	{ id: 123, read_dev_agreement: "not a timestamp" },
	{ id: 123 },
])("AMO credential precheck rejects malformed profile %j", async (profile) => {
	const request = createAmoRequester(credentials, {
		fetchFn: async () => Response.json(profile),
		pause: async () => {},
	})
	await expect(assertAmoCredentials(request)).rejects.toThrow("Complete AMO account setup")
})

test("AMO credential precheck accepts a complete profile", async () => {
	const authorizations: Array<string | undefined> = []
	const request = createAmoRequester(credentials, {
		fetchFn: async (_input, init) => {
			authorizations.push(authorizationHeader(init?.headers))
			return Response.json(validProfile)
		},
		pause: async () => {},
	})
	await expect(assertAmoCredentials(request)).resolves.toBeUndefined()
	expect(authorizations).toHaveLength(1)
	expectAmoJwt(authorizations[0])
})

test("AMO requests honor Retry-After seconds on 429", async () => {
	let calls = 0
	const waits: Array<number> = []
	const request = createAmoRequester(credentials, {
		fetchFn: async () => {
			calls++
			return calls < 3
				? new Response("{}", { status: 429, headers: { "Retry-After": "3" } })
				: Response.json(validProfile)
		},
		pause: async (ms) => {
			waits.push(ms)
		},
		now: () => 0,
	})
	await expect(assertAmoCredentials(request)).resolves.toBeUndefined()
	expect(calls).toBe(3)
	expect(waits).toEqual([3_000, 3_000])
})

test("AMO requests honor a Retry-After HTTP date on 429", async () => {
	let calls = 0
	const waits: Array<number> = []
	const request = createAmoRequester(credentials, {
		fetchFn: async () => {
			calls++
			return calls < 2
				? new Response("{}", { status: 429, headers: { "Retry-After": new Date(120_000).toUTCString() } })
				: Response.json(validProfile)
		},
		pause: async (ms) => {
			waits.push(ms)
		},
		now: () => 0,
	})
	await expect(assertAmoCredentials(request)).resolves.toBeUndefined()
	expect(waits).toEqual([120_000])
})

test("AMO requests give up after the 429 retry cap", async () => {
	let calls = 0
	const request = createAmoRequester(credentials, {
		fetchFn: async () => {
			calls++
			return new Response("{}", { status: 429, headers: { "Retry-After": "0" } })
		},
		pause: async () => {},
		now: () => 0,
	})
	await expect(assertAmoCredentials(request)).rejects.toThrow("HTTP 429")
	expect(calls).toBe(6)
})

const attachExtensionId = "read-aloud@example.invalid"
const attachPath = `addons/addon/${attachExtensionId}/`
const englishCaption = "Choose an English voice before downloading it."
const czechCaption = "Choose a Czech voice before downloading it."
const desiredListing = {
	name: { "en-US": "Syllune: Offline Text to Speech" },
	summary: { "en-US": "Natural-sounding voices. On your computer." },
}

async function runAttach(
	state: { addon: Record<string, unknown>; refreshedAddon?: Record<string, unknown>; privacy: string | null },
	run: (context: {
		requests: Array<{ method: string; path: string; body: unknown; authorization: string | undefined }>
		privacyPolicy: string
	}) => Promise<void>,
) {
	const root = await mkdtemp(join(tmpdir(), "firefox-attach-test-"))
	const requests: Array<{ method: string; path: string; body: unknown; authorization: string | undefined }> = []
	try {
		const iconPath = join(root, "icon-128.png")
		const english = join(root, "voices-english.png")
		const czech = join(root, "voices-czech.png")
		await Bun.write(iconPath, "icon-bytes")
		await Bun.write(english, "english-bytes")
		await Bun.write(czech, "czech-bytes")
		let nextPreviewId = 22
		let addonGets = 0
		const fetchFn: AmoFetch = async (input, init) => {
			const url = requestUrl(input)
			const path = decodeURIComponent(url.pathname.replace("/api/v5/", ""))
			const method = init?.method ?? "GET"
			requests.push({ method, path, body: init?.body, authorization: authorizationHeader(init?.headers) })
			if (path === attachPath && method === "GET")
				return Response.json(addonGets++ === 0 ? state.addon : (state.refreshedAddon ?? state.addon))
			if (path === attachPath && method === "PATCH") return Response.json({})
			if (path === `${attachPath}eula_policy/` && method === "GET")
				return Response.json({ privacy_policy: state.privacy === null ? null : { "en-US": state.privacy } })
			if (path === `${attachPath}eula_policy/` && method === "PATCH") return Response.json({})
			if (path === `${attachPath}previews/` && method === "POST") {
				const form = init?.body as FormData
				return Response.json({ id: nextPreviewId++, position: Number(form.get("position")) }, { status: 201 })
			}
			if (path.startsWith(`${attachPath}previews/`) && method === "PATCH") return Response.json({})
			return new Response("unexpected request", { status: 500 })
		}
		const request = createAmoRequester(credentials, { fetchFn, pause: async () => {}, now: () => 0 })
		const privacyPolicy = "current privacy policy"
		await attachListingAssets(request, {
			extensionId: attachExtensionId,
			listing: desiredListing,
			privacyPolicy,
			iconPath,
			screenshots: [
				{ path: english, language: "English" },
				{ path: czech, language: "Czech" },
			],
		})
		await run({ requests, privacyPolicy })
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

test("listing attach writes nothing when privacy, icon and screenshots already match", async () => {
	await runAttach(
		{
			privacy: "current privacy policy",
			addon: {
				guid: attachExtensionId,
				channels: ["listed"],
				...desiredListing,
				icon_url: "https://addons.mozilla.org/static/img/addon_icons/icon.png",
				previews: [
					{ id: 11, position: 1, caption: { "en-US": englishCaption } },
					{ id: 12, position: 2, caption: { "en-US": czechCaption } },
				],
			},
		},
		async ({ requests }) => {
			expect(requests.every((item) => item.method === "GET")).toBe(true)
			expectAmoJwt(requests[0]?.authorization)
		},
	)
})

test("listing attach PATCHes only changed privacy, icon and screenshots", async () => {
	await runAttach(
		{
			privacy: "outdated privacy policy",
			addon: {
				guid: attachExtensionId,
				channels: ["listed"],
				name: { "en-US": "Outdated name" },
				summary: desiredListing.summary,
				icon_url: "https://addons.mozilla.org/static/img/addon-icons/default.png",
				previews: [{ id: 11, position: 1, caption: { "en-US": "outdated caption" } }],
			},
		},
		async ({ requests, privacyPolicy }) => {
			const writes = requests.filter((item) => item.method !== "GET")
			expect(writes.map((item) => `${item.method} ${item.path}`)).toEqual([
				`PATCH ${attachPath}`,
				`PATCH ${attachPath}eula_policy/`,
				`PATCH ${attachPath}`,
				`PATCH ${attachPath}previews/11/`,
				`POST ${attachPath}previews/`,
				`PATCH ${attachPath}previews/22/`,
			])
			expect(JSON.parse(String(writes[0]?.body))).toEqual({ name: desiredListing.name })
			expect(JSON.parse(String(writes[1]?.body))).toEqual({ privacy_policy: { "en-US": privacyPolicy } })
			expect(writes[2]?.body).toBeInstanceOf(FormData)
			expect((writes[2]?.body as FormData).get("icon")).toBeTruthy()
			expect(JSON.parse(String(writes[3]?.body))).toEqual({
				caption: { "en-US": englishCaption },
				position: 1,
			})
			expect(writes[4]?.body).toBeInstanceOf(FormData)
			expect((writes[4]?.body as FormData).get("image")).toBeTruthy()
			expect(JSON.parse(String(writes[5]?.body))).toEqual({
				caption: { "en-US": czechCaption },
				position: 2,
			})
			expectAmoJwt(writes[0]?.authorization)
			expect(requests.filter((item) => item.method === "GET" && item.path === attachPath)).toHaveLength(2)
		},
	)
})

test("listing attach matches screenshots against the re-fetched add-on after PATCHes", async () => {
	await runAttach(
		{
			privacy: "outdated privacy policy",
			addon: {
				guid: attachExtensionId,
				channels: ["listed"],
				name: { "en-US": "Outdated name" },
				summary: desiredListing.summary,
				icon_url: "https://addons.mozilla.org/static/img/addon-icons/default.png",
				previews: [],
			},
			refreshedAddon: {
				guid: attachExtensionId,
				channels: ["listed"],
				...desiredListing,
				icon_url: "https://addons.mozilla.org/static/img/addon_icons/icon.png",
				previews: [
					{ id: 31, position: 1, caption: { "en-US": englishCaption } },
					{ id: 32, position: 2, caption: { "en-US": czechCaption } },
				],
			},
		},
		async ({ requests }) => {
			const writes = requests.filter((item) => item.method !== "GET")
			expect(writes.map((item) => `${item.method} ${item.path}`)).toEqual([
				`PATCH ${attachPath}`,
				`PATCH ${attachPath}eula_policy/`,
				`PATCH ${attachPath}`,
			])
			expectAmoJwt(writes[0]?.authorization)
			const iconPatch = requests.findLastIndex(
				(item) => item.method === "PATCH" && item.path === attachPath && item.body instanceof FormData,
			)
			expect(iconPatch).toBeGreaterThan(-1)
			expect(requests.slice(iconPatch + 1).some((item) => item.method === "GET" && item.path === attachPath)).toBe(true)
		},
	)
})

test("exact Firefox upload sends the CI ZIP bytes unchanged", async () => {
	const root = await mkdtemp(join(tmpdir(), "firefox-upload-test-"))
	const originalFetch = globalThis.fetch
	try {
		await Bun.write(
			join(root, "manifest.json"),
			JSON.stringify({
				manifest_version: 3,
				version: "0.1.0",
				browser_specific_settings: { gecko: { id: attachExtensionId } },
			}),
		)
		await Bun.$`zip -q read-aloud-0.1.0-firefox.zip manifest.json`.cwd(root).quiet()
		const zipPath = join(root, "read-aloud-0.1.0-firefox.zip")
		const sourcesPath = join(root, "read-aloud-0.1.0-sources.zip")
		await Bun.write(sourcesPath, "reviewer source bytes")
		const expectedHash = new Bun.CryptoHasher("sha256").update(await Bun.file(zipPath).arrayBuffer()).digest("hex")
		let uploadedHash = ""
		let uploadedChannel: FormDataEntryValue | null = null
		let putBody: Record<string, unknown> | undefined
		let sourceBytes = ""
		const mockFetch: AmoFetch = async (input, init) => {
			const url = requestUrl(input)
			const path = decodeURIComponent(url.pathname.replace("/api/v5/", ""))
			const method = init?.method ?? "GET"
			if (path === "addons/upload/" && method === "POST") {
				const form = init?.body as FormData
				uploadedChannel = form.get("channel")
				const uploaded = form.get("upload")
				if (!(uploaded instanceof Blob)) throw new Error("Expected the upload field to contain a file")
				uploadedHash = new Bun.CryptoHasher("sha256").update(await uploaded.arrayBuffer()).digest("hex")
				return Response.json({ uuid: "test-upload" }, { status: 201 })
			}
			if (path === "addons/upload/test-upload/") {
				return Response.json({ uuid: "test-upload", processed: true, valid: true, validation: {} })
			}
			if (path === `addons/addon/${attachExtensionId}/` && method === "PUT") {
				if (typeof init?.body !== "string") throw new Error("Expected a JSON string body for the version PUT")
				putBody = JSON.parse(init.body) as Record<string, unknown>
				return Response.json({
					guid: attachExtensionId,
					version: { id: 7, edit_url: "https://example.invalid/review" },
				})
			}
			if (path === `addons/addon/${attachExtensionId}/versions/7/` && method === "PATCH") {
				const form = init?.body as FormData
				const source = form.get("source")
				if (!(source instanceof Blob)) throw new Error("Expected the source field to contain a file")
				sourceBytes = await source.text()
				return Response.json({})
			}
			return new Response(`unexpected ${method} ${path}`, { status: 500 })
		}
		globalThis.fetch = mockFetch as typeof fetch
		const id = await uploadExactFirefoxPackage({
			extensionId: attachExtensionId,
			issuer: credentials.issuer,
			secret: credentials.secret,
			zipPath,
			sourcesPath,
			metadata: { name: { "en-US": "Syllune" }, version: { compatibility: ["firefox"] } },
		})
		expect(id).toBe(attachExtensionId)
		expect(uploadedChannel === "listed").toBe(true)
		expect(uploadedHash).toBe(expectedHash)
		expect(putBody).toMatchObject({ version: { upload: "test-upload" } })
		expect(sourceBytes).toBe("reviewer source bytes")
	} finally {
		globalThis.fetch = originalFetch
		await rm(root, { recursive: true, force: true })
	}
})

async function writeFirefoxZip(root: string, id: string) {
	await Bun.write(
		join(root, "manifest.json"),
		JSON.stringify({
			manifest_version: 3,
			version: "0.1.0",
			browser_specific_settings: { gecko: { id } },
		}),
	)
	await Bun.$`zip -q read-aloud-0.1.0-firefox.zip manifest.json`.cwd(root).quiet()
	return join(root, "read-aloud-0.1.0-firefox.zip")
}

test("Firefox package check rejects a wrong permanent ID and missing sources without network calls", async () => {
	const root = await mkdtemp(join(tmpdir(), "firefox-package-check-test-"))
	const originalFetch = globalThis.fetch
	let fetchCalls = 0
	const failingFetch: AmoFetch = async () => {
		fetchCalls++
		return new Response("unexpected network call", { status: 500 })
	}
	globalThis.fetch = failingFetch as typeof fetch
	try {
		const sourcesPath = join(root, "read-aloud-0.1.0-sources.zip")
		await Bun.write(sourcesPath, "reviewer source bytes")
		const wrongIdZip = await writeFirefoxZip(root, "other@example.invalid")
		await expect(assertFirefoxPackage(wrongIdZip, sourcesPath, "0.1.0", attachExtensionId)).rejects.toThrow(
			"does not match",
		)
		const validZip = await writeFirefoxZip(root, attachExtensionId)
		await expect(
			assertFirefoxPackage(validZip, join(root, "missing-sources.zip"), "0.1.0", attachExtensionId),
		).rejects.toThrow("Firefox reviewer sources are missing")
		expect(fetchCalls).toBe(0)
	} finally {
		globalThis.fetch = originalFetch
		await rm(root, { recursive: true, force: true })
	}
})

const addonRequest = (body: unknown) => async () => Response.json(body)

test("existing add-on lookup rejects wrong GUID and missing channel, and maps 404 to undefined", async () => {
	await expect(
		getExistingAddon(
			addonRequest({ guid: "other@example.invalid", channels: ["listed"], previews: [] }),
			attachExtensionId,
		),
	).rejects.toThrow("AMO ID mismatch")
	await expect(
		getExistingAddon(addonRequest({ guid: attachExtensionId, previews: [] }), attachExtensionId),
	).rejects.toThrow("AMO ID mismatch")
	await expect(
		getExistingAddon(async () => new Response("{}", { status: 404 }), attachExtensionId),
	).resolves.toBeUndefined()
})

test("exact Firefox upload rejects invalid packages before any version PUT", async () => {
	const root = await mkdtemp(join(tmpdir(), "firefox-upload-invalid-test-"))
	const originalFetch = globalThis.fetch
	try {
		const zipPath = await writeFirefoxZip(root, attachExtensionId)
		const sourcesPath = join(root, "read-aloud-0.1.0-sources.zip")
		await Bun.write(sourcesPath, "reviewer source bytes")
		let putCalls = 0
		const mockFetch: AmoFetch = async (input, init) => {
			const url = requestUrl(input)
			const path = decodeURIComponent(url.pathname.replace("/api/v5/", ""))
			const method = init?.method ?? "GET"
			if (path === "addons/upload/" && method === "POST") return Response.json({ uuid: "test-upload" }, { status: 201 })
			if (path === "addons/upload/test-upload/")
				return Response.json({
					uuid: "test-upload",
					processed: true,
					valid: false,
					validation: { errors: [{ message: "invalid" }] },
				})
			if (path === `addons/addon/${attachExtensionId}/` && method === "PUT") putCalls++
			return new Response(`unexpected ${method} ${path}`, { status: 500 })
		}
		globalThis.fetch = mockFetch as typeof fetch
		await expect(
			uploadExactFirefoxPackage({
				extensionId: attachExtensionId,
				issuer: credentials.issuer,
				secret: credentials.secret,
				zipPath,
				sourcesPath,
				metadata: { name: { "en-US": "Syllune" }, version: { compatibility: ["firefox"] } },
			}),
		).rejects.toThrow()
		expect(putCalls).toBe(0)
	} finally {
		globalThis.fetch = originalFetch
		await rm(root, { recursive: true, force: true })
	}
})

test("publishFirefox completes against a local AMO mock server", async () => {
	await withFixture(async (root) => {
		const privacyPolicy = "test privacy policy"
		await Bun.write(join(root, "PRIVACY.md"), privacyPolicy)
		for (const name of ["icon-128.png", "voices-english.png", "voices-czech.png"])
			await Bun.write(join(root, "store/assets", name), `${name} bytes`)
		const zipPath = await writeFirefoxZip(root, attachExtensionId)
		await Bun.write(join(root, ".output/read-aloud-0.1.0-firefox.zip"), Bun.file(zipPath))
		await Bun.write(join(root, ".output/read-aloud-0.1.0-sources.zip"), "reviewer source bytes")
		const requests: Array<string> = []
		const addon = {
			guid: attachExtensionId,
			channels: ["listed"],
			icon_url: "https://addons.mozilla.org/static/img/addon_icons/icon.png",
			previews: [
				{ id: 11, position: 1, caption: { "en-US": englishCaption } },
				{ id: 12, position: 2, caption: { "en-US": czechCaption } },
			],
		}
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(req) {
				const url = new URL(req.url)
				const path = decodeURIComponent(url.pathname.replace("/api/v5/", ""))
				const method = req.method
				requests.push(`${method} ${path}`)
				if (path === "accounts/profile/") return Response.json(validProfile)
				if (path === "addons/upload/" && method === "POST") {
					await req.formData().catch(() => undefined)
					return Response.json({ uuid: "test-upload" }, { status: 201 })
				}
				if (path === "addons/upload/test-upload/")
					return Response.json({ uuid: "test-upload", processed: true, valid: true, validation: {} })
				if (
					path === `addons/addon/${attachExtensionId}/` &&
					method === "GET" &&
					url.search.includes("show_source=true")
				)
					return Response.json(addon)
				if (path === `addons/addon/${attachExtensionId}/` && method === "GET") return Response.json(addon)
				if (path === `addons/addon/${attachExtensionId}/` && method === "PUT") {
					await req.json().catch(() => undefined)
					return Response.json({
						guid: attachExtensionId,
						version: { id: 7, edit_url: "https://example.invalid/review" },
					})
				}
				if (path === `addons/addon/${attachExtensionId}/` && method === "PATCH") {
					await req.text().catch(() => undefined)
					return Response.json({})
				}
				if (path === `addons/addon/${attachExtensionId}/versions/7/` && method === "PATCH") {
					await req.formData().catch(() => undefined)
					return Response.json({})
				}
				if (path === `${attachPath}eula_policy/` && method === "GET")
					return Response.json({ privacy_policy: { "en-US": privacyPolicy } })
				if (path === `${attachPath}eula_policy/` && method === "PATCH") {
					await req.json().catch(() => undefined)
					return Response.json({})
				}
				if (path === `${attachPath}previews/` && method === "POST") {
					const form = await req.formData().catch(() => new FormData())
					return Response.json({ id: 99, position: Number(form.get("position") ?? 1) }, { status: 201 })
				}
				if (path.startsWith(`${attachPath}previews/`) && method === "PATCH") return Response.json({})
				return new Response(`unexpected ${method} ${path}`, { status: 500 })
			},
		})
		try {
			await publishFirefox(
				{
					version: "0.1.0",
					extensionId: attachExtensionId,
					issuer: credentials.issuer,
					secret: credentials.secret,
					root,
				},
				{ apiBase: `http://127.0.0.1:${server.port}/api/v5/`, pause: async () => {} },
			)
		} finally {
			await server.stop(true)
		}
		expect(requests).toContain("POST addons/upload/")
		expect(requests).toContain(`PUT addons/addon/${attachExtensionId}/`)
		expect(requests).toContain(`PATCH addons/addon/${attachExtensionId}/versions/7/`)
	})
})
