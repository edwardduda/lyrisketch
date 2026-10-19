"""Build line profiles and section rhyme schemes from annotator output."""

from .annotator import Annotator, default_annotator
from .models import LineProfile, RhymeInfo, RhymeType
from .rhyme import detect_scheme
from .stress import assign_weights, fit_meter, pattern, weights
from .tokenize import line_hash


def analyze_line(text: str, annotator: Annotator = default_annotator) -> LineProfile:
    words = annotator.annotate(text)
    assign_weights(words)
    ws = weights(words)
    meter, meter_scores = fit_meter(ws)
    lo = sum(min(w.syllable_counts or [len(w.syllables)]) for w in words)
    hi = sum(max(w.syllable_counts or [len(w.syllables)]) for w in words)
    return LineProfile(
        text=text,
        text_hash=line_hash(text),
        analyzer_version=annotator.version,
        words=words,
        syllable_count=len(ws),
        syllable_range=(lo, hi),
        pattern=pattern(ws),
        meter=meter,
        meter_scores=[round(s, 3) for s in meter_scores],
        end_word=len(words) - 1 if words else None,
    )


def section_rhymes(
    lines: list[LineProfile | None],
    overrides: dict[int, tuple[str | None, RhymeType | None]] | None = None,
) -> list[RhymeInfo]:
    """Rhyme groups for one section's lines (None = not analyzed yet)."""
    ends = [
        line.words[line.end_word] if line and line.end_word is not None else None for line in lines
    ]
    return detect_scheme(ends, overrides)
