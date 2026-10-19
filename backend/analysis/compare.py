"""Score how well a candidate line fits a reference (scaffold) line structurally.

Components (weights in ``config.COMPARE_WEIGHTS``):
- syllables: distance between the candidate's and reference's possible syllable counts
- stress: Needleman–Wunsch alignment of metrical weights, per syllable
- rhyme: does the candidate keep the rhyme strength the scaffold line had with its partners
- pos: normalized edit distance between POS sequences
"""

from dataclasses import dataclass

from .config import (
    ALIGN_GAP,
    COMPARE_WEIGHTS,
    FAIR,
    FLEXIBLE_MISMATCH_FACTOR,
    GOOD,
    INSERTED_SYLLABLE_SCORE,
    SYLLABLE_PENALTY,
)
from .models import Explanation, LineComparison, LineProfile, SyllableProfile, WordProfile
from .rhyme import classify

ELIDABLE_SCORE = 0.7


@dataclass
class _Syl:
    syl: SyllableProfile
    word: int
    index: int  # syllable index within word
    elidable: bool


def _flatten(line: LineProfile) -> list[_Syl]:
    out = []
    for wi, w in enumerate(line.words):
        can_elide = bool(w.syllable_counts) and min(w.syllable_counts) < len(w.syllables)
        for si, s in enumerate(w.syllables):
            out.append(_Syl(s, wi, si, can_elide and s.stress == 0))
    return out


def _mismatch(r: SyllableProfile, c: SyllableProfile) -> float:
    diff = abs(r.weight - c.weight)
    if r.flexible or c.flexible:
        diff *= FLEXIBLE_MISMATCH_FACTOR
    return diff


def align(ref: list[_Syl], cand: list[_Syl]) -> list[tuple[int | None, int | None]]:
    """Global alignment of syllables; returns (ref_idx, cand_idx) pairs, None = gap."""
    n, m = len(ref), len(cand)
    score = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        score[i][0] = i * ALIGN_GAP
    for j in range(1, m + 1):
        score[0][j] = j * ALIGN_GAP
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            match = 1 - 2 * _mismatch(ref[i - 1].syl, cand[j - 1].syl)
            score[i][j] = max(
                score[i - 1][j - 1] + match,
                score[i - 1][j] + ALIGN_GAP,
                score[i][j - 1] + ALIGN_GAP,
            )
    pairs: list[tuple[int | None, int | None]] = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0:
            match = 1 - 2 * _mismatch(ref[i - 1].syl, cand[j - 1].syl)
            if abs(score[i][j] - (score[i - 1][j - 1] + match)) < 1e-9:
                pairs.append((i - 1, j - 1))
                i, j = i - 1, j - 1
                continue
        if i > 0 and abs(score[i][j] - (score[i - 1][j] + ALIGN_GAP)) < 1e-9:
            pairs.append((i - 1, None))
            i -= 1
        else:
            pairs.append((None, j - 1))
            j -= 1
    return pairs[::-1]


def _levenshtein(a: list, b: list) -> int:
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def stressed_display(word: WordProfile, syllable: int | None = None) -> str:
    """'be-LIEV-ing' style rendering; uppercases lexically stressed syllables."""
    parts = []
    for i, s in enumerate(word.syllables):
        chunk = word.text[s.start - word.start : s.end - word.start]
        loud = s.stress in (1, 2) if syllable is None else i == syllable
        parts.append(chunk.upper() if loud else chunk.lower())
    return "-".join(parts) if len(parts) > 1 else word.text


def _band(score: float) -> str:
    return "ok" if score >= GOOD else "warn" if score >= FAIR else "bad"


def compare_line(
    ref: LineProfile,
    cand: LineProfile,
    rhyme_target: float | None = None,
    cand_partners: list[WordProfile] | None = None,
    ref_partner_text: str | None = None,
) -> LineComparison:
    """Compare one candidate line to its scaffold line.

    ``rhyme_target`` is the scaffold line's rhyme strength with its group partners;
    ``cand_partners`` are the candidate's end words on the lines aligned to those partners.
    """
    explanations: list[Explanation] = []
    components: dict[str, float] = {}

    # Syllable count, allowing pronunciation variants on either side.
    r_lo, r_hi = ref.syllable_range
    c_lo, c_hi = cand.syllable_range
    distance = max(0, c_lo - r_hi, r_lo - c_hi)
    components["syllables"] = max(0.0, 1 - SYLLABLE_PENALTY * distance)
    diff = cand.syllable_count - ref.syllable_count
    if distance == 0 and diff == 0:
        explanations.append(
            Explanation(
                kind="syllables",
                severity="ok",
                message=f"{cand.syllable_count} syllables, matches the scaffold",
            )
        )
    elif distance == 0:
        flex = [w.text for w in cand.words + ref.words if len(w.syllable_counts) > 1]
        hint = f" (flexible: {', '.join(dict.fromkeys(flex))})" if flex else ""
        explanations.append(
            Explanation(
                kind="syllables",
                severity="ok",
                message=f"Syllables match with an alternate pronunciation{hint}",
            )
        )
    else:
        sign = "+" if diff > 0 else "−"
        explanations.append(
            Explanation(
                kind="syllables",
                severity="bad" if distance >= 2 else "warn",
                message=f"{sign}{abs(diff)} syllable{'s' if abs(diff) != 1 else ''} "
                f"({cand.syllable_count} vs {ref.syllable_count} in the scaffold)",
            )
        )

    # Stress alignment.
    rs, cs = _flatten(ref), _flatten(cand)
    pairs = align(rs, cs)
    syl_scores = [0.0] * len(cs)
    soft_shifts = 0
    missing = 0
    total = 0.0
    for ri, ci in pairs:
        if ri is not None and ci is not None:
            r, c = rs[ri], cs[ci]
            mis = _mismatch(r.syl, c.syl)
            syl_scores[ci] = 1 - mis
            total += 1 - mis
            # A hard clash is strong-vs-weak on syllables whose stress is fixed in the word.
            hard = (
                not (r.syl.flexible or c.syl.flexible) and abs(r.syl.weight - c.syl.weight) >= 0.75
            )
            if hard:
                word = cand.words[c.word]
                chunk = word.text[c.syl.start - word.start : c.syl.end - word.start]
                if c.syl.weight > r.syl.weight:
                    detail = f"stressed '{chunk}' lands where the scaffold has a weak beat"
                else:
                    detail = f"unstressed '{chunk}' lands on one of the scaffold's strong beats"
                explanations.append(
                    Explanation(
                        kind="stress",
                        severity="bad",
                        message=f"Stress clash in '{stressed_display(word)}': {detail}",
                        word_index=c.word,
                    )
                )
            elif mis > 0:
                soft_shifts += 1
        elif ci is not None:
            c = cs[ci]
            syl_scores[ci] = ELIDABLE_SCORE if c.elidable else INSERTED_SYLLABLE_SCORE
            total += syl_scores[ci] if c.elidable else 0
        elif rs[ri].elidable:
            total += ELIDABLE_SCORE  # scaffold word sung with fewer syllables (e.g. "diff'rent")
        else:
            missing += 1
    components["stress"] = total / max(len(rs), len(cs), 1)
    if soft_shifts:
        explanations.append(
            Explanation(
                kind="stress",
                severity="warn",
                message=f"{soft_shifts} soft stress shift{'s' if soft_shifts > 1 else ''} "
                "on flexible words (can usually be sung through)",
            )
        )
    if missing:
        explanations.append(
            Explanation(
                kind="stress",
                severity="warn",
                message=f"{missing} scaffold beat{'s' if missing > 1 else ''} left unfilled",
            )
        )

    # Word scores: mean of syllable scores.
    word_scores = []
    for wi in range(len(cand.words)):
        mine = [syl_scores[k] for k, s in enumerate(cs) if s.word == wi]
        word_scores.append(sum(mine) / len(mine) if mine else 1.0)

    # Rhyme preservation.
    if rhyme_target and cand_partners and cand.end_word is not None:
        end = cand.words[cand.end_word]
        best_kind, best = "none", 0.0
        best_partner = None
        for p in cand_partners:
            kind, score = classify(end, p)
            if score > best:
                best_kind, best, best_partner = kind, score, p
        components["rhyme"] = min(1.0, best / rhyme_target)
        word_scores[cand.end_word] = min(word_scores[cand.end_word], components["rhyme"])
        if best_partner is not None and best > 0:
            explanations.append(
                Explanation(
                    kind="rhyme",
                    severity=_band(components["rhyme"]),
                    message=f"'{end.text}' rhymes with '{best_partner.text}' ({best_kind})",
                    word_index=cand.end_word,
                )
            )
        else:
            partner = f" like '{ref_partner_text}'" if ref_partner_text else ""
            explanations.append(
                Explanation(
                    kind="rhyme",
                    severity="bad",
                    message=f"'{end.text}' breaks the scaffold's rhyme{partner}",
                    word_index=cand.end_word,
                )
            )

    # Grammatical shape.
    rp = [w.pos for w in ref.words]
    cp = [w.pos for w in cand.words]
    components["pos"] = 1 - _levenshtein(rp, cp) / max(len(rp), len(cp), 1)
    if components["pos"] < FAIR:
        explanations.append(
            Explanation(
                kind="pos",
                severity="warn",
                message="Grammatical shape differs from the scaffold "
                f"({' '.join(filter(None, cp))} vs {' '.join(filter(None, rp))})",
            )
        )

    for wi, w in enumerate(cand.words):
        if w.source == "heuristic":
            explanations.append(
                Explanation(
                    kind="confidence",
                    severity="warn",
                    message=f"'{w.text}' isn't in the dictionary; syllables are estimated",
                    word_index=wi,
                )
            )

    weight_sum = sum(COMPARE_WEIGHTS[k] for k in components)
    line_score = sum(COMPARE_WEIGHTS[k] * v for k, v in components.items()) / weight_sum
    return LineComparison(
        reference_text=ref.text,
        line_score=round(line_score, 3),
        components={k: round(v, 3) for k, v in components.items()},
        word_scores=[round(s, 3) for s in word_scores],
        syllable_scores=[round(s, 3) for s in syl_scores],
        explanations=explanations,
    )
