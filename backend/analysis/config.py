"""Tunable constants for the rule-based analyzer.

Bump ``ANALYZER_VERSION`` whenever a change here or in the analysis modules would alter
stored profiles; cached profiles with an older version are recomputed.
"""

ANALYZER_VERSION = "rules-0.1.0"

# Metrical weights assigned to syllables (0 = weak, 1 = strong).
STRONG = 1.0
MEDIUM = 0.5
WEAK = 0.0

# Universal POS tags whose monosyllables are treated as metrically weak.
FUNCTION_POS = frozenset({"DET", "ADP", "PRON", "AUX", "CCONJ", "SCONJ", "PART"})

# Lookup confidence by source.
CONFIDENCE = {"cmudict": 1.0, "derived": 0.7, "heuristic": 0.3}

# Rhyme pair scores by type. Scheme detection groups line ends scoring >= RHYME_THRESHOLD.
RHYME_SCORES = {
    "identical": 0.9,
    "perfect": 1.0,
    "slant": 0.75,
    "assonance": 0.55,
    "consonance": 0.4,
    "weak": 0.35,
    "none": 0.0,
}
RHYME_THRESHOLD = 0.5

# Reference-vs-candidate line comparison.
COMPARE_WEIGHTS = {"syllables": 0.35, "stress": 0.40, "rhyme": 0.15, "pos": 0.10}
SYLLABLE_PENALTY = 0.25  # score lost per syllable of difference
ALIGN_GAP = -2.0  # Needleman–Wunsch gap; costly enough that equal-length lines align 1:1
FLEXIBLE_MISMATCH_FACTOR = 0.5  # monosyllables/unknown stress can be shifted when sung
INSERTED_SYLLABLE_SCORE = 0.2

# Score bands used by explanations (and mirrored by the frontend colors).
GOOD = 0.8
FAIR = 0.55
