"""Rule-based structural lyric analysis (syllables, stress, meter, POS, rhyme, comparison)."""

from .annotator import Annotator, RuleBasedAnnotator, default_annotator
from .compare import compare_line
from .config import ANALYZER_VERSION
from .document import DraftAnalysis, DraftInput, build
from .profile import analyze_line, section_rhymes

__all__ = [
    "ANALYZER_VERSION",
    "Annotator",
    "DraftAnalysis",
    "DraftInput",
    "RuleBasedAnnotator",
    "analyze_line",
    "build",
    "compare_line",
    "default_annotator",
    "section_rhymes",
]
