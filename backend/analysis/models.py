"""Structured analysis profiles shared by the engine, storage and API."""

from typing import Literal

from pydantic import BaseModel, Field

Source = Literal["cmudict", "derived", "heuristic"]
RhymeType = Literal["identical", "perfect", "slant", "assonance", "consonance", "weak", "none"]


class SyllableProfile(BaseModel):
    onset: list[str] = Field(default_factory=list)
    nucleus: list[str] = Field(default_factory=list)
    coda: list[str] = Field(default_factory=list)
    stress: int | None = None  # lexical stress: 1 primary, 2 secondary, 0 none, None unknown
    weight: float = 0.5  # metrical weight in context: 1 strong, 0.5 medium/ambiguous, 0 weak
    flexible: bool = False  # can be shifted when sung (monosyllable or unknown stress)
    start: int = 0  # approximate char span within the line
    end: int = 0


class WordProfile(BaseModel):
    text: str
    norm: str
    start: int
    end: int
    pos: str | None = None
    source: Source
    confidence: float
    phonemes: list[str] = Field(default_factory=list)  # primary pronunciation, ARPAbet
    variants: list[list[str]] = Field(default_factory=list)  # all known pronunciations
    syllables: list[SyllableProfile] = Field(default_factory=list)
    syllable_counts: list[int] = Field(default_factory=list)  # distinct counts across variants

    @property
    def stress_digits(self) -> str:
        return "".join("?" if s.stress is None else str(s.stress) for s in self.syllables)


class MeterFit(BaseModel):
    name: Literal["iambic", "trochaic", "anapestic", "dactylic", "free"]
    feet: int
    fit: float


class RhymeInfo(BaseModel):
    group: str | None = None  # "A", "B", ...
    type: RhymeType | None = None  # relation to the closest earlier group member
    score: float = 0.0
    tail: list[str] = Field(default_factory=list)
    overridden: bool = False


class LineProfile(BaseModel):
    text: str
    text_hash: str
    analyzer_version: str
    words: list[WordProfile]
    syllable_count: int
    syllable_range: tuple[int, int]
    pattern: str  # e.g. "x / x / x /"
    meter: MeterFit
    meter_scores: list[float]  # per syllable fit against the detected meter
    end_word: int | None = None  # index into words


class LinePosition(BaseModel):
    line_number: int  # 0-based index into the draft's lines
    section: str
    section_index: int
    line_index: int  # index among lyric lines in the section
    align_key: str  # section label + occurrence + line index, used to align drafts


class Explanation(BaseModel):
    kind: Literal["syllables", "stress", "rhyme", "pos", "confidence"]
    severity: Literal["ok", "warn", "bad"]
    message: str
    word_index: int | None = None


class LineComparison(BaseModel):
    reference_text: str
    line_score: float
    components: dict[str, float]
    word_scores: list[float]
    syllable_scores: list[float]
    explanations: list[Explanation]
