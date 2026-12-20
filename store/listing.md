# Store submission copy

Updated 2026-12-08. This copy does not close the product or license acceptance gates. The registered publisher must supply account identity and legal declarations.

## Name

Syllune: Offline Text to Speech

## Short description

Natural-sounding voices. On your computer. Read articles, selected text, and PDFs. Download a voice once, then listen offline.

## Full description

Natural-sounding voices. On your computer.

Syllune reads articles, selected text, and PDFs in Chrome and Firefox. Download a voice once. Then listen offline on your computer. Your reading text and synthesized audio never go to a speech service.

Select what you want to hear. Select a passage, right-click, and choose Read selection. If the selection has one word, Syllune continues reading from that word onward. If the selection has more than one word, Syllune reads only that passage. Start an article from the extension button or from the right-click menu on the page. PDFs open in a separate reader tab. The original tab stays open. Browser restrictions and optional site and file permissions can affect PDF access.

Keep the controls where you read. Use one compact playback bar to pause, move back or forward one sentence, and adjust speed, volume, or voice. The bar highlights each word as Syllune reads it. The bar scrolls the page so you can follow along.

Hear a voice before you download it. Press the play icon for a voice to hear a prerecorded sample. Syllune makes the sample with the same voice model and the same local speech engine it uses for reading. English and Czech are available. Syllune also offers additional languages and quality choices. Download only the voices you want. Delete a voice when you no longer need that voice. Quality and startup time vary by model and by device.

Speech runs inside the extension. Syllune needs no account, subscription, helper app, advertising, analytics, or telemetry. You need a network connection for voice downloads, streamed samples, and online documents. Speech works offline only after you explicitly download a voice and install its required assets. You also need the source text on the computer.

Original application source is open source under MIT; the combined application includes GPL-covered runtime code, and voices and previews have separate terms. Source code, license notices, and support are at https://github.com/Fidasek009/syllune.

Release source-access directions are at https://github.com/Fidasek009/syllune/blob/main/vendor/source/SOURCE-ACCESS.md. The directions include third-party source. Select the tag that matches your installed version. Access is public and free; reviewers do not need an account.

## Links

Homepage and source: https://github.com/Fidasek009/syllune; support: https://github.com/Fidasek009/syllune/issues; privacy policy: https://github.com/Fidasek009/syllune/blob/main/PRIVACY.md; third-party terms: https://github.com/Fidasek009/syllune/blob/main/docs/licensing.md.

## Assets supplied

- `assets/icon-128.png` is the store icon; the extension also ships PNG files in sizes 16, 32, 48, 64, 96, and 128.
- `assets/promo-small.png` is a 440 × 280 original promotional tile.
- `assets/promo-marquee.png` is a 1400 × 560 optional original promotional tile.
- `assets/reading-selection.png` is a 1280 × 800 screenshot of actual selection playback on an original local demo article; use this screenshot first.
- `assets/voices-english.png` is a 1280 × 800 screenshot of the actual English voice catalog.
- `assets/voices-czech.png` is a 1280 × 800 screenshot of the actual Czech voice catalog.
- `../assets/brand/syllune.svg` is the editable original icon source.

For the voice screenshots, the capture used the production catalog in a fresh isolated Chrome profile before any voice downloads. For the reading screenshot, the capture script downloads the LJSpeech medium voice through the product's Download control. The script starts the real reader through its background message contract. The script captures the highlighted word after local synthesis and a Play gesture. The capture shows no fabricated playback state. The capture shows no fabricated highlight. The capture does not stream samples. The scripted entry does not prove native context-menu activation, acoustic quality, latency, or offline operation. The promotional artwork is original; it borrows no third-party branding.

## Reviewer instructions

Use current Chrome or Firefox on Windows or Linux. Download a supported English or Czech voice model. Select text in a web article. Choose Read selection. If you select one word, Syllune reads from that word onward; a longer selection stays within its bounds. PDFs open in a new extension reader tab. Voice management links to the separate model terms and sample terms. The build procedure is in `SOURCE_CODE_REVIEW.md`. The open acceptance limitations are in `docs/known-issues.md`.

## Privacy and permission declaration notes

The extension has one purpose. It reads only the web text, selected text, and PDF text that the user asks it to read, and it reads that text on the computer. Syllune does not upload reading content for speech. The privacy policy discloses model downloads and sample streams that the user starts explicitly. Do not declare that the extension never makes network requests. Optional host and file permissions let Syllune fetch PDFs and recover PDF access. Use `PRIVACY.md` and the actual built manifest to justify each permission.

The original code's MIT license is not a blanket license for the bundled package. Store license declarations must reflect the combined GPL-covered extension and the completed corresponding-source arrangement. This listing copy does not clear publication. See `NOTICE.md` and `docs/licensing.md`.

## Current release licensing state (2026-11-05)

The [licensing checklist](../docs/licensing.md) records the notices we supplied, the pinned sources and build materials, and the model and output assessments that remain open. CI verifies the supplied materials and does not create a separate approval record. That verification does not resolve the open questions. It does not establish release readiness. Kasandra medium has an owner-issued CC BY 4.0 grant tied to our exact checkpoint (Ondřej Šimek; Piper PR #93). LJSpeech medium has a public-domain grant from its original trainer. Preserve the former attribution, source, and license notices for Kasandra medium. Preserve the local graph-change notices. Do not declare that this grant clears all Czech voices or all previews.

## Positioning and name checks

This check is dated 2026-11-10. The brand is Syllune, pronounced "sih-LOON". "Offline text to speech" describes the category; it is not the brand. Keep permanent store item IDs and archive filenames stable so existing users keep their update path.

Lead with "Natural-sounding voices. On your computer." Put the quality claim and local processing together in the headline and the opening. State in the supporting copy that speech works offline only after a voice download and that reading text does not go to a speech service. This wording stops a reader from mistaking "on your computer" for cloud playback. Use the same name, the same orange S icon, and the same headline throughout. Show the selected passage and real playback first. Show actual voice samples as proof. "Premium" means the controls stay together and stay out of the way; it does not mean a paid tier.

Offline speech is not exclusive to this project. [LSD Software's Read Aloud listing](https://addons.mozilla.org/en-US/firefox/addon/read-aloud/) describes local standard voices and optional cloud voices. [GlowReadTTS's repository](https://github.com/lavellehatcherjr/GlowReadTTS) describes bundled voices that run on the device. These listings and this repository are primary sources. They rule out "the only offline reader" as a defensible claim. They do not establish comparative quality or reliability.

Exact-name web searches and indexed Chrome Web Store and Firefox Add-ons searches returned no Syllune extension listing. Unrelated gaming profiles use the same word. This check searched only those sources. It does not prove global uniqueness, domain availability, or trademark clearance. Do not claim exclusive rights. Do not register a domain without the relevant authorization. Do not pay for brand assets without the relevant authorization. An initial search rejected Stillread and Hushread because [Stillread](https://stillread.app/) and [Hushread](https://hushread.com/) already name reading products.

[Chrome's listing requirements](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements) require accurate metadata. They prohibit keyword spam and disallow unattributed or anonymous testimonials. [Mozilla's add-on policies](https://extensionworkshop.com/documentation/publish/add-on-policies/) also govern submissions. Keep installation links tied to verified live listings. Do not use "best", "most natural", "instant", "zero network requests", invented ratings, or an implied Microsoft affiliation. Acceptance testing for natural-sounding speech and target-device performance remains open in [known issues](../docs/known-issues.md).

## Launch drafts

These sections contain prepared copy. They are not published posts. Before you launch, confirm the installation links and the product and license gates. Include links to the actual release and the known issues. Disclose that the author builds the extension. Follow the rules of each community; do not post the same message in many places.

### Developer and open-source communities

The title is "Syllune, natural-sounding voices that run on your computer".

I build Syllune. Syllune reads selected text, articles, and PDFs with natural-sounding voices inside the extension. Download a voice once. Then listen offline. Syllune needs no account, subscription, or helper app. Your reading text never goes to a speech service. Select a passage to hear only that passage. Syllune highlights each word and shows a compact playback bar. Hear a sample before you choose a download. Syllune makes the sample with the same voice model and local speech engine it uses for reading. Online documents and streamed samples still need a network connection.

Source code and current limitations are at https://github.com/Fidasek009/syllune. The original application code is MIT; the combined extension and the voice models have separate terms. Please send feedback on reading order, voice quality, and keyboard use. Include your browser, operating system, and chosen voice. Do not post private text or private documents.

### Short social post

Natural-sounding voices. On your computer. Syllune reads selected text, articles, and PDFs. Download a voice once. Then listen offline. Your reading text never goes to a speech service. Hear a sample before you choose a download. Syllune needs no account or subscription. Online documents and streamed samples still need a network connection. I build Syllune. Source code is at https://github.com/Fidasek009/syllune

### Demo sequence

Record a real Chrome or Firefox session with a downloaded voice. Show a selected passage. Use the native Read selection menu. Show playback. Show the highlighted word. Use the actual playback bar to pause and skip sentences. Use unmodified synthesized audio. Do not add a voiceover. A voiceover could be mistaken for the product. Do not cut the startup delay in a way that implies continuous real-time playback. Label each offline claim with the words "Voice downloaded before recording". To show offline playback, disconnect after you download a voice. Verify playback after you disconnect. A screenshot alone is not evidence of offline playback.

## Visibility work

1. Use the same brand and description in the built extension and in the store listings. Put the reading screenshot first. Put voice choice second. Add a verified direct install link for each browser. Put the setup requirements next to that install link.
2. Publish a demo and a versioned release. State the known limitations. Put natural-sounding voices and local speech together in the first paragraph. Use actual synthesized audio as proof. Do not present Windows support, GPU behavior, or latency as verified until acceptance evidence covers Windows support, GPU behavior, and latency.
3. Make separate submissions for browser-extension, local-AI, privacy, and open-source communities. Disclose each submission. For Czech outreach, use a demo with a Czech voice. Do not use an English demo with a translated caption. Check the rules of each community before you post. This file does not authorize contact with third parties.
4. Give reviewers the exact build, voice, and test passage from the demo. Invite independent listening comparisons. Do not claim that Syllune wins those comparisons. Use a quote only with permission and a named attribution. Do not change the meaning of a quote.
5. Measure visibility and conversion from aggregate store impressions, listing visits, and installs. Record the copy version and the observation dates. Do not add telemetry, fingerprinting, or review prompts to the extension. Change one listing element at a time; do not claim fabricated uplift.

The agent owns the copy, artwork, screenshots, and release preparation. This repository edit does not include public posting, advertising spend, domain registration, or store publication.
