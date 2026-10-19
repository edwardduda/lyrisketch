"""Split lyric documents into sections, lines and word tokens with character offsets."""

import hashlib
import re
from dataclasses import dataclass

from .models import LinePosition

SECTION_RE = re.compile(r"^\s*\[(?P<label>[^\]]+)\]\s*$")
# Words with optional leading/trailing apostrophes ('cause, runnin') and inner ones (don't).
# Hyphenated compounds are split into separate tokens.
WORD_RE = re.compile(r"['’]?[A-Za-z0-9]+(?:['’][A-Za-z]+)*['’]?")
DEFAULT_SECTION = "Untitled"


@dataclass(frozen=True)
class Token:
    text: str
    start: int
    end: int


def tokenize_line(line: str) -> list[Token]:
    return [Token(m.group(), m.start(), m.end()) for m in WORD_RE.finditer(line)]


def line_hash(text: str) -> str:
    return hashlib.sha1(text.strip().encode("utf-8")).hexdigest()[:16]


def section_label(line: str) -> str | None:
    m = SECTION_RE.match(line)
    return m.group("label").strip() if m else None


def lyric_lines(content: str) -> list[tuple[LinePosition, str]]:
    """Return every lyric line (non-blank, non-header) with its structural position."""
    out: list[tuple[LinePosition, str]] = []
    section = DEFAULT_SECTION
    section_index = 0
    line_index = 0
    occurrences: dict[str, int] = {}
    seen_header = False

    def key_for(label: str) -> str:
        return f"{label.lower()}#{occurrences.get(label.lower(), 1)}"

    for number, raw in enumerate(content.split("\n")):
        label = section_label(raw)
        if label is not None:
            if seen_header or out:
                section_index += 1
            seen_header = True
            section = label
            occurrences[label.lower()] = occurrences.get(label.lower(), 0) + 1
            line_index = 0
            continue
        if not raw.strip() or not tokenize_line(raw):
            continue
        out.append(
            (
                LinePosition(
                    line_number=number,
                    section=section,
                    section_index=section_index,
                    line_index=line_index,
                    align_key=f"{key_for(section)}/{line_index}",
                ),
                raw,
            )
        )
        line_index += 1
    return out
