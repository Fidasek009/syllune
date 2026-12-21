import { buildVersion, parseVersion } from "@@/build/release-version"
import { firefoxMetadata } from "@@/release/firefox-metadata"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { JwtApiAuth, signAddon } from "web-ext/util/submit-addon"

export type AmoCredentials = { issuer: string; secret: string }
export type AmoRequester = (
	path: string,
	method?: string,
	body?: FormData | Record<string, unknown>,
) => Promise<Response>
export type AmoFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
type Deps = {
	apiBase?: string
	fetchFn?: AmoFetch
	pause?: (ms: number) => Promise<unknown>
	now?: () => number
}
type Addon = {
	[key: string]: unknown
	guid: string
	channels?: Array<string>
	icon_url?: string
	previews: Array<{ id: number; position: number; caption?: Record<string, string> }>
}
type AddonPreview = Addon["previews"][number]

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isAddonPreview(value: unknown): value is AddonPreview {
	if (!isRecord(value)) return false
	const caption: unknown = value["caption"]
	return (
		typeof value["id"] === "number" &&
		typeof value["position"] === "number" &&
		(caption === undefined || (isRecord(caption) && Object.values(caption).every((item) => typeof item === "string")))
	)
}

function isAddon(value: unknown): value is Addon {
	return (
		isRecord(value) &&
		typeof value["guid"] === "string" &&
		Array.isArray(value["previews"]) &&
		value["previews"].every(isAddonPreview)
	)
}

const apiBaseDefault = "https://addons.mozilla.org/api/v5/"
const addonPath = (extensionId: string) => `addons/addon/${encodeURIComponent(extensionId)}/`

export function createAmoRequester(credentials: AmoCredentials, deps: Deps = {}): AmoRequester {
	const { apiBase = apiBaseDefault, fetchFn = fetch, pause = Bun.sleep, now = Date.now } = deps
	const auth = new JwtApiAuth({ apiKey: credentials.issuer, apiSecret: credentials.secret })
	const retryDeadline = now() + 75 * 60_000
	let lastWrite = 0
	return async (path, method = "GET", body) => {
		if (method !== "GET") {
			const wait = Math.max(0, lastWrite + 21_000 - now())
			if (wait > 0) await pause(wait)
		}
		for (let attempt = 0; ; attempt++) {
			if (method !== "GET") lastWrite = now()
			let payload: string | FormData | undefined
			if (body instanceof FormData) payload = body
			else if (body) payload = JSON.stringify(body)
			const response = await fetchFn(new URL(path, apiBase), {
				method,
				headers: {
					Authorization: await auth.getAuthHeader(),
					Accept: "application/json",
					...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : undefined),
				},
				...(payload !== undefined ? { body: payload } : undefined),
				redirect: "error",
				signal: AbortSignal.timeout(60_000),
			})
			// 429 is an explicit rejection, safe to retry; ambiguous failures are not.
			if (response.status === 429 && attempt < 5) {
				const retryAfter = response.headers.get("Retry-After")
				const seconds = retryAfter === null ? Number.NaN : Number(retryAfter)
				let delay = 60_000 * (attempt + 1)
				if (Number.isFinite(seconds) && seconds >= 0) delay = seconds * 1000
				else if (retryAfter !== null && retryAfter !== "" && Number.isFinite(Date.parse(retryAfter)))
					delay = Math.max(0, Date.parse(retryAfter) - now())
				if (now() + delay <= retryDeadline) {
					await response.body?.cancel()
					console.log(`AMO rate limit; retrying ${method} ${path} in ${Math.ceil(delay / 1000)}s`)
					await pause(delay)
					continue
				}
			}
			if (!response.ok && !(method === "GET" && response.status === 404))
				throw new Error(
					`AMO ${method} ${path} failed (HTTP ${response.status}, Retry-After: ${response.headers.get("Retry-After") ?? "none"}); check account access and configuration`,
				)
			return response
		}
	}
}

// Public lookup can succeed with bad credentials; authenticate first.
export async function assertAmoCredentials(request: AmoRequester) {
	const profileResponse = await request("accounts/profile/")
	if (!profileResponse.ok) throw new Error("AMO account profile was not found")
	const profileJson: unknown = await profileResponse.json()
	const profile = isRecord(profileJson) ? profileJson : {}
	// AMO returns an ISO timestamp here, despite docs saying boolean.
	const acceptedAt: unknown = profile["read_dev_agreement"]
	if (!Number.isInteger(profile["id"]) || typeof acceptedAt !== "string" || !Number.isFinite(Date.parse(acceptedAt)))
		throw new Error("Complete AMO account setup and accept Mozilla's developer agreement first")
}

export async function getExistingAddon(request: AmoRequester, extensionId: string) {
	const detail = await request(`${addonPath(extensionId)}?show_source=true`)
	if (!detail.ok) return undefined
	const existingJson: unknown = await detail.json()
	if (!isAddon(existingJson) || existingJson.guid !== extensionId || !Array.isArray(existingJson.channels))
		throw new Error("AMO ID mismatch or account lacks access to this add-on's publishing details")
	return existingJson
}

export async function assertFirefoxPackage(zipPath: string, sourcesPath: string, version: string, extensionId: string) {
	if (!(await Bun.file(sourcesPath).exists())) throw new Error("Firefox reviewer sources are missing")
	if (!(await Bun.file(zipPath).exists())) throw new Error("Firefox package is missing")
	const manifestJson: unknown = JSON.parse(await Bun.$`unzip -p ${zipPath} manifest.json`.quiet().text())
	const manifest = isRecord(manifestJson) ? manifestJson : {}
	const settingsJson: unknown = manifest["browser_specific_settings"]
	const settings = isRecord(settingsJson) ? settingsJson : {}
	const geckoJson: unknown = settings["gecko"]
	const gecko = isRecord(geckoJson) ? geckoJson : {}
	if (manifest["manifest_version"] !== 3 || manifest["version"] !== version || gecko["id"] !== extensionId)
		throw new Error("Firefox package version or permanent ID does not match publishing configuration")
}

// Mozilla's client uploads the given file as-is; the CI ZIP bytes reach AMO unchanged.
export async function uploadExactFirefoxPackage(options: {
	extensionId: string
	issuer: string
	secret: string
	zipPath: string
	sourcesPath: string
	metadata: Record<string, unknown>
	apiBase?: string
}) {
	const temp = await mkdtemp(join(tmpdir(), "read-aloud-amo-"))
	try {
		const result = await signAddon({
			apiKey: options.issuer,
			apiSecret: options.secret,
			amoBaseUrl: options.apiBase ?? apiBaseDefault,
			id: options.extensionId,
			xpiPath: options.zipPath,
			downloadDir: temp,
			channel: "listed",
			savedUploadUuidPath: join(temp, "upload.json"),
			metaDataJson: options.metadata,
			submissionSource: options.sourcesPath,
			validationCheckTimeout: 300_000,
			// AMO controls approval/publication; don't wait for review.
			approvalCheckTimeout: 0,
			userAgentString: "read-aloud-release/web-ext",
		})
		if (result.id !== options.extensionId) throw new Error("AMO returned a different permanent extension ID")
		return result.id
	} finally {
		await rm(temp, { recursive: true, force: true })
	}
}

// Writes only what differs from the listing AMO already has, so a rerun after a
// partial failure does not spend AMO's write quota on unchanged fields.
export async function attachListingAssets(
	request: AmoRequester,
	options: {
		extensionId: string
		listing: Record<string, unknown>
		privacyPolicy: string
		iconPath: string
		screenshots: Array<{ path: string; language: string }>
	},
) {
	const path = addonPath(options.extensionId)
	const currentJson: unknown = await (await request(path)).json()
	if (!isAddon(currentJson))
		throw new Error("AMO ID mismatch or account lacks access to this add-on's publishing details")
	const current = currentJson
	if (current.guid !== options.extensionId)
		throw new Error("AMO ID mismatch or account lacks access to this add-on's publishing details")
	const existingValues = new Map(Object.entries(current))
	const changes = Object.fromEntries(
		Object.entries(options.listing).filter(([key, value]) => !isDeepStrictEqual(existingValues.get(key), value)),
	)
	if (Object.keys(changes).length) await request(path, "PATCH", changes)
	const policyResponse = await request(`${path}eula_policy/?show_source=true`)
	const policyJson: unknown = policyResponse.ok ? await policyResponse.json() : {}
	const policy = isRecord(policyJson) ? policyJson : {}
	const privacyJson: unknown = policy["privacy_policy"]
	const privacyPolicy = isRecord(privacyJson) ? privacyJson["en-US"] : undefined
	if (privacyPolicy !== options.privacyPolicy)
		await request(`${path}eula_policy/`, "PATCH", { privacy_policy: { "en-US": options.privacyPolicy } })
	// Uploaded icons use /addon_icons/, defaults /addon-icons/.
	if (!current.icon_url?.includes("/addon_icons/")) {
		const icon = new FormData()
		icon.set("icon", Bun.file(options.iconPath), "icon-128.png")
		await request(path, "PATCH", icon)
	}
	// The PATCHes above may have changed AMO's listing; match screenshots against a fresh snapshot.
	const refreshedJson: unknown = await (await request(path)).json()
	if (!isAddon(refreshedJson) || refreshedJson.guid !== options.extensionId)
		throw new Error("AMO ID mismatch or account lacks access to this add-on's publishing details")
	const previews = refreshedJson.previews
	for (const [index, screenshot] of options.screenshots.entries()) {
		const position = index + 1
		let preview = previews.find((item) => item.position === position)
		if (!preview) {
			const image = new FormData()
			image.set("image", Bun.file(screenshot.path), basename(screenshot.path))
			image.set("position", String(position))
			const previewJson: unknown = await (await request(`${path}previews/`, "POST", image)).json()
			preview = isAddonPreview(previewJson) ? previewJson : undefined
		}
		if (preview === undefined || !Number.isInteger(preview.id)) throw new Error("AMO returned an invalid screenshot ID")
		const caption = `Choose ${screenshot.language === "English" ? "an" : "a"} ${screenshot.language} voice before downloading it.`
		if (preview.caption?.["en-US"] !== caption)
			await request(`${path}previews/${preview.id}/`, "PATCH", { caption: { "en-US": caption }, position })
	}
}

export async function publishFirefox(
	options: {
		version: string
		extensionId: string
		issuer: string
		secret: string
		root?: string
		metadata?: Record<string, unknown>
	},
	deps: Deps = {},
) {
	const { version, extensionId, issuer, secret, root = process.cwd() } = options
	parseVersion(version, true)
	if (!extensionId || !issuer || !secret) throw new Error("Firefox ID and AMO API issuer/secret are required")
	const zip = join(root, `.output/read-aloud-${version}-firefox.zip`)
	const sources = join(root, `.output/read-aloud-${version}-sources.zip`)
	await assertFirefoxPackage(zip, sources, version, extensionId)
	const metadata = options.metadata ?? (await firefoxMetadata(version, root))
	const privacy = await Bun.file(join(root, "PRIVACY.md")).text()
	const screenshots = [
		["voices-english.png", "English"],
		["voices-czech.png", "Czech"],
	] as const
	for (const file of ["icon-128.png", ...screenshots.map(([name]) => name)])
		if (!(await Bun.file(join(root, "store/assets", file)).exists())) throw new Error(`Missing store asset: ${file}`)
	const request = createAmoRequester({ issuer, secret }, deps)
	await assertAmoCredentials(request)
	await getExistingAddon(request, extensionId)
	// PUT creates or updates the version, including the listing metadata.
	await uploadExactFirefoxPackage({
		extensionId,
		issuer,
		secret,
		zipPath: zip,
		sourcesPath: sources,
		metadata,
		...(deps.apiBase && { apiBase: deps.apiBase }),
	})
	const pause = deps.pause ?? Bun.sleep
	// The submission client shares AMO's write quota; wait out its burst window.
	await pause(61_000)
	const { version: _, ...listing } = metadata
	await attachListingAssets(request, {
		extensionId,
		listing,
		privacyPolicy: privacy,
		iconPath: join(root, "store/assets/icon-128.png"),
		screenshots: screenshots.map(([file, language]) => ({
			path: join(root, "store/assets", file),
			language,
		})),
	})
	console.log(`Firefox ${version} and reviewer sources submitted to AMO; listing, privacy and artwork configured.`)
}

if (import.meta.main) {
	const [mode, metadataPath] = process.argv.slice(2)
	if (mode !== "--check-auth" && mode !== "--publish") throw new Error("Explicit --check-auth or --publish is required")
	const version = buildVersion()
	const extensionId = process.env.FIREFOX_EXTENSION_ID ?? ""
	const issuer = process.env.FIREFOX_JWT_ISSUER ?? ""
	const secret = process.env.FIREFOX_JWT_SECRET ?? ""
	if (!extensionId || !issuer || !secret) throw new Error("Firefox ID and AMO API issuer/secret are required")
	const root = process.cwd()
	if (mode === "--check-auth") {
		parseVersion(version)
		await assertFirefoxPackage(
			join(root, `.output/read-aloud-${version}-firefox.zip`),
			join(root, `.output/read-aloud-${version}-sources.zip`),
			version,
			extensionId,
		)
		const request = createAmoRequester({ issuer, secret })
		await assertAmoCredentials(request)
		const existing = await getExistingAddon(request, extensionId)
		console.log(
			existing
				? "Firefox credentials and existing listing access verified. No uploads or submissions."
				: "Firefox credentials verified. No listing exists; the first release will create it. No uploads or submissions.",
		)
	} else {
		parseVersion(version, true)
		if (process.env.GITHUB_REF_TYPE !== "tag" || process.env.GITHUB_REF_NAME !== `v${version}`)
			throw new Error("Publishing requires the matching release tag")
		let metadata: Record<string, unknown> | undefined
		if (metadataPath) {
			const metadataJson: unknown = JSON.parse(await Bun.file(metadataPath).text())
			if (!isRecord(metadataJson)) throw new Error("Firefox publishing metadata must be a JSON object")
			metadata = metadataJson
		}
		await publishFirefox({
			version,
			extensionId,
			issuer,
			secret,
			...(metadata && { metadata }),
		})
	}
}
