# Bundled pronunciation data

`cmudict.json` contains CMUdict 1.1.3 pronunciations with syllabify 0.5.1 syllable
boundaries. Each value is an array of alternate pronunciations. Spaces separate
ARPAbet phones; `/` separates syllables. Entries without vowels are omitted.

Regenerate from the repository root with:

```sh
.venv/bin/python scripts/export_worker_dictionary.py
```

The exporter uses the existing Python environment. Cloudflare builds use the
committed JSON and do not install or run Python. Preserve `CMUDICT-LICENSE`
when redistributing the dictionary. Contextual POS tagging is provided by the
separately pinned Wink NLP and English web model npm packages.
