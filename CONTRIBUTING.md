# Contributing to Syllune

The [README](README.md) introduces the product. [AGENTS.md](AGENTS.md) states the product principles and the working rules. The [product brief](docs/product-brief.md) records the agreed behavior; [Known issues](docs/known-issues.md) records the verification work that remains.

## Load a development build

You build the extension with the scripts in [package.json](package.json). In Chrome, you load `.output/chrome-mv3/` as an unpacked extension in developer mode. In Firefox, you use `about:debugging` to load a temporary development build; a normal installation needs an AMO-signed package. A successful build does not prove store acceptance or product acceptance. You keep the permanent extension IDs, storage keys and release archive names stable.

## Development

You use the version of Bun that `package.json` pins. Bun provides the runtime. Bun also manages dependencies and runs the tests, the type checks, the formatter, the linter and the tooling. Bun runs the WXT build.

```sh
bun install --frozen-lockfile
```

You then run the scripts in `package.json` (`typecheck`, `test`, `lint`, `format:check`, `build`, `build:firefox`). On a fresh checkout, you install dependencies, or you run the `prepare` script, before you run the type checks. The installation generates `.wxt/`; the typecheck configuration extends that directory.

For development, you use the `dev` script or the `dev:firefox` script. The build writes the generated browser packages to `.output/`. The `format` script uses the preferences in [bunfig.toml](bunfig.toml).

Bun is development tooling only. The finished extension must not require users to install Bun. The finished extension must not require users to install a companion application. A model download must be a deliberate action by the user. A model download must never happen as a side effect of opening the extension or installing the extension.

## Technical notes

Model management derives from the complete catalog. The [original preview production](voice-previews/README.md) also derives from that same catalog. The catalog covers every language and every quality variant. The project hosts the preview recordings separately. The extension fetches a preview recording only when you press the play icon for a voice. The `catalog:update` script refreshes the pinned metadata from the upstream catalog; that script downloads no model weights.

The extension uses a Piper-based speech implementation. [Engineering guidance](docs/engineering.md) describes the chosen approach and the gates that remain open.

## Licensing

The original project code uses the [MIT](LICENSE) license. The original files remain MIT in the combined bundle. Third-party runtime files, model weights and voice and preview assets keep their own licenses. [NOTICE.md](NOTICE.md) states the bundle terms and the obligations that follow from those terms. The [licensing checklist](docs/licensing.md) records the open questions about models and previews. You run `bun test tests/license-materials.test.ts` to verify the license and source materials that the project supplies; a passing run does not prove that the extension is ready for release.

## Browser checks

The Chrome e2e specs are Playwright Test suites in `e2e/*.spec.ts`. The configuration is `playwright.config.ts`, and the shared fixtures are in `e2e/fixtures.ts`. Shared checks live in `e2e/support/checks/`, and the shared harness lives in `tools/shared/`. On a fresh machine, install Chromium once with `bunx playwright install chromium` (about 170 MB). An existing build under `~/.cache/ms-playwright/` also works; `tools/shared/extension-browser.ts` finds it through its `chromeExecutable` fallback. Run the Chrome specs with `bun run test:e2e`. CI runs the same command. Do not run Playwright directly through `bunx`; the shared harness uses Bun globals and needs the Bun runtime that `bun run` provides.

The Firefox legs are `bun:test` suites in `e2e/*.firefox.test.ts`. Run them with `bun run test:e2e:firefox`. They need geckodriver, a display, and working audio output, so you run them by hand only. They do not run in CI. They also need a prior build.

- The suite in `e2e/product.spec.ts` is part of the Playwright Test product suite. It needs `bun run build` first; its `requireBuild` check fails the suite when `.output/chrome-mv3/manifest.json` is missing. It needs working audio output. Each probe downloads a voice deliberately and deletes that voice again. On Linux, `tools/with-test-audio.ts` is the PulseAudio test-sink helper for local runs. You run it as `bun tools/with-test-audio.ts <command>`. It installs no system service. It is never part of the extension. It needs the provisioned test-audio fixture under `.cache/test-audio/`; without that fixture it stops with an error.
- The Playwright run also includes `e2e/previews.spec.ts`. That suite streams catalog previews only after you press Listen, and it checks that no preview request happens before then.
- The PDF suite in `e2e/pdf.spec.ts` provides evidence that PDFs render and that the extension maps PDF text. It does not cover full speech acceptance. That file defines the cached thesis path and `PDF_SOURCE_URL`; its environment flags, such as `PDF_CHECK_SPEECH`, keep their names. [Engineering benchmarks](docs/engineering.md#pdf-benchmarks) state the exact limits of this evidence. The test does not click the native permission dialog in the browser. In a normal browser, the new PDF tab may ask you for access to the site of the PDF. That request is optional site access. It is not an all-sites grant at installation time.
- The suite in `e2e/continuous.spec.ts` checks continuous selections in Chrome. It downloads no voices for this check. It uses no cached thesis for this check. The Firefox version is `e2e/continuous.firefox.test.ts`, which runs through `bun run test:e2e:firefox`. The suite checks the installed web menu and the player transport. It checks the extraction of oversized web pages. It checks PDF selection before the extension indexes later pages. It checks replacement and word highlighting. It uses simulated menu events and a generated three-page PDF. It does not measure speech synthesis. It does not measure audible continuity, native menu activation or latency on a target device.

## Voice management

The voice page shows the full pinned catalog in `src/speech/catalog.ts`. You download a voice by an explicit action. Syllune excludes candidates that need unsupported pronunciation engines from new downloads; you can still delete older downloaded copies of those voices.

## Local diagnostics

You can read local timing diagnostics and backend diagnostics in the developer console of the extension page. You run `await browser.storage.local.get("lastSpeechPerformance")`. You use `chrome` instead of `browser` in Chrome. The diagnostics contain no reading text. You must not treat one VM run as a benchmark.

## CI and publishing

A pushed stable `vX.Y.Z` tag is the sole version authority for both browser manifests and for all archives. [Release engineering](docs/releasing.md) owns the CI flow, the store submission flow and the GitHub release flow. You do not need to bump the package version. You do not create a GitHub release by hand. Each release attaches a store package. That package contains artwork, screenshots, listing and privacy copy, and the icon source. You can read about that package in [store package](store/listing.md). You complete the store accounts and credentials, the existing license work and the existing product acceptance work before you publish the extension for real. You can also read the [privacy policy](PRIVACY.md) and the [reviewer build instructions](SOURCE_CODE_REVIEW.md).
