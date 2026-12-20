# Building Syllune for source review

You use the version of Bun that `package.json` pins in `packageManager`, in `engines.bun` and in `@types/bun`. You run the build on Linux. You install Bun from the [official instructions](https://bun.com/docs/installation). You need no Node runtime to build the extension. You need no helper application to build the extension. You need no voice download to build the extension.

You run these commands from the extracted source directory.

```sh
bun install --frozen-lockfile
export RELEASE_VERSION='the-version-in-the-submitted-manifest'
export FIREFOX_EXTENSION_ID='the-permanent-ID-in-the-submitted-manifest'
bun run zip:firefox
```

If you rebuild the extension on its own, you set `RELEASE_VERSION` to the `version` in the submitted manifest. You can use 0.1.0 as an example. You do not set `RELEASE_VERSION` to the placeholder version in `package.json`. You set `FIREFOX_EXTENSION_ID` to `browser_specific_settings.gecko.id` in the submitted manifest. The build writes the Firefox output to `.output/firefox-mv3/`; the build writes the Firefox archive to `.output/read-aloud-<release-version>-firefox.zip`. For Chrome, you run the `zip` script.

The package includes `bun.lock`. The package includes the build scripts. The package includes the strict TypeScript configuration. The package includes the first-party source. The package includes the bundled static files. The package includes the vendored provenance and notices. The installation downloads the pinned build dependencies and the pinned runtime dependencies from the package registry. The WXT `build:before` hook then runs `build/prepare-runtime.ts`. The runtime-adapter test calls `prepareRuntime()` directly. That code bundles the speech workers. That code copies the runtime WASM and data and the PDF assets. The installed extension downloads no executable code. The files `README.md` and `docs/licensing.md` describe the network behavior for models and previews.

The build uses WXT and Vite. The build uses `Bun.build` for the worker bundles. The original source is MIT; the dependencies keep their own terms. You can read those terms in `NOTICE.md`, in `docs/licensing.md` and in `vendor/`.

You review the reproducible packaging adaptations in `build/runtime-adapters.ts`. Those adaptations apply to the pinned ONNX Runtime JavaScript and the pinned PDF.js JavaScript. The script restricts imports to literal packaged paths. ONNX's Emval caller uses a closure instead of `new Function`. The build fails when you give that script mismatched upstream inputs; the script leaves `node_modules` unchanged. The script leaves the WASM binaries unchanged. You compare the upstream behavior in `tests/runtime-adapters.test.ts`.

CI verifies reproducibility in four steps. CI extracts the reviewer archive. CI installs the dependencies with a separate Bun cache. CI rebuilds the extension at a different path. CI compares every packaged file byte for byte with the submitted Firefox archive. The release workflow performs the same rebuild and comparison. It verifies that the reviewer sources ZIP rebuilds the shipped Firefox ZIP. CI excludes ZIP timestamps and compression metadata from the comparison. Worker minification strips module-path comments that depend on the checkout or the cache. Worker minification preserves the license comments.

The pinned full Spellophone and eSpeak archives are under `vendor/source/`. Those archives include the hashes, the patch and build information and the original license texts. Recipients use those archives to access the corresponding source. Reviewers use those archives to inspect the build; the corresponding source must be publicly available to recipients. You can read that requirement in `vendor/source/SOURCE-ACCESS.md`; a reviewer-private upload alone does not satisfy that obligation. The source must remain available while the binary is live. The build still uses Bun. The build still uses the pinned prebuilt dependencies. The file `vendor/source/README.md` describes the relationship to the supplier source. The file `docs/licensing.md` contains the checklist and the open assessments. A reproducible reviewer build is not a declaration of licensing clearance.
