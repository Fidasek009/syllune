import { browser } from "wxt/browser"

/** Permission prompts stay attached to trusted clicks; every pending UI wait is abortable. */
function askAccess({
	status,
	signal,
	message,
	label,
	fallback,
	request,
}: {
	status: HTMLElement
	signal: AbortSignal
	message: string
	label: string
	fallback?: string
	request: (explain: (message: string) => void) => Promise<Response | undefined>
}): Promise<Response | undefined> {
	signal.throwIfAborted()
	const explanation = document.createTextNode(message)
	const allow = document.createElement("button")
	allow.textContent = label
	const actions = document.createElement("span")
	actions.className = "status-actions"
	actions.append(allow)
	status.replaceChildren(explanation, actions)
	return new Promise((resolve, reject) => {
		const abort = () => {
			cleanup()
			reject(signal.reason)
		}
		const finish = (response: Response | undefined) => {
			cleanup()
			resolve(response)
		}
		const onAlternative = () => finish(undefined)
		const onAllow = () => {
			allow.disabled = true
			void (async () => {
				try {
					const response = await request((note) => {
						explanation.textContent = note + " "
					})
					if (response) finish(response)
				} catch {
					explanation.textContent = "Access could not be granted. Check your browser’s extension settings. "
				} finally {
					allow.disabled = false
					allow.textContent = "Try again"
				}
			})()
		}
		const cleanup = () => {
			signal.removeEventListener("abort", abort)
			allow.removeEventListener("click", onAllow)
			alternative?.removeEventListener("click", onAlternative)
		}
		let alternative: HTMLButtonElement | undefined
		if (fallback) {
			alternative = document.createElement("button")
			alternative.textContent = fallback
			alternative.addEventListener("click", onAlternative)
			actions.append(alternative)
		}
		signal.addEventListener("abort", abort, { once: true })
		allow.addEventListener("click", onAllow)
	})
}

async function chooseFile(status: HTMLElement, signal: AbortSignal): Promise<Response> {
	signal.throwIfAborted()
	const explanation = document.createElement("span")
	explanation.textContent =
		import.meta.env.BROWSER === "firefox"
			? "Firefox cannot read local PDFs directly. Choose this PDF to read it here."
			: "Chrome needs a one-time setting to open local PDFs directly. Choose this PDF to read it now."
	const input = document.createElement("input")
	input.type = "file"
	input.accept = "application/pdf,.pdf"
	input.setAttribute("aria-label", "Choose PDF")
	input.hidden = true
	const choose = document.createElement("button")
	choose.textContent = "Choose PDF"
	const onChoose = () => input.click()
	choose.addEventListener("click", onChoose)
	const actions = document.createElement("span")
	actions.className = "status-actions"
	actions.append(choose)
	status.replaceChildren(explanation, actions, input)
	let settings: HTMLButtonElement | undefined
	const onSettings = () => {
		void browser.tabs.create({ url: `chrome://extensions/?id=${browser.runtime.id}` }).catch(() => undefined)
		explanation.textContent =
			"Turn on “Allow access to file URLs”. Chrome reloads Syllune when the switch changes, so reopen this PDF."
	}
	if (import.meta.env.BROWSER !== "firefox") {
		settings = document.createElement("button")
		settings.textContent = "Open settings"
		settings.addEventListener("click", onSettings)
		actions.append(settings)
	}
	const stop = () => {
		input.removeEventListener("change", onFileChange)
		choose.removeEventListener("click", onChoose)
		settings?.removeEventListener("click", onSettings)
	}
	let resolveFile!: (selected: File) => void
	const onFileChange = () => {
		const selected = input.files?.[0]
		if (!selected) return
		signal.removeEventListener("abort", abortFile)
		stop()
		resolveFile(selected)
	}
	const abortFile = () => {
		stop()
		rejectFile(signal.reason)
	}
	let rejectFile!: (reason: unknown) => void
	const file = await new Promise<File>((resolve, reject) => {
		resolveFile = resolve
		rejectFile = reject
		signal.addEventListener("abort", abortFile, { once: true })
		input.addEventListener("change", onFileChange)
	})
	status.textContent = "Opening PDF…"
	return new Response(file)
}

async function localPdf(url: URL, signal: AbortSignal, status: HTMLElement): Promise<Response> {
	const read = () => fetch(url, { signal })
	try {
		const response = await read()
		if (response.ok) return response
	} catch {
		signal.throwIfAborted()
	}
	if (import.meta.env.BROWSER !== "firefox" && (await browser.extension.isAllowedFileSchemeAccess())) {
		// Chrome only accepts the optional file host grant after the user enabled
		// file access in its settings; then one click persists direct opening.
		const response = await askAccess({
			status,
			signal,
			message: "Allow Syllune to read local PDFs directly?",
			label: "Allow and open PDF",
			fallback: "Choose PDF instead",
			async request(explain) {
				if (!(await browser.permissions.request({ origins: ["file:///*"] }))) {
					explain("Local PDF access was not granted.")
					return undefined
				}
				try {
					const attempt = await read()
					if (attempt.ok) return attempt
				} catch {
					signal.throwIfAborted()
				}
				explain("The browser could not read this PDF.")
				return undefined
			},
		})
		if (response) {
			status.textContent = "Opening PDF…"
			return response
		}
	}
	// Local-file access itself is a manual browser setting. Without it, offer the
	// file the browser can share.
	return chooseFile(status, signal)
}

export async function fetchPdf(url: URL, signal: AbortSignal, status: HTMLElement): Promise<Response> {
	if (url.protocol === "file:") return localPdf(url, signal, status)
	const load = () =>
		fetch(url, {
			credentials: "include",
			referrerPolicy: "no-referrer",
			signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
		})
	try {
		return await load()
	} catch (cause) {
		signal.throwIfAborted()
		const origins = [`${url.protocol}//${url.hostname}/*`]
		if (await browser.permissions.contains({ origins }))
			throw new Error("The PDF could not be reached. Check your connection and the original PDF tab, then try again.", {
				cause,
			})
		// activeTab belongs to the source tab; a new reader needs its own host grant.
		const response = await askAccess({
			status,
			signal,
			message: `Allow access to ${url.hostname} to open this PDF.`,
			label: "Allow access and open PDF",
			async request(explain) {
				if (!(await browser.permissions.request({ origins }))) {
					explain(`Access to ${url.hostname} is needed to open this PDF.`)
					return undefined
				}
				try {
					return await load()
				} catch {
					signal.throwIfAborted()
					explain("The PDF could not be reached. Open it on its original site, then try again.")
					return undefined
				}
			},
		})
		if (!response) throw new Error("The PDF could not be opened.", { cause })
		status.textContent = "Opening PDF…"
		return response
	}
}
