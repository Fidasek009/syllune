# Known issues

## Opening an already-open local PDF may require choosing the file

Last reviewed: 2026-11-14.

Symptom: Syllune knows the file URL of an already-open local PDF, but that knowledge does not grant access to the file bytes.

Status: Chrome reads the file directly only after the user turns on "Allow access to file URLs" in the Syllune extension details page and accepts the one-time host grant. The setting is off on a fresh install; no API lets Syllune turn that setting on, and no API lets Syllune prompt the user for it. After the user grants access once, later PDFs open with one grant click. Firefox 153 and later has a separate permission named "Access local files on your computer", and that permission is also off by default. Requesting `file:///*` through `permissions.request()` does not grant that Firefox permission ([Firefox bug 2051082](https://bugzilla.mozilla.org/show_bug.cgi?id=2051082)). The tested Zen builds still blocked `fetch` after the grant; that report is unconfirmed, so direct reading may remain impossible in those Zen builds.

If direct access fails, the user chooses the PDF file in the Syllune reader. Chrome links to the settings switch that allows this choice once. Enabling that switch reloads the extension, so the user reopens the PDF after enabling it; no restart is needed. A `File` object that the user chooses stays on the local device, and Syllune does not upload it. No prompt, no manifest entry, and no policy grants file access before the user acts. Force-installed extensions still report `isAllowedFileSchemeAccess()` as false ([Chromium issue 577461554](https://issues.chromium.org/issues/577461554)). Firefox also blocks injection into its PDF viewer.

The references are [Mozilla file-access issue 2085199](https://bugzilla.mozilla.org/show_bug.cgi?id=2085199), [Firefox PDF-viewer restrictions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts#limitations), [file-picker restrictions](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/file#notes), [Chrome file-access settings](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions#allow-access), and [Chrome `SetAllowFileAccess`](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/extensions/extension_util.cc).

## PDF text is selected in Syllune's reader, not the browser's viewer

Last reviewed: 2026-11-24.

Symptom: Browser PDF viewers report only the selected string. They report no page, no character offsets, and no coordinates for that string. Extensions cannot inject scripts into those viewers. If the extension searched the PDF.js text for that string, the search could select a different occurrence of the same string.

Status: Syllune does not support selection in the browser viewer, and it does not guess the span. A PDF that opens in the native viewer opens in the Syllune reader tab instead. In that tab, selections map through the text layer with exact offsets. The user selects text in the Syllune reader and presses Play.

## First words of a new reading clip can be inaudible in Firefox and Zen

Last reviewed: 2026-11-14.

Symptom: On Windows and in Zen with Czech voices, the first words of a new clip can be inaudible. Firefox starts a new media resource more slowly than it continues one resource. The player uses one media element for each chunk. The voice output itself is clean, so the loss happens at the start of playback.

Status: This issue is unresolved. One continuous Web Audio stream avoided per-chunk starts, but that stream failed media-control activation in Firefox 159. Per-clip media elements stay in place to preserve the OS media controls. No fix on the extension side is available.

## CPU speech in Firefox and Zen runs on one WebAssembly thread and has no GPU path

Last reviewed: 2026-11-21.

Symptom: Chromium extension pages are cross-origin isolated, so workers in Chromium get `SharedArrayBuffer` and four ONNX Runtime threads. Firefox pages are not cross-origin isolated. In Firefox, `SharedArrayBuffer` is undefined, workers cannot receive one, and ONNX Runtime falls back to one thread. Zen 1.24b, which is based on Firefox 159, ignores the Chrome COOP and COEP manifest values, and extension pages cannot send those headers. Firefox 159 on Linux also lacks `navigator.gpu`.

Status: Syllune splits the voice model before its vocoder. Separate one-thread workers decode overlapping latent windows, and the code uses that split only when two threads are unavailable. Vocoders larger than 24 MB use up to four workers; smaller vocoders use two workers. The encoder and the flow stay on one thread. Each vocoder worker builds its own session, so the first clip pays a startup cost that later clips do not pay.

With a 48-character first clip on Linux, Cori High first audio fell from 7.6 s to 3.9 s. Later Cori High clips fell from 7.4 s to 3.0 s. Cori Medium first audio stayed in the range from 1.8 s to 1.9 s. Later Cori Medium clips fell from 0.8 s to 0.6 s. A packaged Zen probe with a simulated GPU stall reached playback in 2.9 s to 4.9 s. The comparison measurement was 4.8 s to 5.6 s.

Against a Zen page with a resident set size of 1.24 GB and no voice loaded, a cold Cori High voice added 0.34 GB of steady memory on one thread. With four workers it added 1.03 GB, and memory peaked at 1.66 GB. Each extra worker holds about 0.19 GB for the 55 MB High vocoder. The four-core target machine uses three workers. We have not measured that hardware.

Measurements on 2026-11-20 and 2026-11-21 used Linux probes with model bytes already in memory, so they exclude storage, player setup, and audio output. A Zen 1.24b extension probe reached the native `playing` event in 1.30 s, down from 3.35 s, for a cold Cori Medium selection on one CPU thread; a Chrome 159 probe reached it in 1.58 s, down from 3.30 s, with CPU fallback. Two runs per configuration measured median transfer-to-first-PCM time: in Chrome, Cori Medium improved from 2.57 s to 0.72 s and Cori High from 3.25 s to 1.45 s; in Firefox 159, Kasandra Medium improved from 3.21 s to 1.17 s. A Zen test copy with a simulated GPU load stall reached playback in 4.79 s, down from 9.68 s with serial fallback, and a simulated first-inference stall reached playback in 5.09 s, down from 8.81 s; after a rebuild, the load-stall run reached playback in 4.59 s. A paired Chromium CPU-worker run across all 171 available voices generated first PCM sooner in 128 pairs on the first pass, with a median 3.19× improvement in transfer-to-PCM time, and all 43 remaining voices were faster on a second pass with reversed order. A Zen storage probe measured seven reads of the 114 MB Cori High model: median IndexedDB-to-buffer time was 377 ms with an ArrayBuffer record and 179 ms with a Blob. Merging duplicate operations reduced the graph from 6,554 to 3,479 nodes; median worker setup fell from 529 ms to 392 ms across two runs per condition. A matched comparison on 2026-11-21, with the same instrumented Cori bytes and CPU backend in each browser, found equivalent per-thread speed: Cori Medium first clip took 1.50–1.58 s in Zen and 0.76–0.95 s in Chromium, Cori High took 9.9–10.9 s and 3.0–3.3 s, and Chromium forced to one thread took 1.70–1.72 s and 10.1–10.2 s, matching Zen within run-to-run variation. A Chromium software WebGPU probe with the JSPI build reduced median Cori High worker setup from 3.58 s to 2.22 s and transfer-to-first-PCM time for one short Cori Medium phrase from 16.33 s to 14.58 s; the packaged build still uses Asyncify, and the probe provides no physical GPU latency measurement.

## Acceptance gates that remain open

Status: Performance is waived as a version 1 blocker; the owner removed it as a release blocker on 2026-11-06. The goal of one second warm and two seconds cold for a medium model stays a target, and measured cold startup exceeds that target.

- Reading benchmarks remain open: MD Dash passes sentence navigation, including Previous after Next, and full listening and extraction on both articles, on Clean Code, and on the thesis remain open.
- Lifecycle checks remain open; the project must verify tab switches, navigation and closure, cross-tab replacement, interrupted loading, speed and voice changes, source mutation, and stale-work cancellation.
- GPU, CPU, and platform checks remain open; the project has tested no physical GPU and no Windows machine, and it must verify GPU correctness, device loss, CPU fallback, memory use, and the 4-core and 8 GB baseline.
- Speech and catalog checks remain open; the project must listen across the speed variants and the quality variants, validate pitch, test numbers, abbreviations, and mixed scripts, and clear additional supported languages and voice variants.
- Licensing and distribution checks remain open; Syllune source code is MIT, Spellophone and eSpeak NG make the combined distribution GPL-covered, and the project supplies pinned sources, access directions, and notices. Syllune recordings replace the upstream samples, and model grants, model lineage, and output terms stay separate questions; the materials check settles none of these questions.
- User interface and accessibility checks remain open; some keyboard checks and some visual checks exist, and checks for keyboard use, focus, contrast, assistive technology, responsive layout, and recovery remain.

A successful build, a smoke test, or a rendered PDF does not close any of these gates; the evidence for a gate must cover the requirement itself.

## Catalog open items

Status: The model `de_DE-thorsten_emotional-medium` reads with its first speaker, `amused`. Exclude this model or record a neutral-speaker preview before you present the model as a normal reading voice. Verify the model `sr_RS-serbski_institut-medium`: its speaker IDs are `dsb` and `hsb`, which are Lower Sorbian and Upper Sorbian language codes, not Serbian voice names. Correct the language label, and exclude the model if it cannot read Serbian.
