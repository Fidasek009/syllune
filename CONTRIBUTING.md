# Contributing to Syllune

See the [README](README.md) for the product introduction and [AGENTS.md](AGENTS.md) for product principles and working rules. The [product brief](docs/product-brief.md) records agreed behavior; [acceptance status](docs/feasibility-status.md) records remaining verification work.

## Load a development build

Build with the commands below, then load `.output/chrome-mv3/` as an unpacked extension in Chrome developer mode. In Firefox, use `about:debugging` for a temporary development build; normal installation requires an AMO-signed package. A successful build does not establish store or product acceptance.

Keep permanent extension IDs, storage keys and release archive names stable.

## Development

Use **Bun 1.5.0**. `package.json` pins the exact version and `@types/bun` tracks it; bump both together. The runtime, dependency management, tests, type checks, formatter, linter, and tooling all use Bun. WXT's framework build runs under Bun.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run lint
bun run format:check
bun run build
bun run build:firefox
```

`bun install` runs `wxt prepare`, which generates `.wxt/`; the typecheck config extends it, so run install (or `bun run prepare`) before typechecking on a fresh checkout. Tests and probes resolve the `@/` alias from the checked-in `tsconfig.json` paths.

For development, use `bun run dev` or `bun run dev:firefox`. Generated browser packages go in `.output/`. `bun run format` applies the preferences in [bunfig.toml](bunfig.toml).

Bun is development tooling; the finished extension must not require users to install Bun or a companion application. Model downloads must be deliberate user actions, never a side effect of opening or installing the extension.

## Technical notes

Model management and [original preview production](voice-previews/README.md) derive from the same complete catalog across every language and quality variant. Preview recordings are hosted separately and fetched only when you press a voice's play icon. Refresh pinned upstream catalog metadata with `bun run catalog:update`; it downloads no model weights.

The extension uses a Piper-based speech implementation. [Research](docs/research.md) and [engineering guidance](docs/engineering.md) describe the chosen approach and outstanding gates.

## Licensing

Original project code is [MIT](LICENSE). Third-party runtime files, model weights, and voice/preview assets retain their own licenses. The extension bundles GPL-3.0-or-later Spellophone/eSpeak NG with MIT ONNX Runtime. Original source files remain MIT; the combined bundle has GPL distribution obligations. See [NOTICE.md](NOTICE.md) and the [licensing checklist and open model/preview questions](docs/licensing.md). Run `bun run check:licenses` to verify supplied license/source materials; passing it does not establish release readiness.

## Browser checks

After building, use `bun run probe:chrome` and `bun run probe:firefox` for isolated product probes. They deliberately download a voice and delete it again. A working audio output is required; the Linux VM uses a private test sink via `bun scripts/with-test-audio.ts scripts/probe-product-firefox.ts`. The helper expects extracted Ubuntu PulseAudio test binaries under `.cache/test-audio/pulse/`; it installs no system service and is never part of the extension.

`bun run probe:pdf` requires the deliberately fetched thesis bytes in `.cache/benchmarks/muni-thesis.pdf`. Its evidence covers PDF rendering/text mapping, not full speech acceptance. See [current status](docs/feasibility-status.md) for exact limits.

`bun run probe:continuous` checks continuous selections in Chrome without voice downloads or a cached thesis. Add `--firefox` for Firefox; `GECKODRIVER` and `FIREFOX_BINARY` can select locally installed test binaries. It checks the installed web menu and player transport, oversized web extraction, PDF selection before later pages are indexed, replacement, and highlighting. It uses isolated test copies, a localhost grant, simulated menu events, and a generated three-page PDF. Chrome's disposable probe runs without its sandbox for the Linux test environment. These checks do not measure speech synthesis, audible continuity, native menu activation, or target-device latency.

## Voice management

The voice page exposes the full pinned catalog with search, source terms, variants, and explicit downloads. Candidates that require unsupported pronunciation engines are excluded from new downloads; older downloaded copies remain deletable. Playback controls and voice actions use icons with accessible names and tooltips. The bar's gear opens voice management, and right-clicking the browser extension action exposes its Options page.

## PDF checks

For a live PDF fetch check, use `PDF_SOURCE_URL=https://is.muni.cz/th/wdhgd/bc.pdf bun run probe:pdf`. The test checks access recovery in a fresh ungranted profile, then uses a narrow grant in a separate test copy; it does not click the browser's native permission dialog. In your normal browser, the new PDF tab may ask for access to the PDF's site. This is optional site access, not an install-time all-sites grant.

## Local diagnostics

Local timing/backend diagnostics are available from the extension page's developer console with `await browser.storage.local.get("lastSpeechPerformance")` (use `chrome` in Chrome). They contain no reading text. Cold initialization is still over the acceptance budget; do not interpret one VM run as a benchmark.

## CI and publishing

A pushed stable `vX.Y.Z` tag sets the version for both browser manifests and all archives, runs CI, submits those exact packages to Chrome Web Store and Firefox AMO for automatic publication after approval, then automatically publishes the GitHub release. No package-version bump or manual GitHub release step is required. Releases also attach an agent-created store package containing original artwork, real screenshots, listing/privacy copy and icon source. Store accounts/credentials and existing license/product acceptance work must be completed before real publication. See [release engineering](docs/releasing.md), [store package](store/listing.md), [privacy policy](PRIVACY.md), and [reviewer build instructions](SOURCE_CODE_REVIEW.md).
