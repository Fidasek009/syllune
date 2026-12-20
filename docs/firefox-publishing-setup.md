# Firefox publishing setup

This document covers Firefox credentials and account gotchas. The workflow [`cd.yml`](../.github/workflows/cd.yml) owns submission. CD preflight runs `bun tools/publish/firefox-publishing.ts --check-auth`. A live run generates `amo-metadata.json` with [`tools/publish/firefox-metadata.ts`](../tools/publish/firefox-metadata.ts) and submits with `bun tools/publish/firefox-publishing.ts --publish <amo-metadata.json>`. The tool sends the exact CI Firefox ZIP to AMO unchanged, with the reviewer-source ZIP attached as submission source. It never repacks those files. Its submit call can create the first listing. `wxt submit` cannot create a first Firefox listing, so Firefox does not use it for submission. Chrome submits directly with `wxt submit`. [releasing.md](releasing.md) describes the release flow.

## One-time account and credentials

1. You sign in at the [AMO Developer Hub](https://addons.mozilla.org/developers/). You complete verification. You accept Mozilla's developer agreement. You do not upload an extension to obtain credentials.
2. You generate credentials at [API credentials](https://addons.mozilla.org/developers/addon/api/key/). The issuer has this form, `user:123456:78`. You keep the issuer private. You keep the secret private.
3. In GitHub, you open Settings, then Environments, then stores. You add the environment secret `FIREFOX_JWT_ISSUER`. That secret is the JWT issuer and API key. You add the environment secret `FIREFOX_JWT_SECRET`. That secret is the JWT secret and API secret.
4. You keep the repository variable `FIREFOX_EXTENSION_ID` set to `read-aloud@fidasek009.github.io`. That value is the permanent manifest and AMO GUID. The GUID has no relation to the eventual URL slug of the listing. GitHub already has this value configured. You do not change this value for each listing.

You need no other Firefox variable. You save no JWT; you create no local `.env` file. The pipeline mints short-lived JWTs for each run. Credentials live only in `stores`; PR jobs receive no credentials.

## Listing assets

The publishing tool attaches the listing assets. No dashboard step attaches them. The tool runs inside the `--publish` step of CD.

- It patches listing fields from the generated `amo-metadata.json` only when they differ from the current AMO listing. AMO metadata comes from [`store/listing.md`](../store/listing.md) and the license texts named in it.
- It patches the privacy policy text from `PRIVACY.md` through AMO's `eula_policy` endpoint only when the stored `en-US` text differs.
- It uploads `store/assets/icon-128.png` when the listing still uses AMO's default icon.
- It creates the screenshot positions from `store/assets/voices-english.png` and `store/assets/voices-czech.png` when they are missing. It patches a screenshot caption only when the caption differs.

## Safe verification

You run this check only when someone asks you to run it; this setup starts no workflow by itself. You open Actions. You open Store check. You click Run workflow. You select `main` as the branch. You select firefox as the target. The check runs CI and the CD dry-run preflight. Preflight verifies the license materials test, the Firefox package version and permanent ID, the presence of the source ZIP, and the generated listing metadata. It then runs `bun tools/publish/firefox-publishing.ts --check-auth`, which verifies the AMO credentials, the accepted developer agreement, and access to the existing listing when one exists. The check uploads nothing. The check creates no listing. The check submits no review. The check consumes no version. The check publishes no release. AMO validates the package on the server only during a real submission.

Gotcha. AMO returns `read_dev_agreement` as an ISO timestamp or null. The field is a nullable DateTimeField. The AMO API documentation says the field is a boolean. The `--check-auth` precheck parses that timestamp and fails when the developer agreement has not been accepted. It also fails when the account profile does not authenticate. Mozilla's [serializer](https://github.com/mozilla/addons-server/blob/master/src/olympia/accounts/serializers.py) and [model](https://github.com/mozilla/addons-server/blob/master/src/olympia/users/models.py) define this shape.

## Automatic publication

After you complete license and product acceptance, you push a `vX.Y.Z` tag. The tag starts CI. CI runs preflight checks for both stores before any live upload. CD submits Firefox with `bun tools/publish/firefox-publishing.ts --publish <amo-metadata.json>`. That submit call creates the first listing or adds a version to the existing listing by permanent GUID. The tool uploads the exact CI Firefox ZIP unchanged, with the reviewer-source ZIP attached as submission source. The generated metadata supplies the listing description, categories, reviewer instructions, and license terms. The tool then attaches the privacy policy, icon, and screenshots as described in Listing assets above. You bump no package version.

License gotcha. AMO's predefined license choices do not include GPL-3.0-or-later. The generated metadata therefore carries the combined-distribution declaration in AMO's custom-license field. The declaration covers GPL-3.0-or-later plus original-source MIT, with full texts and notices. You misdescribe the package if you select MIT alone. The publishing tool imports `signAddon` from the pinned `web-ext` package. The pinned lockfile supplies `web-ext`. The extension does not ship `web-ext`. [licensing.md](licensing.md) still tracks the open model and preview assessments; the materials check resolves none of those assessments.

AMO controls review and signing. Submission guarantees no approval. The pipeline does not wait for review. The pipeline does not download a signed XPI. After both stores accept your submission, the pipeline publishes the GitHub release automatically. If AMO accepts a version and a later update to sources or listing copy fails, CD fails; you repair that version in the AMO dashboard. You never resubmit that version. See [releasing.md](releasing.md#acceptance-and-retries).

## Evidence

Unit tests cover the metadata generator and the publishing helpers in `tests/firefox-publishing.test.ts`. CI runs `tools/publish/firefox-metadata.ts` to validate the listing and license metadata. CD preflight runs `tools/publish/firefox-publishing.ts --check-auth` without uploading. Live AMO package acceptance remains unverified until a real submission succeeds.

- [Mozilla submission methods](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/) · [JWT auth](https://mozilla.github.io/addons-server/topics/api/auth.html) · [AMO V5 create-or-update](https://mozilla.github.io/addons-server/topics/api/addons.html#put-create-or-edit) · [AMO license choices](https://mozilla.github.io/addons-server/topics/api/licenses.html) · [WXT publishing limits](https://wxt.dev/guide/essentials/publishing.html#first-time-publishing)
