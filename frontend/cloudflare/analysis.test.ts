import { describe, expect, test } from 'vitest'
import { ANALYZER_VERSION, analyzeLine, buildAnalysis, fitMeter, lineHash, lyricLines, tokens } from './analysis'
import type { DraftInput } from './analysis'
import { wordProfile as wp, normalize } from './phonetics'
import { classify, detectScheme, tail } from './rhyme'
import { compareLine } from './compare'

const input = (content: string, id = 1): DraftInput => ({ id, content, is_scaffold: id === 1, overrides: [], profiles: lyricLines(content).map(l => { const profile = analyzeLine(l.text); return { text_hash: profile.text_hash, analyzer_version: ANALYZER_VERSION, profile } }) })

describe('Worker analyzer regression coverage from the Python analyzer', () => {
  test('apostrophes and UTF-16 offsets align with editor text', () => {
    const text = "😀 Don't stop runnin' 'cause it's half-way"
    expect(tokens(text).map(t => t[0])).toEqual(["Don't", 'stop', "runnin'", "'cause", "it's", 'half', 'way'])
    for (const w of analyzeLine(text).words) {
      expect(text.slice(w.start, w.end)).toBe(w.text)
      expect(w.pos).not.toBeNull()
      expect(w.syllables[0].start).toBe(w.start)
      expect(w.syllables.at(-1)!.end).toBe(w.end)
    }
    expect(normalize("Runnin'")).toBe('running')
    expect(normalize('’cause')).toBe('cause')
  })
  test('dictionary stress, alternate syllable counts, derived and unknown words', () => {
    expect(wp('tomorrow').syllables.map(s => s.stress)).toEqual([0, 1, 2])
    expect(wp('fire').syllable_counts).toEqual([1, 2])
    expect(wp('every').syllable_counts).toEqual([2, 3])
    expect(wp('glimmered').source).toBe('derived')
    expect(wp('glimmered').syllables).toHaveLength(2)
    expect(wp('zorbleflax').source).toBe('heuristic')
    expect(wp('zorbleflax').syllables).toHaveLength(3)
    expect(wp('zorbleflax').syllables.every(s => s.stress == null)).toBe(true)
    expect(wp('constructor').source).toBe('cmudict')
    expect(wp('__proto__').source).toBe('heuristic')
  })
  test('function words are weak and classical meter is fitted', () => {
    const words = analyzeLine('I keep the light on in my head').words
    expect(words.find(w => w.norm === 'the')!.syllables[0].weight).toBe(0)
    expect(words.find(w => w.norm === 'my')!.syllables[0].weight).toBe(0)
    expect(words.find(w => w.norm === 'light')!.syllables[0].weight).toBe(1)
    expect(fitMeter([0, 1, 0, 1, 0, 1, 0, 1])[0]).toEqual({ name: 'iambic', feet: 4, fit: 1 })
    expect(fitMeter([1, 0, 0, 1, 0, 0])[0].name).toBe('dactylic')
  })
  test.each([['night', 'fight', 'perfect'], ['street', 'incomplete', 'perfect'], ['time', 'line', 'slant'], ['tomorrow', 'tomorrow', 'identical'], ['closer', 'braver', 'weak'], ['cat', 'moon', 'none']])('rhyme: %s and %s = %s', (a, b, kind) => expect(classify(wp(a), wp(b))[0]).toBe(kind))
  test('rhyme tails, grouping and forced labels', () => {
    expect(tail(['T', 'AH0', 'M', 'AA1', 'R', 'OW2'])).toEqual(['AA1', 'R', 'OW2'])
    const ends = ['sky', 'goodbye', 'street', 'incomplete'].map(w => wp(w))
    expect(detectScheme(ends, []).map(r => r.group)).toEqual(['A', 'A', 'B', 'B'])
    expect(detectScheme(ends, [{ align_key: '', group_label: 'C', rhyme_type: null }]).map(r => r.group)).toEqual(['C', 'C', 'A', 'A'])
  })
  test('identical lines score perfectly and alternate pronunciations match', () => {
    const p = analyzeLine('Still believing in a better me')
    expect(compareLine(p, p).line_score).toBe(1)
    expect(compareLine(analyzeLine('Burning in the night'), analyzeLine('Fire in the night')).components.syllables).toBe(1)
  })
  test('extra syllables and fixed stress clashes have explanations', () => {
    const result = compareLine(analyzeLine('Still believing in a better me'), analyzeLine('Forever believing in a wonderful dream'))
    expect(result.components.syllables).toBeLessThanOrEqual(0.5)
    expect(result.line_score).toBeLessThan(0.7)
    expect(result.explanations.some(e => e.kind === 'syllables' && e.severity === 'bad')).toBe(true)
    const clash = compareLine(analyzeLine('Another tomorrow'), analyzeLine('Purposes tomorrow'))
    expect(clash.explanations.some(e => e.kind === 'stress' && e.severity === 'bad')).toBe(true)
  })
  test('elided scaffold syllables do not produce missing-beat warnings', () => {
    const result = compareLine(analyzeLine('Woke up to a different sky'), analyzeLine('Woke up to a silver sky'))
    expect(result.components.syllables).toBe(1)
    expect(result.explanations.some(e => e.message.includes('unfilled'))).toBe(false)
  })
  test('repeated sections, unmatched lines, stale versions and shifted text', () => {
    const scaffold = input('[Verse]\nHello sky\n[Verse]\nSay goodbye')
    const draft = input('[Verse]\nHello sky\n[Verse]\nSay goodbye\nUnmatched', 2)
    const result = buildAnalysis({ draft, scaffold })
    expect(result.lines[1].position.align_key).toBe('verse#2/0')
    expect(result.lines[0].comparison!.line_score).toBe(1)
    expect(result.lines[2].comparison).toBeNull()
    draft.profiles[0].analyzer_version = 'old'
    expect(buildAnalysis({ draft, scaffold }).lines[0].profile).toBeNull()
    expect(lineHash(' Hello sky')).not.toBe(lineHash('Hello sky'))
  })
  test('a broken scaffold rhyme is detected in both partners', () => {
    const text = '[Verse]\nFootsteps echo down the street\nChasing something incomplete'
    const scaffold = input(text), draft = input(text.replace('Chasing something incomplete', 'Chasing something far away'), 2)
    const result = buildAnalysis({ draft, scaffold })
    expect(result.sections[0].scheme).toBe('AB')
    expect(result.lines.every(l => l.comparison!.components.rhyme === 0)).toBe(true)
    expect(result.lines[0].comparison!.components.stress).toBe(1)
  })
})
