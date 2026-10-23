# LyriSketch architecture

LyriSketch checks whether replacement lyrics *structurally* fit an original "scaffold"
(dummy lyric). It looks at syllables, stress, meter, grammatical shape and rhyme. Deterministic analysis does not
judge artistic quality. The separate, opt-in Critique tool sends selected text to
a configured AI provider for songwriting feedback; see [Critique](critique.md).

## Components

The hosted app is a React SPA and a TypeScript Cloudflare Worker on the same origin.
The Worker talks to Supabase through two Data API functions.

```
frontend/src/ (React + TipTap)
        │  HTTP /api
        ▼
frontend/cloudflare/worker.ts
        ├── analysis.ts / phonetics.ts / rhyme.ts / compare.ts
        │     CMU dict + Wink NLP; analyzer version worker-wink-1.0.0
        └── Supabase Data API
              songcraft_api / songcraft_commit_analysis
```

`backend/analysis/` is the legacy local Python reference (analyzer version
`rules-0.1.0`). The Worker uses Wink NLP instead of spaCy, so grammar tags and
scores can differ. Cached profiles are not shared between the two analyzers.

Inference, scoring, storage and rendering are kept separate:

| Layer | Owns | Swappable? |
|---|---|---|
| `frontend/cloudflare/phonetics.ts`, `analysis.ts` | text → `WordProfile`s (syllables, lexical stress, phonemes, POS) | Yes. A later annotator can emit the same profiles. |
| `frontend/cloudflare/analysis.ts`, `rhyme.ts`, `compare.ts` | Deterministic scoring over profiles | Pure functions; weights live next to the Worker analysis code |
| `frontend/cloudflare/analysis.ts` | Draft-level assembly: line positions, rhyme groups per section, scaffold alignment | Pure; takes cached profiles as input |
| `public.songcraft_api`, `public.songcraft_commit_analysis` | Autosave, revisions, profile cache, overrides | Storage only |
| `frontend/src/editor/analysisPlugin.ts` | Underline and rhyme-chip decorations | Rendering only |

## Rule-based baseline (current)

- **Pronunciation** (`phonetics.py`): the `syllabify` library (CMU dict, ARPAbet) provides
  syllables with onset/nucleus/coda and lexical stress. *All* CMU variants are kept, so words
  like *fire* (1–2) and *every* (2–3) get flexible counts. Lookup chain: CMU → possessive →
  derived (stem + regular suffix, or two-word compound) → orthographic vowel-group heuristic.
  Each word records its `source` and `confidence`. Heuristic words show a dotted underline.
- **Orthographic syllable spans** are approximate (vowel groups, split medial consonant
  clusters). syllabify works on phonemes, not letters, so this is a known gap.
- **Metrical weight** (`stress.py`): polysyllables keep lexical stress (1→1.0, 2→0.5, 0→0).
  Monosyllables are weak if spaCy tags them as function words (DET/ADP/PRON/AUX/CCONJ/SCONJ/PART)
  and strong otherwise. They are also marked *flexible*, because singers can shift them. A line-final
  monosyllable is at least medium.
- **Meter**: best fit of iambic/trochaic/anapestic/dactylic templates; below 0.6 → "free".
  Per-syllable fit drives the underline in meter mode, and in automatic mode when no
  scaffold comparison exists. Explicit scaffold mode leaves unmatched lines unscored.
- **Rhyme** (`rhyme.py`): the tail runs from the last primary-stressed vowel. Pair types:
  identical, perfect, slant (same vowel + same-manner consonants, near vowels, or a trailing
  inflection), assonance, consonance, weak (matching unstressed final rime), none. Each pair
  takes the best result over all pronunciation variants. Schemes come from greedy grouping per
  section (score ≥ 0.5). User overrides join the group *currently shown* with that letter.
- **Comparison** (`compare.py`), with weights in `config.COMPARE_WEIGHTS`:
  - syllables: distance between possible-count ranges, −0.25 per syllable
  - stress: Needleman–Wunsch over metrical weights. The gap cost (−2) is high enough that equal-length
    lines align 1:1. A hard clash (strong vs weak, neither flexible) is reported as `bad`;
    flexible mismatches are "soft shifts". Syllables that can be elided on either side are
    barely penalized.
  - rhyme: does the candidate's end word rhyme with the candidate's lines *aligned to the
    scaffold line's rhyme partners*, at the scaffold's strength?
  - pos: normalized edit distance over UPOS tags (low weight)
- Lines are aligned across drafts by `align_key = "<section>#<occurrence>/<line index>"`.

## Persistence and explicit analysis

Analysis runs only on request (Tools → Analyze / Compare, or ⌘↵ for the current line).
Profiles are stored per draft, **keyed by line-text hash and analyzer version**:

- moving a line keeps its analysis
- editing a line makes it stale (dashed underline) until it is re-analyzed
- bumping `ANALYZER_VERSION` invalidates old profiles

Compare widens the selection to whole sections on both drafts, so rhyme partners exist.
Comparisons themselves are cheap and recomputed on read from cached profiles.

Autosave writes a revision. Edits within 2 minutes coalesce into the latest revision, and the
bottom slider scrubs and restores them.

## Visual feedback

Each analyzed word gets an inline decoration that includes its trailing space, so the line's
underline is continuous. At rest the underline uses theme-aware contrast (`color-mix` by score:
weaker fits stand out and better fits fade). Hovering anywhere on the line switches every scored segment of that line to green / yellow / red
(bands: ≥ 0.8, ≥ 0.55; mirrored in `config.py` and `frontend/src/lib/format.ts`). Rhyme chips
sit after the line with a negative right margin, so centered text stays centered.
In explicit scaffold mode, lines without a comparison retain rhyme chips but have no fit
underline. Stale lines show a refresh message instead of their old profile and scores.

The line inspector shows only the current lyric's syllables, stress, meter, pronunciation,
word breakdown and editable rhyme group. Its meter details are independent of the underline
display setting. Compare owns scaffold pairing, fit scores, explanations and comparison
actions for a line, section or song. Both tools share cursor tracking, pinning and lyric-line
navigation, but only Compare loads the scaffold text and analysis.

## Evaluation

```
uv run python -m backend.eval.run_eval --verbose
```

Baseline (`rules-0.1.0`, 2026-10-19): 42 words, 27 rhyme pairs, 100% on syllable count, primary
stress and rhyme type.

**Treat this as a harness smoke test, not a benchmark.** The gold items were written alongside
the rule system, and some rhyme labels (e.g. *lake/fate* = slant, *closer/braver* = weak) encode
this project's own taxonomy. A meaningful comparison against an LLM annotator needs a larger
held-out set labeled independently, ideally with real lyric lines and line-level stress
judgements, plus POS agreement.

## ML roadmap (not started)

1. Build an independent gold set (line-level syllable/stress/rhyme labels; disagreements logged).
2. Generate synthetic supervision from CMU + the rule pipeline. Hold out OOV-heavy slices
   (slang, names, contractions, compounds), where rules fall back to heuristics.
3. Fine-tune a small model (e.g. Qwen 0.8B, LoRA/QLoRA) to emit `WordProfile` JSON. Wrap it as
   an `Annotator` in `backend/agents/` and compare it via `run_eval` on identical metrics.
4. 4-bit quantized deployment behind the same interface. Only later: constrained suggestions
   ("words that fit x / x / and rhyme with *street*").
