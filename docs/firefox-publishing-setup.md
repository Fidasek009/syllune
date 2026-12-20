# Firefox publishing setup

This document covers credentials and gotchas for the console only. The workflow [`cd.yml`](../.github/workflows/cd.yml) owns submission. It unzips the exact CI Firefox ZIP, generates `amo-metadata.json` with [`tools/publish/firefox-metadata.ts`](../tools/publish/firefox-metadata.ts), and submits with `web-ext sign`. That command can create the first listing. `wxt submit` cannot create a first Firefox listing, so Firefox does not use it. Firefox uploads the exact CI ZIP and the reviewer-source ZIP. Firefox never repacks those files. Chrome submits directly with `wxt submit`. [releasing.md](releasing.md) describes the release flow.

## One-time account and credentials

1. You sign in at the [AMO Developer Hub](https://addons.mozilla.org/developers/). You complete verification. You accept Mozilla's developer agreement. You do not upload an extension to obtain credentials.
2. You generate credentials at [API credentials](https://addons.mozilla.org/developers/addon/api/key/). The issuer has this form, `user:123456:78`. You keep the issuer private. You keep the secret private.
3. In GitHub, you open Settings, then Environments, then stores. You add the environment secret `FIREFOX_JWT_ISSUER`. That secret is the JWT issuer and API key. You add the environment secret `FIREFOX_JWT_SECRET`. That secret is the JWT secret and API secret.
4. You keep the repository variable `FIREFOX_EXTENSION_ID` set to `read-aloud@fidasek009.github.io`. That value is the permanent manifest and AMO GUID. The GUID has no relation to the eventual URL slug of the listing. GitHub already has this value configured. You do not change this value for each listing.

You need no other Firefox variable. You save no JWT; you create no local `.env` file. The pipeline mints short-lived JWTs for each run. Credentials live only in `stores`; PR jobs receive no credentials.

## One-time manual dashboard setup

No CLI attaches these items. You complete each item once by hand in the AMO dashboard. Check the listing after you finish.

- [ ] Privacy policy URL. Enter the published `PRIVACY.md` URL in the dashboard.
- [ ] Privacy policy text. Paste the matching policy text where AMO asks for it.
- [ ] Icon. Upload the Syllune icon from `public/icons/`.
- [ ] Screenshots. Upload the store screenshots from `store/assets/`, with `reading-selection.png` first.

`web-ext sign` sends listing metadata from `amo-metadata.json`. It sends no privacy policy page, icon, or screenshot files. AMO metadata comes from [`store/listing.md`](../store/listing.md) and the license texts named in it.

## Safe verification

You run this check only when someone asks you to run it; this setup starts no workflow by itself. You open Actions. You open Store check. You click Run workflow. You select `main` as the branch. You select firefox as the target. The check runs CI and the CD dry-run preflight. Preflight verifies the license materials test, the Firefox package version and permanent ID, the presence of the source ZIP, and the generated listing metadata. The check uploads nothing. The check creates no listing. The check submits no review. The check consumes no version. The check publishes no release. AMO validates the package on the server only during a real submission.

Gotcha. AMO returns `read_dev_agreement` as a timestamp or null. The field is a nullable DateTimeField. The AMO API documentation says the field is a boolean. `web-ext` handles this field during submission. Mozilla's [serializer](https://github.com/mozilla/addons-server/blob/master/src/olympia/accounts/serializers.py) and [model](https://github.com/mozilla/addons-server/blob/master/src/olympia/users/models.py) define this shape.

## Automatic publication

After you complete license and product acceptance and the one-time manual dashboard setup above, you push a `vX.Y.Z` tag. The tag starts CI. CI runs preflight checks for both stores before any live upload. CD submits Firefox with `web-ext sign`. That command creates the first listing or adds a version to the existing listing by permanent GUID. It uses the generated `amo-metadata.json` and `--upload-source-code` with the reviewer-source ZIP. It supplies the listing description, categories, reviewer instructions, and license terms from that metadata file. It attaches no privacy policy, icon, or screenshots. You bump no package version.

License gotcha. AMO's predefined license choices do not include GPL-3.0-or-later. You therefore enter the combined-distribution declaration in AMO's custom-license field. The declaration covers GPL-3.0-or-later plus original-source MIT, with full texts and notices. You misdescribe the package if you select MIT alone. The tool `web-ext` itself is MPL-2.0 tooling. The pinned lockfile supplies `web-ext`. The extension does not ship `web-ext`. [licensing.md](licensing.md) still tracks the open model and preview assessments; the materials check resolves none of those assessments.

AMO controls review and signing. Submission guarantees no approval. The pipeline does not wait for review. The pipeline does not download a signed XPI. After both stores accept your submission, the pipeline publishes the GitHub release automatically. If AMO accepts a version and a later update to sources or listing copy fails, CD fails; you repair that version in the AMO dashboard. You never resubmit that version. See [releasing.md](releasing.md#acceptance-and-retries).

## Evidence

Unit tests cover the metadata generator in `tests/firefox-publishing.test.ts`. CI runs `tools/publish/firefox-metadata.ts` to validate the listing and license metadata. CD preflight checks the Firefox package version and permanent ID without uploading. Live AMO package acceptance remains unverified until you make a real submission.

- [Mozilla submission methods](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/) · [JWT auth](https://mozilla.github.io/addons-server/topics/api/auth.html) · [AMO V5 create-or-update](https://mozilla.github.io/addons-server/topics/api/addons.html#put-create-or-edit) · [metadata/source options](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign) · [AMO license choices](https://mozilla.github.io/addons-server/topics/api/licenses.html) · [WXT publishing limits](https://wxt.dev/guide/essentials/publishing.html#first-time-publishing)
