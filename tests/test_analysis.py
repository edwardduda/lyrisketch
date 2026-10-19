from backend.analysis import DraftInput, analyze_line, build, compare_line
from backend.analysis.compare import _flatten, align
from backend.analysis.phonetics import normalize, orthographic_spans, word_profile
from backend.analysis.rhyme import classify, detect_scheme, tail
from backend.analysis.stress import fit_meter
from backend.analysis.tokenize import line_hash, lyric_lines, tokenize_line


def wp(word: str):
    return word_profile(word, 0, len(word))


# --- tokenize ---------------------------------------------------------------


def test_tokenize_offsets_and_apostrophes():
    line = "Don't stop runnin' 'cause it's half-way"
    tokens = tokenize_line(line)
    assert [t.text for t in tokens] == ["Don't", "stop", "runnin'", "'cause", "it's", "half", "way"]
    for t in tokens:
        assert line[t.start : t.end] == t.text


def test_lyric_lines_sections_and_align_keys(scaffold_text):
    lines = lyric_lines(scaffold_text + "\n[Chorus]\nAnother tomorrow\n")
    positions = [p for p, _ in lines]
    assert positions[0].section == "Verse 1" and positions[0].line_index == 0
    assert positions[4].section == "Chorus" and positions[4].section_index == 1
    assert positions[4].align_key == "chorus#1/0"
    assert positions[-1].align_key == "chorus#2/0"
    assert positions[0].line_number == 1  # header occupies line 0


# --- phonetics --------------------------------------------------------------


def test_cmudict_syllables_and_stress():
    p = wp("tomorrow")
    assert p.source == "cmudict"
    assert len(p.syllables) == 3
    assert [s.stress for s in p.syllables] == [0, 1, 2]


def test_variants_give_flexible_counts():
    assert wp("fire").syllable_counts == [1, 2]
    assert wp("every").syllable_counts == [2, 3]


def test_normalization():
    assert normalize("Runnin'") == "running"
    assert normalize("’cause") == "cause"


def test_derived_and_heuristic_fallbacks():
    derived = wp("glimmered")
    assert derived.source == "derived" and len(derived.syllables) == 2
    unknown = wp("zorbleflax")
    assert unknown.source == "heuristic"
    assert unknown.confidence < 0.5
    assert all(s.stress is None for s in unknown.syllables)
    assert len(unknown.syllables) == 3


def test_orthographic_spans_cover_word():
    spans = orthographic_spans("believing", 3)
    assert spans[0][0] == 0 and spans[-1][1] == len("believing")
    assert all(a < b for a, b in spans)


# --- stress / meter ---------------------------------------------------------


def test_function_words_demoted():
    line = analyze_line("I keep the light on in my head")
    by_word = {w.text: w.syllables[0].weight for w in line.words}
    assert by_word["the"] == 0.0 and by_word["my"] == 0.0
    assert by_word["light"] == 1.0 and by_word["keep"] == 1.0


def test_meter_fit():
    meter, scores = fit_meter([0, 1, 0, 1, 0, 1, 0, 1])
    assert meter.name == "iambic" and meter.feet == 4 and meter.fit == 1.0
    assert scores == [1.0] * 8
    assert fit_meter([1, 0, 0, 1, 0, 0])[0].name == "dactylic"


# --- rhyme ------------------------------------------------------------------


def test_rhyme_tail():
    assert tail(["T", "AH0", "M", "AA1", "R", "OW2"]) == ["AA1", "R", "OW2"]


def test_rhyme_types():
    assert classify(wp("night"), wp("fight"))[0] == "perfect"
    assert classify(wp("street"), wp("incomplete"))[0] == "perfect"
    assert classify(wp("time"), wp("line"))[0] == "slant"
    assert classify(wp("tomorrow"), wp("tomorrow"))[0] == "identical"
    assert classify(wp("home"), wp("hope"))[0] in {"slant", "assonance"}
    assert classify(wp("closer"), wp("braver"))[0] == "weak"
    assert classify(wp("cat"), wp("moon"))[0] == "none"


def test_scheme_detection_and_overrides():
    ends = [wp(w) for w in ["sky", "goodbye", "street", "incomplete"]]
    assert [i.group for i in detect_scheme(ends)] == ["A", "A", "B", "B"]
    forced = detect_scheme(ends, {2: ("A", "slant")})
    assert [i.group for i in forced] == ["A", "A", "A", "A"]  # incomplete follows street
    assert forced[2].type == "slant" and forced[2].overridden
    early = detect_scheme(ends, {0: ("C", None)})
    assert [i.group for i in early] == ["C", "C", "A", "A"]


# --- comparison -------------------------------------------------------------


def test_identical_line_scores_perfectly():
    ref = analyze_line("Still believing in a better me")
    cmp = compare_line(ref, analyze_line("Still believing in a better me"))
    assert cmp.line_score == 1.0
    assert all(s == 1.0 for s in cmp.word_scores)


def test_extra_syllables_penalized_and_explained():
    ref = analyze_line("Still believing in a better me")
    cmp = compare_line(ref, analyze_line("Forever believing in a wonderful dream"))
    assert cmp.components["syllables"] <= 0.5
    assert any(e.kind == "syllables" and e.severity == "bad" for e in cmp.explanations)
    assert cmp.line_score < 0.7


def test_hard_stress_clash_detected():
    ref = analyze_line("Another tomorrow")
    cmp = compare_line(ref, analyze_line("Remember tomorrow"))
    assert cmp.line_score > 0.9
    clash = compare_line(ref, analyze_line("Purposes tomorrow"))
    assert any(e.kind == "stress" and e.severity == "bad" for e in clash.explanations)


def test_alignment_inserts_gap_for_extra_syllable():
    ref = analyze_line("a little bit closer")
    cand = analyze_line("a little tiny bit closer")
    pairs = align(_flatten(ref), _flatten(cand))
    assert sum(1 for r, c in pairs if r is None) == 2


def test_variant_pronunciation_counts_as_match():
    ref = analyze_line("Burning in the night")
    cmp = compare_line(ref, analyze_line("Fire in the night"))
    assert cmp.components["syllables"] == 1.0


# --- draft assembly ---------------------------------------------------------


def _profiles(text: str) -> dict:
    return {line_hash(t): analyze_line(t) for _, t in lyric_lines(text)}


def test_build_rhymes_and_comparison(scaffold_text):
    scaffold = DraftInput(scaffold_text, _profiles(scaffold_text))
    analysis = build(scaffold, None, is_scaffold=True)
    assert analysis.sections[0].scheme == "AABB"

    cand_text = scaffold_text.replace("Chasing something incomplete", "Chasing something far away")
    cand = DraftInput(cand_text, _profiles(cand_text))
    result = build(cand, scaffold, is_scaffold=False)
    broken = next(ln for ln in result.lines if ln.text.startswith("Chasing"))
    assert broken.comparison is not None
    assert broken.comparison.components["rhyme"] == 0.0
    assert any(e.kind == "rhyme" and e.severity == "bad" for e in broken.comparison.explanations)
    # Its partner loses the rhyme too, but keeps a perfect syllable/stress fit.
    partner = next(ln for ln in result.lines if ln.text.startswith("Footsteps"))
    assert partner.comparison.components["syllables"] == 1.0
    assert partner.comparison.components["stress"] == 1.0
    assert partner.comparison.components["rhyme"] == 0.0
    untouched = next(ln for ln in result.lines if ln.text.startswith("Woke"))
    assert untouched.comparison.line_score == 1.0


def test_unanalyzed_lines_have_no_profile(scaffold_text):
    analysis = build(DraftInput(scaffold_text, {}), None, is_scaffold=True)
    assert all(ln.profile is None and ln.rhyme is None for ln in analysis.lines)
    assert analysis.sections[0].scheme == "----"


def test_elided_reference_syllable_is_not_missing():
    ref = analyze_line("Woke up to a different sky")
    cmp = compare_line(ref, analyze_line("Woke up to a silver sky"))
    assert cmp.components["syllables"] == 1.0
    assert not any("unfilled" in e.message for e in cmp.explanations)


def test_secondary_stress_mismatch_is_soft():
    ref = analyze_line("For all the things I never said")
    cmp = compare_line(ref, analyze_line("For every word I kept inside"))
    assert not any(e.kind == "stress" and e.severity == "bad" for e in cmp.explanations)
