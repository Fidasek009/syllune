# Product brief

This brief started on 2026-10-29. The user confirmed the answers recorded here. The implementation and the open acceptance gates live in [engineering](engineering.md) and [known issues](known-issues.md). This file does not repeat requirements that AGENTS.md § Confirmed product requirements already states; this file keeps only additions, supersessions, benchmarks, dated evidence, and open questions.

## Brand and marketing additions

- Trademark clearance for the name Syllune is incomplete. The owner gave marketing direction for the name and artwork and did not select the name. [AGENTS.md](../AGENTS.md) § Brand and marketing owns the name, store title, repository, and artwork rules.
- The word "Computer" in the headline means the desktop target. Sample recordings must come from the same voice models and the same local engine that the extension uses for reading. Premium means fewer interruptions and clear controls. Premium does not mean a paid tier, and premium does not mean more settings. Positioning evidence and promotion constraints live in [store materials](../store/listing.md).

## Reading behavior additions

- Auto-scroll follows playback. Auto-scroll does not fight a user who scrolls on purpose.
- The reader preserves meaningful dots in domain names such as `consensus.app`, and the voice speaks the word "dot" for those dots. A period that ends a sentence stays a natural pause. The reader corrects whitespace mapping in PDFs. The reader does not strip periods, and the reader does not insert a space after every period.
- Single-word scopes follow the rules confirmed on 2026-12-08. A term can be a hyphenated compound such as "COVID-19" or "state-of-the-art". The segmentation code still handles languages that write words without spaces. A selection that contains only punctuation still continues reading when the selection is not empty; if the user makes no selection, the current scope does not change. The reader loads a continuous scope in portions, and the reader does not load the whole remainder before playback starts. On the web, a portion keeps the text that the user selected explicitly, even when that text sits inside navigation or a header; article exclusions apply only to the text that follows the selection. For a PDF, a portion prepares at most one following page at a time. The reader keeps loaded text and DOM mappings available for sentence navigation and replay. When the user stops reading or replaces a scope, the extension marks pending extraction as invalid.

## Interface, models, and downloads additions

- The interface shows the actual model size before the user downloads the model. Model selection and model management are justified parts of the product UI. The interface does not expose engine names, execution providers, worker counts, or other implementation settings.
- A preview may need the network only when the sample is not already cached; the extension never sends selected text or page text to a server.
- The extension never auto-installs a default voice. When the user starts reading and no suitable model is installed, the extension shows the shortest clear path to a model that the user can select and download. Once a suitable model is ready, the extension remembers the chosen voice and speed on the local device. The extension chooses the backend automatically.
- Downloads, preview, and delete live in a small secondary view. The user reaches that view from the voice choice in the bar. The bar stays a playback bar and does not become a dashboard.
- Using several workers is an architectural interest only. A second worker is not a requirement, and the worker count is not a user setting. The project tests one synthesis worker plus bounded read-ahead first. The project measures any extra workers against CPU contention, duplicated model memory, and the 4-core/8-GB baseline.
- Users must be able to tell the speed control apart from a playback timeline. Download, delete, listen, and pause buttons use icons only, under a change confirmed on 2026-11-10 that supersedes the earlier text labels. The icons are compact and familiar, and the buttons have tooltips. Each button has a voice-specific accessible name, and the bar shows a visible focus indicator. Delete is red.
- The in-page bar adds no overscroll space. When the user activates the toolbar button again, the extension reveals the existing controls. The extension opens no new overlay, and the extension does not move the reading position. Users reach voices and settings from the bar; the browser Options entry remains acceptable.
- The Previous button needs a fix on the actual MD Dash benchmark article, and the team must verify that fix on that article. Prose test fixtures alone do not prove the fix.
- Readiness was confirmed on 2026-10-30. An empty or disabled bar is not an acceptable setup screen. When no usable voice exists, the bar shows only a compact explanation, a "Choose a voice" button, and a Close button; when a voice is available, the bar shows compact controls and a populated voice choice. The extension puts routine Reading or Paused status in accessible announcements rather than in a permanent second row; the bar shows visible feedback only when preparation needs attention, when the user gives a playback gesture, or when an error occurs. The bar sizes itself to its content, and this sizing also covers narrow layouts and dark mode.
- Voice filters were confirmed on 2026-10-30. Separate Language and Quality dropdowns sit beside search, and users can see both dropdowns. All three filters work together; the default includes all languages and all qualities, namely Extra low, Low, Medium, and High. Filtering stays on the local device, and the interface gives clear feedback when no result matches. A compact License link shows the license for each model. Model cards do not show full license URLs or extended provenance text.
- Slow and failed downloads follow the rules confirmed on 2026-10-30. A download that is still progressing does not stop because it has taken a long time. The interface reports a stall or a network failure on the card for the affected model. Error text stays visible while the user filters the list. The user can retry a failed download explicitly. The interface distinguishes a cancellation from a failure. The interface never shows a partial or unverified file as installed.
- Language labels follow the rules confirmed on 2026-11-01. The interface shortens redundant language-region labels; the interface keeps the region when the region distinguishes catalog locales, and this rule includes English. The voice picker stays compact.
- Volume follows the rules confirmed on 2026-11-01. Volume sits among the listening controls in a clear hierarchy. A speaker button reveals the native slider control; the volume setting persists and applies to playback. Playback keeps the original speech and pitch when the volume changes. Speed and volume use the same kind of floating adjustment, so the bar stays compact.
- The interface never shows a separate success message when a download or a deletion finishes, in any view; the button or the progress display on the card gives the feedback. A failure appears beside the affected card. When a reader fails or closes, the user can make a fresh selection, and the extension accepts that selection without reloading the source page.
- The reader joins a word that the source hyphenates at a line break, such as `in-\nfrastructure`. The reader preserves real compounds such as `pre-exascale`, and the reader preserves dots in domain names. The reader highlights every printed fragment of a word that it speaks.
- The extension prevents avoidable phonemizer annotation failures. When a pronunciation failure comes from a specific passage in the source, the reader isolates that passage, keeps the usable speech, and tells the user that the reader skipped text. Users can tell a cancellation or a runtime failure apart from a content failure.

## Benchmarks, PDF behavior, and diagnostics

- The easy benchmark is <https://filipkrasa.salonek.org/projects/md-dash/>.
- The medium benchmark is <https://artificialanalysis.ai/articles/artificial-analysis-intelligence-index-v5>.
- The primary PDF benchmark, confirmed on 2026-12-10, is <https://www.lkhibra.ma/books/clean-code.pdf>.
- The retained PDF regression benchmark is <https://is.muni.cz/th/wdhgd/bc.pdf>.

Both articles and both PDFs must work in the first release. For each benchmark, the project must define extraction order, selected-text behavior, sentence navigation, word highlighting, and auto-scroll. A benchmark does not pass only because its URL fetches or because the reader extracts some text.

Current PDF evidence lives in [engineering](engineering.md#pdf-benchmarks).

A reported PDF failure (MUNI thesis, latest stable Zen, US medium voice; exact Zen and GPU versions unknown) is diagnostic evidence only, not the baseline.

Native PDF viewer behavior was confirmed on 2026-11-24. Chrome and Firefox expose only the selected string from their built-in viewers. Neither browser exposes the page number or the coordinates, and neither built-in viewer accepts scripts. Syllune does not map a selected string back into the document to find its place. When a user opens a PDF from a native viewer, Syllune opens the extension reader tab. The extension reads only selections that the user makes in the extension reader tab. This rule prevents a selection from resolving to a different occurrence of the same text. Reading a selection from the native viewer directly is not supported.

PDF decoration filtering was confirmed on 2026-12-08. The implementation lives in `src/reading/pdf-decorations.ts`, and the filter follows the rules below.

- During whole-document reading and continuation, the reader skips headers, footers, and page numbers that the filter detects. The PDF stays visually unchanged. The reader always reads text that the user selected explicitly, and the reader reads a selected header as well. The reader keeps headings, captions, footnotes, and uncertain text. The product has no setting for decoration filtering.
- The filter checks the outer 18% of the page. Only the topmost text line can count as a running header. Isolated text counts as decoration only when matching text appears at a similar height on at least three pages. Matching text on alternating pages also counts toward the three pages. An isolated Arabic number at the bottom edge needs no repetition to count as a page number. An explicit `Page 2` label or a `2 / 10` label also needs no repetition.
- Numbered headers can also match by sequence. The first span of a numbered header is an Arabic or Roman numeral. That numeral can stand alone. The numeral can also sit apart from the title by more than three text heights in the horizontal direction. At least three pages must match on numeral style, on the page edge, on height, and on the offset between the numeral and the PDF page number. This rule lets the filter remove a page number that sits close to other text. The reader keeps a nearby footnote marker readable when no matching sequence exists. The filter leaves pages with rotated text unfiltered.
- Continuation uses every page that the reader has already extracted as evidence about the margins. Continuation does not extract extra pages for that evidence. The reader keeps a word that spans a page boundary together in one normalization pass. The filter leaves the thesis with its one-off `1. Introduction` running header, and the filter leaves the thesis with its unique table caption.

## Catalog, engineering, and release additions

- At launch, the extension includes the full catalog of all languages and variants, with US English and Czech included. Entry counts come from `src/speech/catalog.ts`/`voices.json`. Inclusion in the catalog does not mean the phonemizer works for that voice, and inclusion does not mean license clearance covers that voice. Runtime compatibility also does not establish license acceptance or acoustic-quality acceptance. Evidence lives in the [compatibility evidence](evidence/piper-compatibility-2026-11-06.json) file. Two inspected browser Piper wrappers do not replace this adapter: neither returns original-word positions, so the project keeps Spellophone/eSpeak NG and ONNX Runtime Web and corrects the small adapter instead of adding a second model, runtime, and cache stack. That assessment covers those two interfaces and does not claim that no suitable library can ever exist.
- The project does not authorize contact with third parties for previews. [voice-previews/README.md](../voice-previews/README.md) owns hosting and playback rules.
- Public distribution through the Chrome Web Store and listed distribution through Firefox AMO were confirmed on 2026-11-05, with no monetization and no account system. Account and credential access, store review, and license acceptance remain external constraints; the project reports the actual state of each constraint and does not shift these tasks back to the owner.

## Live playback speed (2026-11-14)

Speed applies to active and preloaded media elements, so a speed change needs no restart of synthesis and no retiming of words. A voice change still restarts synthesis. This change supersedes the earlier preference for model-duration control. The [HTML media specification](https://html.spec.whatwg.org/multipage/media.html#dom-media-preservespitch) defines pitch preservation. Listening quality and underruns at faster speeds still need measurements on representative hardware.

## Remaining questions

1. What extraction behavior does the project expect for citations, bibliography, tables, and formulas in the thesis PDF? PDF decoration filtering covers headers, footers, captions, and footnotes, as stated above. Correct reading order and no dropped prose remain fundamental requirements.
2. What playback-speed range does the user need? The project must measure performance at the speeds in that range.
3. Should model deletion stop an active reading session that uses that model? The current implementation invalidates the loaded model.
4. What should private-browsing behavior be? Public store distribution is confirmed, as stated above.
5. Is offline reading sufficient after the user deliberately provisions a model, or must a user also be able to provision models without internet access?

Do not ask again about the answered topics listed next: setup, reading scope, hardware, downloads, Piper UX, languages, licensing, controls, highlighting, auto-scroll, continuity, and sentence clicking.
