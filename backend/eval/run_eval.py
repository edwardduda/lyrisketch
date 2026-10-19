"""Score an annotator against the hand-checked gold sets.

    uv run python -m backend.eval.run_eval            # rule-based baseline
    uv run python -m backend.eval.run_eval --verbose  # list every miss

Any ``Annotator`` can be evaluated, so a model-backed annotator is measured on exactly
the same data and metrics as the baseline.
"""

import argparse
import json
from collections import Counter
from pathlib import Path

from backend.analysis import Annotator, default_annotator
from backend.analysis.config import RHYME_THRESHOLD
from backend.analysis.models import WordProfile
from backend.analysis.rhyme import classify

GOLD = Path(__file__).parent / "gold"


def _load(name: str) -> list[dict]:
    return [json.loads(line) for line in (GOLD / name).read_text().splitlines() if line.strip()]


def _word(annotator: Annotator, text: str) -> WordProfile:
    words = annotator.annotate(text)
    if len(words) != 1:
        raise ValueError(f"expected one token for {text!r}, got {len(words)}")
    return words[0]


def _primary(word: WordProfile) -> int | None:
    return next((i for i, s in enumerate(word.syllables) if s.stress == 1), None)


def eval_syllables(annotator: Annotator, verbose: bool) -> dict:
    rows = _load("syllables.jsonl")
    count_ok = range_ok = stress_ok = stress_n = 0
    sources: Counter[str] = Counter()
    for row in rows:
        w = _word(annotator, row["word"])
        sources[w.source] += 1
        gold = set(row["counts"])
        primary_ok = len(w.syllables) in gold
        any_ok = bool(gold & set(w.syllable_counts))
        count_ok += primary_ok
        range_ok += any_ok
        if row["primary"] is not None:
            stress_n += 1
            stress_ok += _primary(w) == row["primary"]
        if verbose and (
            not any_ok or (row["primary"] is not None and _primary(w) != row["primary"])
        ):
            print(
                f"  miss {row['word']!r}: counts {w.syllable_counts} (gold {sorted(gold)}), "
                f"primary {_primary(w)} (gold {row['primary']}) [{w.source}]"
            )
    n = len(rows)
    return {
        "words": n,
        "syllable_count_acc": count_ok / n,
        "syllable_count_any_variant_acc": range_ok / n,
        "primary_stress_acc": stress_ok / stress_n if stress_n else None,
        "sources": dict(sources),
    }


def eval_rhymes(annotator: Annotator, verbose: bool) -> dict:
    rows = _load("rhymes.jsonl")
    type_ok = binary_ok = 0
    confusion: Counter[tuple[str, str]] = Counter()
    for row in rows:
        kind, score = classify(_word(annotator, row["a"]), _word(annotator, row["b"]))
        gold_rhymes = row["type"] in {"perfect", "slant", "assonance", "identical"}
        type_ok += kind == row["type"]
        binary_ok += (score >= RHYME_THRESHOLD) == gold_rhymes
        confusion[(row["type"], kind)] += 1
        if verbose and kind != row["type"]:
            print(f"  miss {row['a']}/{row['b']}: {kind} (gold {row['type']})")
    n = len(rows)
    return {
        "pairs": n,
        "rhyme_type_acc": type_ok / n,
        "rhyme_binary_acc": binary_ok / n,
        "confusion": {f"{g}->{p}": c for (g, p), c in sorted(confusion.items()) if g != p},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()
    annotator = default_annotator
    print(f"annotator: {annotator.name} ({annotator.version})")
    for name, fn in (("syllables", eval_syllables), ("rhymes", eval_rhymes)):
        print(f"\n[{name}]")
        result = fn(annotator, args.verbose)
        for key, value in result.items():
            shown = f"{value:.3f}" if isinstance(value, float) else value
            print(f"  {key}: {shown}")


if __name__ == "__main__":
    main()
