# Contributing to Syllune

The [README](README.md) introduces the product. [AGENTS.md](AGENTS.md) states the product principles and working rules. The [product brief](docs/product-brief.md) records agreed behavior. [Known issues](docs/known-issues.md) records verification work that remains.

## Load a development build

Build with the scripts in [package.json](package.json). In Chrome, load `.output/chrome-mv3/` as an unpacked extension in developer mode. In Firefox, use `about:debugging` for a temporary build; a normal installation needs an AMO-signed package.

Keep the permanent extension IDs, storage keys, and release archive names stable. A successful build does not prove store or product acceptance.

## Development

Use the Bun version that `package.json` pins. Bun is development tooling only; the finished extension must not require Bun or a companion app.

```sh
bun install --frozen-lockfile
```

Install dependencies (or run the `prepare` script) before type checks on a fresh checkout. Installation generates `.wxt/`, which the typecheck configuration extends. Use `dev` or `dev:firefox` while developing. Builds write to `.output/`. The `format` script uses [bunfig.toml](bunfig.toml).

Never download a model automatically. A download must be a deliberate user action, never a side effect of opening or installing the extension.

## Technical notes

Model management and the [preview production](voice-previews/README.md) both derive from the complete catalog in `src/speech/catalog.ts`. The catalog covers every language and quality variant. Previews are hosted separately and fetched only when the user presses Listen for a voice. The `catalog:update` script runs the gated test in `tests/catalog-update.test.ts` (`CATALOG_UPDATE=1`), which refreshes pinned metadata from the upstream catalog; it downloads no model weights.

The extension uses a Piper-based speech implementation. [Engineering guidance](docs/engineering.md) describes the approach and the gates that remain open.

## Licensing

Original project code is [MIT](LICENSE) in the combined bundle. Third-party runtime files, model weights, and voice and preview assets keep their own licenses. [NOTICE.md](NOTICE.md) states the bundle terms; the [licensing checklist](docs/licensing.md) records the open questions.

```sh
bun test tests/license-materials.test.ts
```

A passing run verifies the supplied license and source materials. It does not prove release readiness.

## Browser checks

Chrome e2e specs are Playwright Test suites in `e2e/*.spec.ts` (configuration: `playwright.config.ts`, fixtures: `e2e/fixtures.ts`, top-level helpers: `e2e/observe-context-menu.ts`, `e2e/observe-pdf-indexing.ts`, `e2e/observe-player-audio.ts`, `e2e/page-script.ts`, plus the Bun.build entrypoint page fixtures (`*.page.ts`, bundled and run inside the extension page): `e2e/continuous-web.page.ts`, `e2e/render-voice-preview.page.ts`, `e2e/voice-fixtures.page.ts`, and `e2e/pdf-speech.page.ts`). Check functions live in the spec files that use them. On a fresh machine, install Chromium once with `bun --bun run playwright install chromium`; `e2e/fixtures.ts` launches it with `channel: "chromium"` and has no `chromeExecutable` fallback.

```sh
bun run test:e2e
```

CI runs the same command. Do not run the tests directly through `bunx`; the install above only provisions browser binaries. The e2e helpers use Bun globals and need the Bun runtime that `bun run` provides.

- `e2e/product.spec.ts` needs `bun run build` first; its `requireBuild` check fails when `.output/chrome-mv3/manifest.json` is missing. It needs working audio output. Each probe downloads a voice deliberately and deletes it again.
- `e2e/previews.spec.ts` streams catalog previews only after Listen is pressed, and checks that no preview request happens before then.
- `e2e/pdf.spec.ts` shows that PDFs render and the extension maps PDF text; it does not cover full speech acceptance. It defines the cached thesis path and `PDF_SOURCE_URL`; flags such as `PDF_CHECK_SPEECH` and `PDF_LOCAL` keep their names. [Engineering benchmarks](docs/engineering.md#pdf-benchmarks) state the limits of this evidence. The test does not click the native permission dialog. In a normal browser, the new PDF tab may ask for access to the PDF's site. That is optional site access, not an all-sites grant at installation.
- `e2e/continuous.spec.ts` checks continuous selections in Chrome without downloading voices or using a cached thesis. It checks the installed web menu and player transport, extraction of oversized web pages, PDF selection before later pages are indexed, replacement, and word highlighting. It uses simulated menu events and a generated three-page PDF. It does not measure synthesis, audible continuity, native menu activation, or latency on a target device.

## Voice management

The voice page shows the full pinned catalog in `src/speech/catalog.ts`. Download is explicit. Candidates that need unsupported pronunciation engines are excluded from new downloads; older downloaded copies of those voices can still be deleted.

## Local diagnostics

Read timing and backend diagnostics in the extension page's developer console (no reading text is included):

```js
await browser.storage.local.get("lastSpeechPerformance")
```

Use `chrome` instead of `browser` in Chrome. Do not treat one VM run as a benchmark.

## CI and publishing

A pushed stable `vX.Y.Z` tag is the sole version authority for both browser manifests and all archives. Do not bump the package version or create a GitHub release by hand. [Release engineering](docs/releasing.md) owns the CI, store submission, and GitHub release flows.

Each release attaches a store package with artwork, screenshots, listing and privacy copy, and icon source. See [store package](store/listing.md). Complete the store accounts and credentials, license work, and product acceptance before publishing for real. See also the [privacy policy](PRIVACY.md) and the [reviewer build instructions](SOURCE_CODE_REVIEW.md).
