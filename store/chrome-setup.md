# Finish the Chrome listing

Edit the existing 0.1.1 draft in [this item in the Developer Dashboard](https://chrome.google.com/webstore/devconsole/3d51579d-68ea-43dd-8ab5-be9bbaff6b53/nelfckaimfchkkkdbndhohiaiobljkdk/edit). Do not upload another ZIP. Do not create another item.

1. Open that item.
2. Complete the Store listing from the table below. Save your changes.
3. Complete Privacy practices from the answers below. Save your changes.
4. In Distribution, choose Public and your intended countries. Answer identity and trader-status questions from your actual circumstances. Save your changes.
5. Click Why can't I publish? Resolve any errors that remain. Share the exact wording of any remaining error with the agent if you need help.
6. If no errors remain, click Submit for review. Choose automatic publication after approval. Do not choose deferred or manual publication.
7. Tell the agent that you submitted the listing. Future release tags use the automatic publication pipeline.

## Store listing

| Field | Value |
| --- | --- |
| Name | Syllune: Offline Text to Speech |
| Summary, if editable | Copy the Short description from [listing.md](listing.md). |
| Description | Copy only the Full description from [listing.md](listing.md). |
| Category | Productivity; choose its accessibility category or subcategory if Chrome offers one. |
| Language | English |
| Icon | [icon-128.png](assets/icon-128.png) |
| Screenshots, in order | [reading-selection.png](assets/reading-selection.png), [voices-english.png](assets/voices-english.png), [voices-czech.png](assets/voices-czech.png) |
| Small promotional tile | [promo-small.png](assets/promo-small.png) |
| Marquee, if requested | [promo-marquee.png](assets/promo-marquee.png) |
| Homepage | `https://github.com/Fidasek009/syllune` |
| Support | `https://github.com/Fidasek009/syllune/issues` |

## Privacy practices

### Single purpose description

> Read user-requested web articles, selected text and PDFs aloud using speech synthesis inside the browser on the user's device, with synchronized highlighting and playback controls.

### Permission justifications

Paste each answer into its field.

| Permission | Answer |
| --- | --- |
| activeTab | Access the current page only after the user invokes Syllune, to read their selected text or the requested article and display synchronized highlighting and playback controls. |
| scripting | Inject the packaged page reader and playback controls into the user-requested tab to extract the requested text, highlight spoken words and scroll with playback. |
| contextMenus | Provide Read selection and Read page commands in the browser's right-click menu. |
| storage | Store voice choices and playback preferences locally, together with local model-management and limited technical diagnostic information. Reading text is not logged or uploaded. |
| unlimitedStorage | Store large voice-model files explicitly downloaded by the user for on-device speech. Users can delete downloaded models through voice management. |
| offscreen | Run local speech synthesis and audio playback in a Chrome offscreen document so reading continues independently of popup lifetime and tab switches. |
| Host permissions / optional hosts | Request access to a specific source site only when needed to fetch a PDF the user explicitly asks to read. Optional file access supports user-requested local PDFs where Chrome permits it. Access is not used to collect unrelated browsing activity. |

### Remote code

Choose No, I am not using remote code. JavaScript, WebAssembly, and PDF runtime code ship inside the extension. Downloaded voice weights are speech data; Listen streams prerecorded audio. Neither downloaded weights nor streamed previews load remote code.

### Data usage

Disclose Website content and Web history for the requested page or PDF URL. The extension handles that data locally for the requested reading. It does not build a browsing-history database. Certify all three limited-use statements: the extension does not sell data or transfer data for unrelated purposes; the extension does not use data for purposes unrelated to the requested reading; the extension does not use data to determine creditworthiness or lending eligibility. Do not claim that the extension handles no user data only because synthesis runs locally. The extension has no advertising or analytics. It does not transmit reading text or audio to the developer or to a speech service.

### Privacy policy URL

```text
https://github.com/Fidasek009/syllune/blob/main/PRIVACY.md
```

## Official guidance

[Listing](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) · [privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) · [local-data disclosures](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) · [distribution](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution) · [API publishing](https://developer.chrome.com/docs/webstore/using-api)
