"""Contextual (metrical) stress and scansion estimation."""

import math

from .config import FUNCTION_POS, MEDIUM, STRONG, WEAK
from .models import MeterFit, WordProfile

FEET: dict[str, list[float]] = {
    "iambic": [WEAK, STRONG],
    "trochaic": [STRONG, WEAK],
    "anapestic": [WEAK, WEAK, STRONG],
    "dactylic": [STRONG, WEAK, WEAK],
}
FREE_THRESHOLD = 0.6


def assign_weights(words: list[WordProfile]) -> None:
    """Set each syllable's metrical weight in place.

    Polysyllables keep lexical stress; monosyllables are weak when they are function
    words and strong otherwise, and are marked flexible since singers can shift them.
    A line-final monosyllable is at least medium: line ends tend to land on a beat.
    """
    for i, w in enumerate(words):
        if len(w.syllables) == 1:
            syl = w.syllables[0]
            syl.flexible = True
            syl.weight = WEAK if w.pos in FUNCTION_POS else STRONG
            if i == len(words) - 1:
                syl.weight = max(syl.weight, MEDIUM)
            continue
        for syl in w.syllables:
            if syl.stress is None:
                syl.weight, syl.flexible = MEDIUM, True
            else:
                syl.weight = {1: STRONG, 2: MEDIUM}.get(syl.stress, WEAK)


def weights(words: list[WordProfile]) -> list[float]:
    return [s.weight for w in words for s in w.syllables]


def pattern(ws: list[float]) -> str:
    return " ".join("/" if w >= 0.75 else "\\" if w >= 0.5 else "x" for w in ws)


def template(name: str, n: int) -> list[float]:
    foot = FEET[name]
    return [foot[i % len(foot)] for i in range(n)]


def fit_meter(ws: list[float]) -> tuple[MeterFit, list[float]]:
    """Best-fitting classical meter and the per-syllable fit against it."""
    n = len(ws)
    if n == 0:
        return MeterFit(name="free", feet=0, fit=0.0), []
    best_name, best_fit, best_scores = "free", -1.0, [0.0] * n
    for name in FEET:
        expected = template(name, n)
        scores = [1.0 - abs(e - a) for e, a in zip(expected, ws)]
        fit = sum(scores) / n
        if fit > best_fit:
            best_name, best_fit, best_scores = name, fit, scores
    feet = math.ceil(n / len(FEET[best_name]))
    name = best_name if best_fit >= FREE_THRESHOLD else "free"
    return MeterFit(name=name, feet=feet, fit=round(best_fit, 3)), best_scores
