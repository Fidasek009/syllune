# CI and releases

This document covers release mechanics. The workflow files in `.github/workflows/{ci,cd,release,store-check}.yml` own the steps. The AMO publisher in `release/` and `build/release-version.ts`, plus the gated tests and Playwright specs, own validation and metadata generation. `package.json` owns commands and versions. [`store/listing.md`](../store/listing.md) holds the store copy; [`PRIVACY.md`](../PRIVACY.md) holds the policy.

The account holder completes account, identity, and credential actions. Everything else is agent-owned.

## Version authority

A pushed `vX.Y.Z` tag is the sole release-version authority. `package.json` keeps its `0.0.0` placeholder. Do not bump a package version, build a release ZIP by hand, run an artwork task for a release, set a `RELEASE_READY` variable, or create a GitHub release by hand.

`build/release-version.ts` validates the tag and strips the `v` prefix; that file owns the exact rules. WXT writes the version into both manifests and every artifact filename; publishing rejects artifacts that carry another version. Untagged builds use `0.0.0`. Use the `RELEASE_VERSION` override only to reproduce a local or source-review build; it fails when it contradicts a tag. [licensing.md](licensing.md) lists the remaining assessments; a passing check does not establish readiness.

Create the accounts and credentials first, create the Chrome draft item, and complete the acceptance work. Then:

```sh
git tag -a vX.Y.Z -m 'Release X.Y.Z'
git push origin vX.Y.Z
```

The tag starts CI, then CD, then the GitHub release. Chrome submits for automatic publication after approval; Firefox publishes through AMO's listed channel. The stores control review timing and decisions. GitHub generates the release notes automatically.

## Workflows

- CI is required on pull requests and on `main`, and every release calls CI. It builds Chrome, Firefox, and store-assets packages from one commit, rebuilds the Firefox reviewer sources, and byte-compares every packaged file. Gate `main` branch rules on CI complete. The workflow file owns the steps.
- CD authenticates to both stores before either store uploads, and uses the exact CI archives. Chrome submits with `wxt submit`; Firefox submits with `release/firefox-publishing.ts`, which uploads the exact CI Firefox ZIP with the reviewer-source ZIP attached. CD bypasses no review and cancels no other pending review.
- Store check runs CI and the CD dry-run preflight only. It consumes no version, creates no release, and proves credentials and materials, not approval. Dispatch it on the default branch.
- After CI passes and both stores accept, `release.yml` publishes the GitHub release. It drafts the release first, uploads the four tag-versioned ZIPs and a `SHA256SUMS` file, then publishes the draft. For an already-published release it byte-compares each asset and fails on any difference. The Firefox ZIP is unsigned; users install from AMO.

The workflow files enforce the security invariants (pinned actions, read-only contents, frozen lockfiles, timeouts, limited token scopes). One invariant affects how you work: GitHub serializes store submissions and runs at most one running and one pending run, so never push a burst of release tags.

## Agent-owned store package

[`store/listing.md`](../store/listing.md) owns listing copy, launch drafts, positioning evidence, permission explanations, links, and reviewer notes. The `store-assets` job in `ci.yml` bundles the store package and CI attaches it automatically; `ci.yml` owns the file list. Keep permanent extension IDs, storage keys, and `read-aloud` archive names stable. The package contains no voice models and no bundled previews; only toolbar icons ship in the extension.

`e2e/store-assets.spec.ts` owns regeneration and capture. Run it with `bun run assets:store` (`GENERATE_STORE_ASSETS=1`); `STORE_ASSETS_BRAND_ONLY=1` skips the extension captures and rebuilds icons and tiles only, downloading no model.

- The reading capture downloads the LJSpeech medium model into a disposable test copy and runs real local synthesis. A scripted entry through the background worker does not prove native context-menu activation. The screenshot proves neither listening quality nor performance, streams no samples, and fabricates no playback or highlight state.
- The capture needs working browser audio.
- After an icon change, in order: regenerate brand assets, rebuild Chrome, run a full capture so the catalog shows the current icon, rebuild both browser packages, then let the CI `store-assets` job zip the store package.
- For live listings, the store package places `reading-selection.png` first for Chrome, as [`store/listing.md`](../store/listing.md) states. Firefox listing updates are owned by the AMO publisher in `release/`; see [Firefox publishing setup](firefox-publishing-setup.md). Claim no store shows Syllune artwork until you check the listings. Store changes need separate authorization.

## One-time account integration

You have configured the Chrome draft item and federation and the Firefox credentials. See [Chrome federation setup](chrome-publishing-setup.md) and [Firefox credentials](firefox-publishing-setup.md). The account holder completes registration, publisher verification, and accepts the terms.

| Scope | Name | Value |
| --- | --- | --- |
| Repository variable | `CHROME_EXTENSION_ID` | Existing Chrome store item ID |
| Repository variable | `CHROME_PUBLISHER_ID` | Publisher ID from Publisher settings |
| Repository variable | `FIREFOX_EXTENSION_ID` | Permanent manifest/AMO ID (`read-aloud@fidasek009.github.io`, the WXT default) |
| Repository variable | `CHROME_SERVICE_ACCOUNT_EMAIL` | Dedicated authorized service-account email |
| Repository variable | `CHROME_WORKLOAD_IDENTITY_PROVIDER` | Full `projects/NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER` resource name |
| `stores` environment secret | `FIREFOX_JWT_ISSUER` | AMO API issuer/key |
| `stores` environment secret | `FIREFOX_JWT_SECRET` | AMO API secret |

Gotchas the code does not state: create no Google private key, Chrome secret, OAuth client, or saved token. Each Chrome job mints its own short-lived Web Store token just before WXT runs, writes no credential file, and sets no global exports. Enter Firefox secrets in GitHub only; never commit or print them. The source archive uses an explicit allowlist that excludes `.env`. Protect `main` with required CI and review, and `v*` tags against updates and deletion. Only release maintainers create version tags. The `stores` environment must allow `main` (dry-runs) and version tags (publication); environment reviewers are optional.

Firefox submits through `release/firefox-publishing.ts --publish`; that call creates the first listing, which `wxt submit` cannot do. Later releases use higher tags and the same GUID. Never reuse a version. No pipeline step bypasses an account step, a review, or a publisher-identity declaration.

## Acceptance and retries

The stores and GitHub cannot commit atomically. If one store accepts a submission and the other fails, the accepted submission stands and the GitHub release is withheld. Repair the accepted submission in its store dashboard, never resubmit it, then publish the withheld release from the original artifacts of that run. CI keeps those artifacts for 14 days. Keep tags and published artifacts immutable; fix code under a higher tag.

The Firefox publishing tool retries a 429 response from AMO within its rate-limit deadline. A failure fails CD and withholds the GitHub release; it cannot undo an accepted version. Approval and signing are asynchronous: the pipeline waits for no review and downloads no signed XPI. See [Firefox publishing setup](firefox-publishing-setup.md) for listing asset handling.

The license gate is the license-materials test; [licensing.md](licensing.md) states what it verifies and what passing does not resolve. Before publication, also address the open acceptance gates in [known issues](known-issues.md). The owner waived performance as a v1 blocker on 2026-11-06; keep measured limits documented and optimize after release.

Before publishing, `release.yml` checks for an existing release for the tag through `gh`. If it is absent, it creates a draft; if it is a draft, a rerun replaces the release assets (`--clobber`) and publishes it. If that release already exists and is published, the run byte-compares each asset and fails on any difference; nothing is overwritten.

## Verification

`package.json` owns the commands. Workflow lint runs through the pinned `reviewdog/action-actionlint` GitHub Action in CI; it is not a `package.json` command. CI verifies that the reviewer sources ZIP rebuilds the shipped Firefox ZIP; see [`SOURCE_CODE_REVIEW.md`](../SOURCE_CODE_REVIEW.md) for how reviewers reproduce it, and verify store authentication only through Store check. Dated results live in [`docs/evidence/`](evidence/).

Primary references: [WXT publishing](https://wxt.dev/guide/essentials/publishing.html) · [WXT version templates](https://wxt.dev/guide/resources/upgrading) · [Chrome service accounts](https://developer.chrome.com/docs/webstore/service-accounts) · [Google federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) · [Chrome imagery](https://developer.chrome.com/docs/webstore/images) · [Chrome version constraints](https://developer.chrome.com/docs/extensions/reference/manifest/version) · [Firefox submissions](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/) · [AMO V5 PUT](https://mozilla.github.io/addons-server/topics/api/addons.html#put-create-or-edit) · [GitHub Actions security](https://docs.github.com/en/actions/reference/security/secure-use) · [Bun minifier](https://bun.com/docs/bundler/minifier)
