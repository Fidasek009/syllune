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

Model management and [preview production](voice-previews/README.md) both derive from the catalog in `src/speech/catalog.ts`, which [AGENTS.md](AGENTS.md) § Full catalog uniformly governs. [Engineering guidance](docs/engineering.md) describes the approach and the gates that remain open.

## Licensing

Original project code is [MIT](LICENSE) in the combined bundle. Third-party runtime files, model weights, and voice and preview assets keep their own licenses. [NOTICE.md](NOTICE.md) states the bundle terms; the [licensing checklist](docs/licensing.md) records the open questions and what the license-materials test in `tests/license-materials.test.ts` does and does not prove.

## Browser checks

Chrome e2e specs are Playwright Test suites in `e2e/*.spec.ts`, configured by `playwright.config.ts` and `e2e/fixtures.ts`, with top-level helpers and Bun.build page fixtures (`*.page.ts`, run inside the extension page) in `e2e/`. Check functions live in the spec files that use them. E2e runs locally only (`bun run test:e2e`); no workflow runs it. Do not run the tests directly through `bunx`; the e2e helpers use Bun globals and need the Bun runtime that `bun run` provides.

Prerequisites:

- `bun install`
- `bun --bun run playwright install chromium` (once)
- `bun run build` first; fixtures copy `.output/chrome-mv3` (`e2e/fixtures.ts`; `e2e/product.spec.ts` fails in `requireBuild` without `.output/chrome-mv3/manifest.json`)
- Benchmark PDF cached at `.cache/benchmarks/clean-code.pdf` for `e2e/pdf.spec.ts` (`PDF_SOURCE_URL` in that spec reads remote bytes instead of the cached file)
- A working or virtual audio sink for the speech specs; nothing provisions one
- `DISPLAY` and `xdotool` only for the native-entry headed segment (`e2e/native-entry.spec.ts`)

```sh
bun run test:e2e
```

- `e2e/product.spec.ts` downloads a voice deliberately in each probe and deletes it again.
- `e2e/previews.spec.ts` streams catalog previews only after Listen is pressed, and checks that no preview request happens before then.
- `e2e/pdf.spec.ts` shows that PDFs render and the extension maps PDF text; it does not cover full speech acceptance. Its suite options are documented at the top of the spec. [Engineering benchmarks](docs/engineering.md#pdf-benchmarks) state the limits of this evidence. The test does not click the native permission dialog.
- `e2e/continuous.spec.ts` checks continuous selections in Chrome without downloading voices or using a cached thesis, using simulated menu events and a generated three-page PDF. It does not measure synthesis, audible continuity, native menu activation, or latency on a target device.

## Voice management

The voice page shows the full pinned catalog in `src/speech/catalog.ts`. Download is explicit. Candidates that need unsupported pronunciation engines are excluded from new downloads; older downloaded copies of those voices can still be deleted.

## Local diagnostics

Read timing and backend diagnostics in the extension page's developer console (no reading text is included):

```js
await browser.storage.local.get("lastSpeechPerformance")
```

Use `chrome` instead of `browser` in Chrome. Do not treat one VM run as a benchmark.

## CI and publishing

[Release engineering](docs/releasing.md) owns version authority, CI, store submission, and GitHub release flows.

Each release attaches a store package. See [store package](store/listing.md), the [privacy policy](PRIVACY.md), and the [reviewer build instructions](SOURCE_CODE_REVIEW.md).
