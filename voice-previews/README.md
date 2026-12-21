# Original Syllune voice previews

These recordings cover the full shared catalog. `src/speech/voices.json` lists the count and availability for each model. The extension CPU worker generated the recordings from original native-language texts in `texts.json`. The collection contains no upstream sample audio and no Wikipedia passages. English and Czech are required languages. The extension uses the same generation path for every language.

People use these recordings for playback only. People do not use these recordings as training data. Texts and recording contributions use the MIT license; the model terms remain separate. See [LICENSE](../LICENSE). See [licensing](../docs/licensing.md). A dataset license label does not automatically license the model or its output. `catalog.json` records the provenance for each recording. The record includes the text, the model and config hashes, the recording hash, the renderer, the speaker, the speed, the duration, and the generation time. The record also includes model-card evidence and grants that maintainers have established.

## Production

`package.json` defines three scripts. `tests/voice-previews.test.ts` implements `previews:plan`, and `e2e/generate-previews.spec.ts` implements `previews:generate` and `previews:package` (helpers in `tests/support/voice-preview-catalog.ts` and `e2e/support/render-voice-preview.ts`). Run the first two commands after you build Chrome.

```sh
bun run previews:plan
bun run previews:generate
```

- `previews:plan` checks coverage for every catalog model. The command downloads nothing.
- Generation runs one model at a time. The generator verifies source hashes before it generates audio. The generator resumes a run by skipping recordings that still match their recorded bytes, model, config, and text. Each record names the renderer that produced the recording. A change to the delivery URL, a notice, or the bundle does not by itself require new audio. After a speech-engine change, delete or stale-date the affected recordings and run `bun run previews:generate` again if you need new audio.
- The generator saves each successful record immediately. The generator continues after a failed model. The generator exits with a nonzero status when a selected model fails or needs an unsupported pronunciation engine. The generator never removes or replaces a model without reporting the failure.
- Each language uses one passage for all regional and quality variants in that language. The generator fails if a required language text is missing. The generator never substitutes English text. The generator uses speaker zero for every model; speaker zero is the play control on the model card. The catalog contains no per-speaker previews.
- The generator writes a report to `.cache/evidence/voice-preview-coverage.json`. The generator script defines that path. The report lists each model as recorded, missing or stale, failed, or blocked by the current runtime.
- The generator caches selected models under `.cache/own-preview-models/`. The generator runs synthesis in an isolated disposable Chromium profile. The generator uses the built CPU runtime for that profile; generation never runs during installation, CI, startup, or a user preview action. Recordings are PCM16 mono WAV files. Synthesis is stochastic, so the stored hash identifies the exact recording that the generator produced. Numerical signal checks do not establish listening quality or pronunciation acceptance. Local generation does not clear uncertain model or output rights for public hosting.

## Delivery

The repository hosts audio on the [voice-previews branch](https://github.com/Fidasek009/syllune/tree/voice-previews). `src/speech/previews.json` pins each URL to a commit. Git ignores local WAV files on the main branch. Local WAV files stay outside `public/` and outside the extension and reviewer source allowlists. The reviewer archive includes `texts.json` because maintainer scripts import `texts.json`; the archive contains no recordings. A voice play icon streams only that voice recording. The icon fetches no model and prefetches nothing.

To update the collection, complete these steps.

1. `bun run previews:package` verifies the recording for every available model. The command stages delivery files in `.cache/preview-delivery`.
2. Commit and push those files on the `voice-previews` branch with normal Git commands; never force-push the history of that branch.
3. Set `PREVIEW_PIN_REVISION` to the full published 40-hex commit and run the pin test in `e2e/generate-previews.spec.ts` (`verify and pin published voice previews`); it verifies the public files, CORS headers, and recording hashes, then updates `src/speech/previews.json`. Commit that manifest on main. Include any model or provenance changes in that commit.

You do not need a new account, secret, or publishing service. Reuse unchanged recordings. Regenerate a recording only when its recipe changes.

## Availability

`src/speech/voices.json` excludes a model from download and reading choices when its `unsupported` field is set. Users can still remove older downloads of excluded models. Maintainers can test an excluded candidate by running its per-voice test in `e2e/generate-previews.spec.ts` with `GENERATE_PREVIEWS=1` while they add support for its engine; that test does not change production availability.

The [docs/evidence/](../docs/evidence/) directory holds delivery evidence from past runs. Treat that evidence as a historical record. Do not treat that evidence as a source for current status.
