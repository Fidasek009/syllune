# Source access for recipients

Original Syllune files remain MIT; the combined application includes GPL-covered code and preserves the applicable GPL rights of recipients; the MIT label does not license every bundled component.

[`provenance.json`](provenance.json) and [the source ledger](remote-sources.json) record the exact versions, revisions, archive URLs, and checksums for every item below. This file gives the access route and the limits of that evidence once. This file does not repeat the ledger.

## Get the source

1. Open the [public Syllune repository](https://github.com/Fidasek009/syllune). Select the tag that matches the installed release. Download the source archive for that tag. You do not need a store reviewer account, payment, or a publisher request; the archive supplies our TypeScript source, packaging changes, Bun lockfile, build instructions, and the preserved third-party sources and recipes under `vendor/`.
2. Take the Spellophone, eSpeak NG, and WXT archives from [README.md](README.md). `provenance.json` records their revisions and hashes. The README covers the dictionary patch, the pronunciation data rename, and the supplier build relationship.
3. Use the pinned archive links in the ledger for other bundled code. The `recipes/` directory preserves relevant supplier files unchanged. Each preserved filename ends with `.txt`. Remove that suffix when you place a file into an extracted supplier tree.
4. Build the extension with the Bun procedure in [`SOURCE_CODE_REVIEW.md`](../../SOURCE_CODE_REVIEW.md). Rebuilding upstream native dependencies is separate work; building this extension uses the pinned published packages. Supplier reference scripts use Python, CMake, Emscripten, Rust, and JavaScript; those scripts do not add a Node requirement to the toolchain of this project.

This access route uses the equivalent-source-access mechanism in [GPLv3 section 6(d)](https://www.gnu.org/licenses/gpl-3.0.html#section6). The route includes clearly identified third-party servers. See the [FSF FAQ](https://www.gnu.org/licenses/gpl-faq.en.html#SourceAndBinaryOnDifferentSites). Maintainers must keep the required source available while they convey the binaries; maintainers must repair or mirror a broken upstream URL. A private Firefox reviewer ZIP does not substitute for recipient access.

## ONNX Runtime Web

The ledger pins the full source archive for ONNX Runtime Web. The ledger identifies the preferred JavaScript and TypeScript source in `js/web/lib` and `js/common/lib`; the ledger identifies the native code in `onnxruntime/`, `include/`, and `cmake/`. The ledger identifies the published JavaScript variants in `js/web/script/build.ts`. The ledger identifies supplier dependency locks. `scripts/prepare-runtime.ts` records the files that this project bundles or copies; the script also records hashes for those files. Transitive packages that npm installs do not need to match versions that suppliers compiled into minified bundles.

Preserved recipes define the supplier build targets and flags. The recipes include `linux-wasm-ci.yml`, `onnxruntime_webassembly.cmake`, and the WebGPU CMake files. `cmake/deps.txt` gives archive URLs and pins; `cmake/external/onnxruntime_external_deps.cmake` applies the preserved patches. The ONNX git submodule is not automatically the selected source for every build; default FetchContent builds use the ONNX archive from `deps.txt`. The ledger also records the Emscripten source for the pinned SDK. Nobody needs to rely on a blanket exemption claim for compiler-runtime source. Syllune does not automatically ship general-purpose compiler executables or build-only development dependencies.

## PDF.js decoders

The ledger pins the full PDF.js source at the published package `gitHead`. The ledger maps each shipped decoder to its wrapper repository and build recipe. The shipped decoders are OpenJPEG, JBIG2/CCITT, qcms, and QuickJS. The ledger also maps each shipped decoder to its native source. Syllune maintainers compared the installed decoder WASM files with the `external/` files at that revision by SHA-256. Each external README identifies separate Mozilla wrapper and build repositories.

The ledger limits what these sources prove. Read the limits below before you rely on the sources.

- Syllune inferred the OpenJPEG and QuickJS wrapper revisions from the latest wrapper commit before the PDF binary update; the Dockerfiles pin the native revisions explicitly. These mappings do not claim supplier-signed native build attestations.
- The qcms Dockerfile runs `cargo update`. The committed lock is therefore stale for the shipped WASM. The ledger records the versions that the shipped metadata identifies; use the pinned sources in the ledger for those embedded portions. Walrus is a build tool. Syllune does not automatically embed Walrus as runtime code.
- The other decoder Dockerfiles use an undigested `emsdk:latest` image. Syllune preserves the actual recipes and native sources; Syllune does not invent an exact compiler version. GPL source delivery does not always require exact compiler output hashes. This audit has not independently rebuilt upstream native artifacts.

These source materials contain no model weights, training recordings, or preview audio. Read [`docs/licensing.md`](../../docs/licensing.md) for the scopes and terms for those materials.
