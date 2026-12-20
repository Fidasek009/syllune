# Model permission review, 2026-11-06

The question is which pinned models have a primary-source grant that covers the weights and not only the dataset. We used public documents only. We contacted no maintainer and no third party. The extension bundles no weights, no training recordings, and no preview audio. Separately hosted original previews need their own assessment; a new recording does not license a model that otherwise has no license.

## Grants established

| Models | Grant | Evidence and scope |
| --- | --- | --- |
| LJSpeech medium/high; Cori medium/high; Bryce, John, Kristin and Norman medium | Public domain | [Bryce Beattie's distribution page](https://brycebeattie.com/files/tts/) lists these models and grants. The pinned cards identify the same trainer and variants. |
| Kasandra medium | CC BY 4.0 | [Ondřej Šimek's grant](https://huggingface.co/rhasspy/piper-voices/discussions/93); we previously matched the exact checkpoint. Retain the author, source, license, and change information. |
| Alma medium | CC BY 4.0 | The [pinned model card](https://huggingface.co/rhasspy/piper-voices/blob/5041a7a49ae5b3a0f30e6837769eb03fdbb231bd/sv/sv_SE/alma/medium/MODEL_CARD) licenses the weights. Do not substitute the author's newer checkpoint for our pin. |
| Mykyta, Oleksa and Tetiana high | Apache-2.0 | See [trainer Roman Stasyshyn's announcement](https://github.com/OHF-Voice/piper1-gpl/discussions/212). The author ONNX SHA-256 values match our pins; the table below lists those values. |
| Aegis female medium | MIT declaration | See the License section in the [pinned model card](https://huggingface.co/rhasspy/piper-voices/blob/5041a7a49ae5b3a0f30e6837769eb03fdbb231bd/ur/ur_PK/aegis_female/medium/MODEL_CARD). This is a publisher declaration. It is not independent verification of every underlying right. |

These are 14 distinct variants in English, Czech, Swedish, Ukrainian, and Urdu. They use the same catalog and runtime. We found evidence for these variants. This list is not an implemented allowlist. It is also not a statement that other voices are unlawful. We did not reduce catalog availability.

### Ukrainian checkpoint identity

| Model | Author revision | Author ONNX SHA-256, identical to our pin |
| --- | --- | --- |
| `uk_UA-mykyta-high` | `918f3543293909981ea60cba2d87cc37757ca0f6` | `081d253cd246d7d4d698c6dd147b74cad498dafd213527887a3a490519138243` |
| `uk_UA-oleksa-high` | `131603719a8377d2fcaec28649a53c8aedce70c1` | `e5524d8d6b3685abd6daa616edae22c782b1eaa1541c0e5922183cf5f2d155b7` |
| `uk_UA-tetiana-high` | `42be6e3f72a7c6042271236b94e48edffd1f0c63` | `1206d8447b99632badeb63d6132241f76cf551874e5254eb8836db36aed7c85c` |

We read these values from the author's Hugging Face tree and LFS metadata. We did not download duplicate weights. The pinned READMEs carry Apache-2.0. The author hosts repositories at [RomanStasyshyn](https://huggingface.co/RomanStasyshyn).

## Interpretation

- A missing license is not a reuse grant. Permission may appear in a card, a README, or an author statement. It does not have to appear only in a LICENSE file. See the [GitHub licensing documentation](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository).
- A dataset license does not license every model or recording. Whether weights are protected or derivative is a separate question. The word "model" does not prove that protected material is absent. See pages 28 to 30 on memorized expression in the [US Copyright Office training report](https://www.copyright.gov/ai/Copyright-and-Artificial-Intelligence-Part-3-Generative-AI-Training-Report-Pre-Publication-Version.pdf). This is a United States analysis. It is not universal.

## Remaining scope

We retrieved and read all 178 pinned cards. Most labels sit under Dataset; we do not promote those labels to model grants. Inventories are evidence. They are not an approval switch.

- Lisa's exact author-hosted file has no stated model terms; Irina's card lists the license as Unknown.
- The [Lessac discussion](https://huggingface.co/rhasspy/piper-voices/discussions/105) gives no blanket downstream grant. It distinguishes personal or research intent, dataset labels, and unresolved Lessac recording rights.
- Fasih's MIT declaration does not settle its initialization from Rohan to Lessac. Bass's Apache declaration does not resolve its Lessac ancestry. We do not declare either model categorically infringing in this review.
- Noncommercial, share-alike, and use-restricted terms are conditions to assess. They are not equivalent to a missing license. We continue to exclude unsupported pronunciation engines independently.

The owner explicitly requested that we withhold voices without established terms; we did not infer that instruction. This review made no release tag and submitted nothing to a store.
