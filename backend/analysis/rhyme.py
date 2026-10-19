"""Phonetic rhyme classification and rhyme-scheme detection."""

import re
from itertools import product
from string import ascii_uppercase

from .config import RHYME_SCORES, RHYME_THRESHOLD
from .models import RhymeInfo, RhymeType, WordProfile

MANNER = {
    **dict.fromkeys(["P", "B", "T", "D", "K", "G"], "stop"),
    **dict.fromkeys(["F", "V", "TH", "DH", "S", "Z", "SH", "ZH", "HH"], "fricative"),
    **dict.fromkeys(["CH", "JH"], "affricate"),
    **dict.fromkeys(["M", "N", "NG"], "nasal"),
    **dict.fromkeys(["L", "R"], "liquid"),
    **dict.fromkeys(["W", "Y"], "glide"),
}
NEAR_VOWELS = [
    {"IH", "IY"},
    {"EH", "AE"},
    {"AH", "ER"},
    {"AA", "AO"},
    {"UH", "UW"},
    {"AH", "UH"},
    {"EH", "EY"},
    {"OW", "AO"},
]
INFLECTIONS = {"S", "Z", "T", "D"}


def _bare(p: str) -> str:
    return re.sub(r"\d", "", p)


def _is_vowel(p: str) -> bool:
    return p[-1].isdigit()


def tail(phonemes: list[str]) -> list[str]:
    """Phonemes from the last primary-stressed vowel (else last stressed, else last vowel)."""
    vowels = [i for i, p in enumerate(phonemes) if _is_vowel(p)]
    if not vowels:
        return []
    for wanted in ("1", "2"):
        stressed = [i for i in vowels if phonemes[i].endswith(wanted)]
        if stressed:
            return phonemes[stressed[-1] :]
    return phonemes[vowels[-1] :]


def _final_rime(phonemes: list[str]) -> list[str]:
    vowels = [i for i, p in enumerate(phonemes) if _is_vowel(p)]
    return phonemes[vowels[-1] :] if vowels else []


def _near(a: str, b: str) -> bool:
    return a == b or {a, b} in NEAR_VOWELS


def _similar_rest(a: list[str], b: list[str]) -> bool:
    """Same shape after the stressed vowel: near vowels, same-manner consonants."""
    if len(a) != len(b):
        longer, shorter = (a, b) if len(a) > len(b) else (b, a)
        if len(longer) - len(shorter) == 1 and longer[-1] in INFLECTIONS:
            return _similar_rest(longer[:-1], shorter)
        return False
    for x, y in zip(a, b):
        if _is_vowel(x) != _is_vowel(y):
            return False
        if _is_vowel(x):
            if not _near(_bare(x), _bare(y)):
                return False
        elif MANNER.get(x) != MANNER.get(y):
            return False
    return True


def _coda(phonemes: list[str]) -> list[str]:
    out = []
    for p in reversed(phonemes):
        if _is_vowel(p):
            break
        out.append(p)
    return out[::-1]


def classify_phonemes(a: list[str], b: list[str]) -> RhymeType:
    if not a or not b:
        return "none"
    if [_bare(p) for p in a] == [_bare(p) for p in b]:
        return "identical"
    ta, tb = (
        [_bare(p) if _is_vowel(p) else p for p in tail(a)],
        [_bare(p) if _is_vowel(p) else p for p in tail(b)],
    )
    if not ta or not tb:
        return "none"
    if ta == tb:
        return "perfect"
    va, vb, ra, rb = ta[0], tb[0], tail(a)[1:], tail(b)[1:]
    if va == vb:
        return "slant" if _similar_rest(ra, rb) else "assonance"
    if _near(va, vb) and [_bare(p) for p in ra] == [_bare(p) for p in rb]:
        return "slant"
    ca, cb = _coda(a), _coda(b)
    if ca and ca == cb and len(tail(a)) > 1:
        return "consonance"
    fa, fb = _final_rime(a), _final_rime(b)
    if (
        fa
        and fa[0].endswith("0")
        and fb[0].endswith("0")
        and [_bare(p) for p in fa] == [_bare(p) for p in fb]
    ):
        return "weak"
    return "none"


def _ortho_tail(word: str) -> str:
    m = re.search(r"[aeiouy]+[^aeiouy]*$", word)
    return m.group() if m else word


def classify(a: WordProfile, b: WordProfile) -> tuple[RhymeType, float]:
    """Best rhyme relation between two words over all pronunciation variants."""
    if a.norm == b.norm:
        return "identical", RHYME_SCORES["identical"]
    if not a.variants or not b.variants:
        # Orthographic fallback for unknown words, capped below a phonetic perfect rhyme.
        if _ortho_tail(a.norm) == _ortho_tail(b.norm):
            return "slant", RHYME_SCORES["slant"]
        return "none", 0.0
    best: tuple[RhymeType, float] = ("none", 0.0)
    for va, vb in product(a.variants, b.variants):
        kind = classify_phonemes(va, vb)
        if RHYME_SCORES[kind] > best[1]:
            best = (kind, RHYME_SCORES[kind])
    return best


def _labels():
    for letter in ascii_uppercase:
        yield letter
    n = 2
    while True:
        for letter in ascii_uppercase:
            yield letter * n
        n += 1


def detect_scheme(
    ends: list[WordProfile | None],
    overrides: dict[int, tuple[str | None, RhymeType | None]] | None = None,
) -> list[RhymeInfo]:
    """Greedy grouping of line-end words into rhyme groups (A, B, C...).

    ``overrides`` maps line index -> (group label, rhyme type); either may be None to
    keep the detected value.
    """
    overrides = overrides or {}
    labels = _labels()
    members: dict[str, list[int]] = {}
    infos: list[RhymeInfo] = []

    def fresh_label() -> str:
        # A forced label joins the group currently shown with that letter; new groups
        # skip letters already taken by earlier (possibly forced) groups.
        return next(lab for lab in labels if lab not in members)

    for i, end in enumerate(ends):
        if end is None:
            infos.append(RhymeInfo())
            continue
        rhyme_tail = tail(end.phonemes) if end.phonemes else []
        scored: dict[str, tuple[RhymeType, float]] = {}
        for label, idxs in members.items():
            for j in idxs:
                other = ends[j]
                if other is None:
                    continue
                kind, score = classify(end, other)
                if score > scored.get(label, ("none", -1.0))[1]:
                    scored[label] = (kind, score)

        forced_group, forced_type = overrides.get(i, (None, None))
        if forced_group:
            group = forced_group
            kind, score = scored.get(group, ("none", 0.0))
        else:
            best = max(scored.items(), key=lambda kv: kv[1][1], default=None)
            if best and best[1][1] >= RHYME_THRESHOLD:
                group, (kind, score) = best[0], best[1]
            else:
                group, kind, score = fresh_label(), None, 0.0
        if group not in members:
            members[group] = []
            if not forced_group:
                kind = None  # first member of a group anchors it
        members[group].append(i)
        if forced_type:
            kind, score = forced_type, RHYME_SCORES[forced_type]
        infos.append(
            RhymeInfo(
                group=group,
                type=kind,
                score=score,
                tail=rhyme_tail,
                overridden=i in overrides,
            )
        )
    return infos
