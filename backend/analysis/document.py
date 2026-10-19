"""Assemble draft-level analysis from cached line profiles (pure; no storage access)."""

from collections import defaultdict
from dataclasses import dataclass, field

from pydantic import BaseModel

from .compare import compare_line
from .models import LineComparison, LinePosition, LineProfile, RhymeInfo, RhymeType
from .profile import section_rhymes
from .rhyme import classify
from .tokenize import line_hash, lyric_lines

Overrides = dict[str, tuple[str | None, RhymeType | None]]  # align_key -> (group, type)


class AnalyzedLine(BaseModel):
    position: LinePosition
    text: str
    profile: LineProfile | None = None
    rhyme: RhymeInfo | None = None
    comparison: LineComparison | None = None


class SectionSummary(BaseModel):
    label: str
    section_index: int
    scheme: str  # e.g. "ABAB", "-" for lines not analyzed yet


class DraftAnalysis(BaseModel):
    lines: list[AnalyzedLine]
    sections: list[SectionSummary]
    is_scaffold: bool
    has_scaffold: bool


@dataclass
class DraftInput:
    content: str
    profiles: dict[str, LineProfile]  # text_hash -> profile
    overrides: Overrides = field(default_factory=dict)


def _lines(draft: DraftInput) -> list[AnalyzedLine]:
    out = []
    for pos, text in lyric_lines(draft.content):
        out.append(
            AnalyzedLine(position=pos, text=text, profile=draft.profiles.get(line_hash(text)))
        )
    by_section: dict[int, list[AnalyzedLine]] = defaultdict(list)
    for line in out:
        by_section[line.position.section_index].append(line)
    for lines in by_section.values():
        overrides = {
            i: draft.overrides[ln.position.align_key]
            for i, ln in enumerate(lines)
            if ln.position.align_key in draft.overrides
        }
        for ln, info in zip(lines, section_rhymes([ln.profile for ln in lines], overrides)):
            ln.rhyme = info if ln.profile else None
    return out


def _sections(lines: list[AnalyzedLine]) -> list[SectionSummary]:
    out: dict[int, SectionSummary] = {}
    for ln in lines:
        p = ln.position
        summary = out.setdefault(
            p.section_index,
            SectionSummary(label=p.section, section_index=p.section_index, scheme=""),
        )
        summary.scheme += ln.rhyme.group if ln.rhyme and ln.rhyme.group else "-"
    return list(out.values())


def _end(profile: LineProfile | None):
    return profile.words[profile.end_word] if profile and profile.end_word is not None else None


def build(draft: DraftInput, scaffold: DraftInput | None, is_scaffold: bool) -> DraftAnalysis:
    lines = _lines(draft)
    if scaffold is not None and not is_scaffold:
        ref_lines = _lines(scaffold)
        ref_by_key = {ln.position.align_key: ln for ln in ref_lines}
        cand_by_key = {ln.position.align_key: ln for ln in lines}
        for ln in lines:
            ref = ref_by_key.get(ln.position.align_key)
            if not ln.profile or not ref or not ref.profile:
                continue
            partners = [
                other
                for other in ref_lines
                if other is not ref
                and other.profile
                and other.position.section_index == ref.position.section_index
                and ref.rhyme
                and other.rhyme
                and ref.rhyme.group
                and other.rhyme.group == ref.rhyme.group
            ]
            ref_end = _end(ref.profile)
            target = max((classify(ref_end, _end(p.profile))[1] for p in partners), default=0.0)
            cand_partners = [
                _end(cand_by_key[p.position.align_key].profile)
                for p in partners
                if p.position.align_key in cand_by_key and cand_by_key[p.position.align_key].profile
            ]
            ln.comparison = compare_line(
                ref.profile,
                ln.profile,
                rhyme_target=target or None,
                cand_partners=[w for w in cand_partners if w is not None],
                ref_partner_text=_end(partners[0].profile).text if partners else None,
            )
    return DraftAnalysis(
        lines=lines,
        sections=_sections(lines),
        is_scaffold=is_scaffold,
        has_scaffold=scaffold is not None,
    )
