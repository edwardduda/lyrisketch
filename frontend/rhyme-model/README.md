# Browser rhyme search

After the lyric editor mounts, an idle callback starts a dedicated Web Worker. Opening
Tools → Rhymes starts it immediately and shares the same loading promise. Browsers
reporting Data Saver skip the speculative load. The worker downloads about 63.5 MiB
before HTTP compression, reading the vector chunks sequentially at low priority.
It verifies the asset lengths and, in secure contexts, SHA-256 hashes. Cache Storage
holds the content-addressed files when available. A successful load prunes old versions.
Browser eviction can require another download. The editor itself still needs to load.

The worker uses the model's saved FP16 embeddings for both candidate scoring and dictionary
queries. Aliases share pronunciation vectors. The 856 query-only pronunciations use
Core ML outputs in `extra.bin`. The encoder runs during export, so a browser search
requires no encoder service or additional model weights. The dictionary has 125,927
keys and the WASM kernel searches 114,772 rows. Unlisted words still need a pronunciation.
The existing [static lists](../rhymes-data/README.md) provide reduced coverage when
the worker cannot start or the model fails to load.

## Build

Pull Git LFS data for `frontend/ios/App/App/Rhymes/rhyme-vectors.bin`. Run
`npm run build` in `frontend`. Vite checks that the vectors match the index and emits
the web assets under `dist/rhyme-model`. Native builds omit this data.

When replacing the native export, run these commands from the repository root
on macOS with the project ML dependencies. Keep the full candidate set.
The last two steps are needed only when rebuilding the
[C++ kernel](../../ml/phonetic-embeddings/browser-bench/five/search.cpp).
Use Clang with the wasm32 target and set ZIG to a Zig 0.14.1 executable.

```sh
.venv/bin/python ml/phonetic-embeddings/export_browser.py
(cd ml/phonetic-embeddings/browser-bench/five && sh build.sh)
cp ml/phonetic-embeddings/browser-bench/five/halfsimd.wasm frontend/rhyme-model/search.wasm
```

Update the kernel and the checks in `src/lib/rhymeEngine.ts` together if dimensions,
candidate count or pool size change. Run `npm test` in `frontend`. For a browser
check, open `/e2e/transitions.html?delay=40` on the Vite development server.
Verify that requests to `/rhyme-model/` start after the editor appears. Search
for “dreams” and reload. Cache Storage should satisfy the second model load.
