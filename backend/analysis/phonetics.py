"""Pronunciation lookup and syllabification built on the ``syllabify`` library.

Lookup chain for a normalized word:
1. CMU dictionary (all pronunciation variants, via ``syllabify.cmu_parser``)
2. Possessives (``syllabify.core.handle_possessive``)
3. Derived forms: known stem + regular suffix, or two-part compounds
4. Orthographic vowel-group heuristic (no phonemes, unknown stress, low confidence)
"""

import itertools
import re
from dataclasses import dataclass
from functools import lru_cache

from .config import CONFIDENCE
from .models import Source, SyllableProfile, WordProfile

VOWEL_GROUP_RE = re.compile(r"[aeiouy]+")
SIBILANTS = {"S", "Z", "SH", "ZH", "CH", "JH"}
VOICELESS = {"P", "T", "K", "F", "TH", "S", "SH", "CH", "HH"}


@dataclass(frozen=True)
class Entry:
    source: Source
    variants: tuple[str, ...]  # ARPAbet strings; empty for heuristic entries
    heuristic_syllables: int = 0


def normalize(text: str) -> str:
    w = text.lower().replace("’", "'")
    if w.endswith("in'"):
        w = w[:-1] + "g"  # runnin' -> running
    return w.strip("'")


def _phones(word: str) -> list[str] | None:
    from syllabify.cmu_parser import cmu_transcribe

    return cmu_transcribe(word) or None


def _last_phone(arpabet: str) -> str:
    return re.sub(r"\d", "", arpabet.split()[-1])


def _plural_or_past(base: str, suffix: str) -> str:
    last = _last_phone(base)
    if suffix == "ed":
        if last in {"T", "D"}:
            return base + " IH0 D"
        return base + (" T" if last in VOICELESS else " D")
    if last in SIBILANTS:
        return base + " IH0 Z"
    return base + (" S" if last in VOICELESS else " Z")


SUFFIXES: list[tuple[str, str | None]] = [
    ("ing", "IH0 NG"),
    ("ness", "N AH0 S"),
    ("less", "L AH0 S"),
    ("ful", "F AH0 L"),
    ("est", "AH0 S T"),
    ("ly", "L IY0"),
    ("er", "ER0"),
    ("ed", None),
    ("es", None),
    ("s", None),
    ("y", "IY0"),
]


def _stem_candidates(stem: str) -> list[str]:
    cands = [stem, stem + "e"]
    if len(stem) > 2 and stem[-1] == stem[-2]:
        cands.append(stem[:-1])  # running -> run
    if stem.endswith("i"):
        cands.append(stem[:-1] + "y")  # cried -> cry
    return cands


def _derive(word: str) -> tuple[str, ...] | None:
    for suffix, phones in SUFFIXES:
        if not word.endswith(suffix) or len(word) - len(suffix) < 2:
            continue
        stem = word[: -len(suffix)]
        for cand in _stem_candidates(stem):
            base = _phones(cand)
            if not base:
                continue
            if phones is None:
                return tuple(_plural_or_past(b, suffix) for b in base)
            return tuple(f"{b} {phones}" for b in base)
    for i in range(3, len(word) - 2):
        left, right = _phones(word[:i]), _phones(word[i:])
        if left and right:
            return (f"{left[0]} {right[0]}",)
    return None


def _orthographic_groups(word: str) -> list[tuple[int, int]]:
    lower = word.lower()
    groups = [(m.start(), m.end()) for m in VOWEL_GROUP_RE.finditer(lower)]
    # Drop a silent final "e" (love, home) but keep "-le" (little) and lone vowels.
    if (
        len(groups) > 1
        and lower.endswith("e")
        and groups[-1] == (len(lower) - 1, len(lower))
        and not (lower.endswith("le") and len(lower) > 2 and lower[-3] not in "aeiouy")
    ):
        groups.pop()
    return groups


@lru_cache(maxsize=50_000)
def lookup(word: str) -> Entry:
    from syllabify.core import handle_possessive

    phones = _phones(word)
    if phones:
        return Entry("cmudict", tuple(phones))
    possessive = handle_possessive(word)
    if possessive:
        return Entry("cmudict", (possessive,))
    derived = _derive(word)
    if derived:
        return Entry("derived", derived)
    return Entry("heuristic", (), max(1, len(_orthographic_groups(word))))


def _cluster(c) -> list[str]:
    return [str(p) for p in getattr(c, "phonemes", None) or []]


def syllabify_phonemes(arpabet: str) -> list[SyllableProfile]:
    from syllabify.core import factory

    out = []
    for syl in factory(arpabet):
        nucleus = _cluster(syl.nucleus)
        stress = None
        if nucleus and nucleus[0][-1].isdigit():
            stress = int(nucleus[0][-1])
        out.append(
            SyllableProfile(
                onset=_cluster(syl.onset), nucleus=nucleus, coda=_cluster(syl.coda), stress=stress
            )
        )
    return out


def orthographic_spans(text: str, n: int) -> list[tuple[int, int]]:
    """Approximate per-syllable character spans within a word (relative offsets)."""
    length = len(text)
    if n <= 1 or length == 0:
        return [(0, length)] * max(n, 1)
    groups = _orthographic_groups(text)
    if len(groups) == n:
        bounds = [0]
        for (_, a_end), (b_start, _) in itertools.pairwise(groups):
            bounds.append(a_end + (b_start - a_end) // 2)
        bounds.append(length)
    else:
        bounds = [round(length * k / n) for k in range(n + 1)]
    spans = []
    for a, b in itertools.pairwise(bounds):
        b = max(b, min(a + 1, length))
        spans.append((min(a, length), b))
    return spans


def word_profile(text: str, start: int, end: int) -> WordProfile:
    norm = normalize(text)
    entry = lookup(norm)
    if entry.variants:
        variant_syllables = [syllabify_phonemes(v) for v in entry.variants]
        syllables = variant_syllables[0]
        phonemes = entry.variants[0].split()
        variants = [v.split() for v in entry.variants]
        counts = sorted({len(s) for s in variant_syllables})
    else:
        syllables = [SyllableProfile() for _ in range(entry.heuristic_syllables)]
        phonemes, variants = [], []
        counts = [entry.heuristic_syllables]
    for syl, (a, b) in zip(syllables, orthographic_spans(text, len(syllables))):
        syl.start, syl.end = start + a, start + b
    return WordProfile(
        text=text,
        norm=norm,
        start=start,
        end=end,
        source=entry.source,
        confidence=CONFIDENCE[entry.source],
        phonemes=phonemes,
        variants=variants,
        syllables=syllables,
        syllable_counts=counts,
    )
