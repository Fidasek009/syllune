# Licenses and release checklist

Updated 2026-11-11. The original Syllune source code and artwork are MIT. Third-party components keep their own terms. This checklist controls the release; the inventories in this repository are evidence. They do not approve a release.

## What we distribute

| Component | Terms | What we supply |
| --- | --- | --- |
| Original code and artwork | MIT | Copyright and license text |
| Spellophone 0.2.1 / eSpeak NG 1.52.0 | GPL-3.0-or-later, plus component notices | Full pinned sources, build instructions, notices and recipient source access; the combined extension is GPL-covered |
| ONNX Runtime 1.31.1 / WXT runtime 0.21.5 | MIT and upstream notices | License/copyright notices and pinned source directions |
| PDF.js 6.5.438 / ONNX schema | Apache-2.0 and component notices | License texts, font/decoder/runtime notices and pinned source directions |
| Compiler/runtime code embedded in WASM | Component-specific terms | Emscripten, musl, libc++, Rust and other applicable texts and source directions |

The original Syllune files stay under MIT; the combined package is not MIT-only, because the package contains GPL-covered components. The Mozilla listing uses a custom license entry that carries the MIT text, the GPL text, and the notices. The tool web-ext is MPL-2.0 tooling, and the package does not ship that tool.

## Release checklist

- Preserve the license notices, the copyright notices, and the modification notices in [NOTICE.md](../NOTICE.md) and on the installed notices page.
- Keep the [pinned archives and build recipes](../vendor/source/README.md) available to recipients at the release tag. Keep the [public source-access directions](../vendor/source/SOURCE-ACCESS.md) available at that same tag. Private AMO reviewer sources alone do not satisfy this requirement.
- When a shipped dependency changes, update the notices, the source versions, and the build materials together in the same change.
- Assess the conditions that govern each model and each preview in this integration. Do not claim unrestricted rights for the whole catalog.

The command `bun run check:licenses` in `package.json` verifies the required files, the checksums, and the version alignment. CI runs that command. Standalone live publishers also run it before they publish a package. The package checks cover the notices page and the linked local license texts. Routine edits do not need a hash refresh, and they do not need an approval label. The project has no release mode, no review JSON file, and no ready switch for this check. The check verifies materials only; it grants no permission, decides no model terms, and establishes no store acceptance. Keep no blanket approval record for the catalog.

## Exact scope and open questions for models and previews

The package bundles nothing from this section. It contains no model weights, no training recordings, and no preview audio. Weights stay on their source host until the user presses a download icon. Syllune hosts its previews separately, and each preview streams only after the user presses a play icon. Syllune exposes word timings to the player. The extension merges duplicate ONNX operations, and that merge does not alter the weights. Each catalog entry links to its pinned model card.

The [public-source model review](model-permissions-2026-11-06.md) establishes grants at the model level for 14 variants in English, Czech, Swedish, Ukrainian, and Urdu. All three Ukrainian high-quality files that their author hosts match the pinned SHA-256 values in the catalog. LJSpeech medium has an [original-trainer public-domain grant](https://brycebeattie.com/files/tts/). Kasandra medium has an owner-issued CC BY 4.0 grant from Ondřej Šimek in [Piper PR #93](https://huggingface.co/rhasspy/piper-voices/discussions/93). That grant ties to checkpoint SHA-256 `09d08aa23691ed2d53fb3db242cfe82b189adf9c1812dd5fe928b5789ed76df7`. The project supplies the author credit, the source credit, the license credit, and the graph-change notice for that grant. The separate paid-package README does not revoke the Kasandra grant. The review does not shrink the catalog, and it does not blanket the catalog with permission.

Syllune no longer ships or plays upstream samples. All 171 available models have Syllune recordings of native-language passages that Syllune wrote. The project hosts those recordings on the [voice-previews branch](https://github.com/Fidasek009/syllune/tree/voice-previews); production URLs pin the published commit for those recordings. Syllune plays no Piper Samples recording and no Wikipedia recording, copies none, and rehosts none. The old streaming-permission question therefore no longer applies. Syllune texts and Syllune contributions are MIT; Syllune does not apply MIT to any underlying model.

One assessment remains open. Jirka and the other Lessac-fine-tuned checkpoints have unresolved grant scope and unresolved lineage scope; some model cards declare unknown terms, and some declare no terms at all. The project must assess the model restrictions and the output restrictions, the attribution duties, and the change conditions for each model. A dataset license is not a grant for a model. A training contract does not automatically cover the weights that result from the training. Syllune recordings remove the dependency on upstream recordings and upstream transcripts; they do not remove every model question or every output question.

CC BY distinguishes private modification from public attribution duties. The [preview collection](../voice-previews/README.md) follows one catalog-driven path for all previews. Its 171 recordings match all available models; the seven models with unsupported engines stay excluded. Playback happens inside the extension. The preview audio stays outside the extension package. The catalog treats one voice per model at speaker 0 as the unit for preview, download, deletion, and licensing.

Extension and release archives contain the speech runtime, the pronunciation data, the first-party code, and pinned discovery and configuration metadata. The archives contain no Piper voice weights, no training recordings, and no preview audio. The extension makes no model request until the user presses the download icon for a voice, and it makes no audio-sample request until the user presses the play icon for a sample. The extension sends no reading text and no synthesized reading audio to either host. GPL duties apply to the shipped runtime as distributor duties; you do not redistribute the model files, so you cannot describe those files as bundled components that need redistribution permission. Direct hosting proves nothing about permitted use, local modification, generated output, or later redistribution. The catalog links each exact pinned model card before download and shows the license link on each card; those links give source information and grant no Syllune rights.

License evidence is not a decision. The pinned inventory in [evidence/catalog-license-inventory-2026-11-05.json](evidence/catalog-license-inventory-2026-11-05.json) records the HTTP result, content hash, checkpoint identity, author fields, license fields, and `sample.txt` fingerprint for every MODEL_CARD; it downloaded no weights and no audio. A license under a Dataset heading proves neither the model grant nor the trainer authority; the Polish model `bass` declares Apache-2.0 in a License section, and the Swedish model `alma` calls its weights CC BY 4.0. One card contains the literal text "Unknown"; the model `ald x-low` has no License field and no License section, and the Swedish model `lisa` has no License field and no License section either. Missing evidence is not a finding of infringement. For locally downloaded copyleft models, private use is not later conveying, and local modification is not running a network service; a GPL or AGPL label alone asserts no blanket conflict. We removed no language and no voice to hide open work, and we claim no unrestricted commercial rights for the catalog.

These questions concern evidence. They are not findings that anyone acted unlawfully. Syllune has contacted no third party about these questions, and no contact is needed. Respect every known restriction; assess the uncertain scope from the evidence, and do not invent a grant or a prohibition where the evidence shows neither. The [known issues](known-issues.md) document tracks acceptance for the remaining questions.

## Supporting evidence and primary terms

- The [178-card inventory](evidence/catalog-license-inventory-2026-11-05.json) file is the dated audit snapshot for catalog licenses.
- The [runtime and license audit](evidence/license-audit-2026-11-05.json) file, the [source-access evidence](evidence/source-access-2026-11-05.json) file, and the [source provenance](../vendor/source/provenance.json) file. The audit records the limits on supplier rebuilds and on supplier attestations; source delivery does not always require compiler output that matches byte for byte.
- The texts of [GPLv3 sections 1 and 4 to 6](https://www.gnu.org/licenses/gpl-3.0.html) and of [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en).
- The [Chrome developer agreement](https://developer.chrome.com/docs/webstore/program-policies/terms) and the [Mozilla distribution agreement](https://extensionworkshop.com/documentation/publish/firefox-add-on-distribution-agreement/). Both agreements require the appropriate rights for what a publisher distributes; Syllune's former JSON and hash process was not required by those agreements. Recheck the store terms before each submission; the Mozilla changes announced for December 1, 2026 had not taken effect by the review date for this document.
