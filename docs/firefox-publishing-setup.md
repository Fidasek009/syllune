# Firefox publishing setup

Firefox credentials and account gotchas. [`cd.yml`](../.github/workflows/cd.yml) owns submission; [releasing.md](releasing.md) describes the release flow.

CD preflight runs `bun release/firefox-publishing.ts --check-auth`. A live run generates `amo-metadata.json` with [`release/firefox-metadata.ts`](../release/firefox-metadata.ts) and submits with `bun release/firefox-publishing.ts --publish <amo-metadata.json>`. The tool sends the exact CI Firefox ZIP unchanged, with the reviewer-source ZIP attached as submission source. It never repacks those files. Its submit call can create the first listing; `wxt submit` cannot, so Firefox does not use it for submission. Chrome submits directly with `wxt submit`.

## One-time account and credentials

1. Sign in at the [AMO Developer Hub](https://addons.mozilla.org/developers/), complete verification, and accept Mozilla's developer agreement. Do not upload an extension to obtain credentials.
2. Generate credentials at [API credentials](https://addons.mozilla.org/developers/addon/api/key/). The issuer has the form `user:123456:78`. Keep the issuer and secret private.
3. In GitHub, open Settings, then Environments, then `stores`. Add the environment secrets `FIREFOX_JWT_ISSUER` (JWT issuer and API key) and `FIREFOX_JWT_SECRET` (JWT secret and API secret).
4. Keep the repository variable `FIREFOX_EXTENSION_ID` set to `read-aloud@fidasek009.github.io`. That value is the permanent manifest and AMO GUID, unrelated to the eventual listing URL slug. GitHub already has it configured; do not change it per listing.

No other Firefox variable is needed. Save no JWT and create no local `.env` file: the pipeline mints short-lived JWTs per run, credentials live only in `stores`, and PR jobs receive no credentials.

## Listing assets

The publishing tool attaches the listing assets inside the `--publish` step. No dashboard step attaches them.

- It patches listing fields from the generated `amo-metadata.json` only when they differ from the current AMO listing. Metadata comes from [`store/listing.md`](../store/listing.md) and the license texts named in it.
- It patches the privacy policy text from `PRIVACY.md` through AMO's `eula_policy` endpoint only when the stored `en-US` text differs.
- It uploads `store/assets/icon-128.png` when the listing still uses AMO's default icon.
- It creates the screenshot positions from `store/assets/voices-english.png` and `store/assets/voices-czech.png` when missing, and patches a screenshot caption only when it differs.

## Safe verification

Run this only when asked; this setup starts no workflow by itself. Open Actions, open Store check, click Run workflow, select branch `main`, and select `firefox` as the target.

The check runs CI and the CD dry-run preflight: the license materials test, Firefox package version and permanent ID, presence of the source ZIP, generated listing metadata, then `bun release/firefox-publishing.ts --check-auth`. That verifies the AMO credentials, the accepted developer agreement, and access to the existing listing when one exists. The check uploads nothing, creates no listing, submits no review, consumes no version, and publishes no release. AMO validates the package on the server only during a real submission.

Gotcha. AMO returns `read_dev_agreement` as an ISO timestamp or null (a nullable DateTimeField), although the API documentation says boolean. The `--check-auth` precheck parses that timestamp and fails when the developer agreement has not been accepted or the account profile does not authenticate. Mozilla's [serializer](https://github.com/mozilla/addons-server/blob/master/src/olympia/accounts/serializers.py) and [model](https://github.com/mozilla/addons-server/blob/master/src/olympia/users/models.py) define this shape.

## Automatic publication

After license and product acceptance, push a `vX.Y.Z` tag (see [releasing.md](releasing.md#version-authority)). CI preflights both stores before any live upload. CD submits Firefox with `bun release/firefox-publishing.ts --publish <amo-metadata.json>`, which creates the first listing or adds a version to the existing listing by permanent GUID. The generated metadata supplies description, categories, reviewer instructions, and license terms; the tool then attaches the privacy policy, icon, and screenshots as described under Listing assets. Bump no package version.

License gotcha. AMO's predefined license choices do not include GPL-3.0-or-later, so the generated metadata carries the combined-distribution declaration in AMO's custom-license field: GPL-3.0-or-later plus original-source MIT, with full texts and notices. Selecting MIT alone misdescribes the package. The publishing tool imports `signAddon` from the pinned `web-ext` package in the lockfile; the extension does not ship `web-ext`. [licensing.md](licensing.md) still tracks the open model and preview assessments; the materials check resolves none of them.

AMO controls review and signing. Submission guarantees no approval, the pipeline waits for no review, and it downloads no signed XPI. After both stores accept, the pipeline publishes the GitHub release automatically. If AMO accepts a version and a later source or listing copy update fails, CD fails: repair that version in the AMO dashboard and never resubmit it. See [releasing.md](releasing.md#acceptance-and-retries).

## Evidence

Unit tests cover the metadata generator and publishing helpers in `tests/firefox-publishing.test.ts`. CI runs `release/firefox-metadata.ts` to validate the listing and license metadata. CD preflight runs `release/firefox-publishing.ts --check-auth` without uploading. The license materials gate is the CI test `tests/license-materials.test.ts`; no publisher asserts the materials in-process. Live AMO package acceptance remains unverified until a real submission succeeds.

- [Mozilla submission methods](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/) · [JWT auth](https://mozilla.github.io/addons-server/topics/api/auth.html) · [AMO V5 create-or-update](https://mozilla.github.io/addons-server/topics/api/addons.html#put-create-or-edit) · [AMO license choices](https://mozilla.github.io/addons-server/topics/api/licenses.html) · [WXT publishing limits](https://wxt.dev/guide/essentials/publishing.html#first-time-publishing)
