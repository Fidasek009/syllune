import type { browser } from "wxt/browser"

import { playbackCopy } from "@/playback/copy.ts"
import { assert, waitFor } from "@@/tools/shared/harness.ts"

import { failNextPlaybackInBrowser } from "./checks/player-controls.ts"

// Drivers receive typed page functions. Chrome passes them to page.evaluate;
// Firefox serializes them through pageScript.
export type RecoveryDriver = {
	player<T>(operation: () => T | Promise<T>): Promise<T>
	source<T>(operation: (selector: string) => T | Promise<T>, selector: string): Promise<T>
	pressPlay(): Promise<void>
	readSelectionFromMenu(): Promise<void>
}
export type SelectionScope = {
	text: string
	session: string
}

// Keep the functions below self-contained. TypeScript checks them here. Drivers serialize their text unchanged.
function playerState() {
	const play = document.querySelector<HTMLButtonElement>("#play")
	const next = document.querySelector<HTMLButtonElement>("#next")
	const status = document.querySelector<HTMLElement>("#status")
	if (!play || !next || !status) throw new Error("Playback controls are missing")
	return {
		status: status.textContent,
		canRetry: !play.disabled,
		playLabel: play.getAttribute("aria-label"),
		nextDisabled: next.disabled,
		session: location.hash,
	}
}

async function currentScope() {
	const fixture = window as Window & typeof globalThis & { browser?: typeof browser; chrome?: typeof browser }
	const extension = fixture.browser ?? fixture.chrome
	if (!extension) throw new Error("Extension runtime is unavailable")
	const response: unknown = await extension.runtime.sendMessage({
		type: "reader",
		session: location.hash.slice(1),
		command: "document",
	})
	if (response == null || typeof response !== "object" || !("text" in response) || typeof response.text !== "string")
		throw new Error("Reader did not return its current scope")
	return response.text
}

function selectSource(selector: string) {
	const element = document.querySelector(selector)
	const selection = window.getSelection()
	if (!element || !selection) throw new Error("Source selection fixture is unavailable")
	selection.selectAllChildren(element)
	const text = selection.toString()
	if (!text.trim()) throw new Error("Source selection fixture is empty")
	return text
}

const readState = (driver: RecoveryDriver) => driver.player<ReturnType<typeof playerState>>(playerState)
const readScope = (driver: RecoveryDriver) => driver.player<string>(currentScope)

async function failAndCheckRetry(driver: RecoveryDriver) {
	await driver.player(failNextPlaybackInBrowser)
	const failed = await waitFor(
		() => readState(driver),
		(state) => state.status === playbackCopy.failed,
	)
	assert(failed.canRetry, "Playback failure disabled Play instead of offering recovery")
}

async function assertScope(driver: RecoveryDriver, scope: SelectionScope) {
	await waitFor(
		() => readScope(driver),
		(text) => text === scope.text,
	)
	assert((await readState(driver)).session === scope.session, "Selection recovery replaced the existing reader")
}

export async function recoverSelectionAfterFailure(
	driver: RecoveryDriver,
	selector: string,
	afterFailure?: () => Promise<void>,
): Promise<SelectionScope> {
	const session = (await readState(driver)).session
	await failAndCheckRetry(driver)
	await afterFailure?.()
	const text = await driver.source<string>(selectSource, selector)
	await driver.pressPlay()
	const scope = { text, session }
	await assertScope(driver, scope)
	return scope
}

// Confirmed Overlay Play rule (AGENTS.md): after a selection finishes, Play
// continues into the following text and never repeats the selection; the
// selection replays only when no readable text follows. Both fixtures have
// following text, so Play must replace the finished selection scope with the
// continuation instead of replaying the selection.
export async function verifySelectionContinuation(driver: RecoveryDriver, scope: SelectionScope) {
	const ended = await waitFor(
		() => readState(driver),
		(state) => state.status === "Finished",
	)
	assert(ended.nextDisabled, "Selection continued beyond its final sentence")
	await driver.pressPlay()
	await waitFor(
		() => readState(driver),
		(state) => state.playLabel === "Pause",
	)
	const continuation = await waitFor(
		() => readScope(driver),
		(text) => text.trim() !== "" && text !== scope.text,
	)
	assert(
		!continuation.includes(scope.text),
		"Play replayed the finished selection instead of continuing into the following text",
	)
	assert((await readState(driver)).session === scope.session, "Selection continuation replaced the existing reader")
	return continuation
}

export async function recoverSelectionFromMenu(driver: RecoveryDriver, selector: string) {
	const session = (await readState(driver)).session
	await failAndCheckRetry(driver)
	const text = await driver.source<string>(selectSource, selector)
	await driver.readSelectionFromMenu()
	const recovered = await waitFor(
		() => readState(driver),
		(state) => state.status === "Reading" || state.status === "Press Play to start listening.",
	)
	if (recovered.status === "Press Play to start listening.") await driver.pressPlay()
	await waitFor(
		() => readState(driver),
		(state) => state.playLabel === "Pause",
	)
	await assertScope(driver, { text, session })
}
