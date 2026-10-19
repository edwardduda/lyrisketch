"""Word-level annotators.

An annotator turns a raw lyric line into ``WordProfile``s (syllables, lexical stress,
phonemes, POS). Everything downstream (metrical weights, meter, rhyme, comparison)
consumes only those profiles, so a model-backed annotator can replace the rule-based
one without touching scoring.
"""

from typing import Protocol

from . import pos
from .config import ANALYZER_VERSION
from .models import WordProfile
from .phonetics import word_profile
from .tokenize import tokenize_line


class Annotator(Protocol):
    name: str
    version: str

    def annotate(self, line: str) -> list[WordProfile]: ...


class RuleBasedAnnotator:
    """CMU dictionary (via syllabify) + spaCy POS + orthographic fallbacks."""

    name = "rules"
    version = ANALYZER_VERSION

    def annotate(self, line: str) -> list[WordProfile]:
        tokens = tokenize_line(line)
        tags = pos.tag(line, tokens)
        words = [word_profile(t.text, t.start, t.end) for t in tokens]
        for word, tag in zip(words, tags):
            word.pos = tag
        return words


default_annotator = RuleBasedAnnotator()
