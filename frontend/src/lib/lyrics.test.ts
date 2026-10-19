import { describe, expect, it } from 'vitest'
import type { AnalyzedLine, DraftAnalysis, WordProfile } from '../api/types'
import { band } from './format'
import { matchLines, sectionLines, segments } from './lyrics'

const word = (text: string, start: number, syllables = 1): WordProfile => ({
  text,
  norm: text.toLowerCase(),
  start,
  end: start + text.length,
  pos: 'NOUN',
  source: 'cmudict',
  confidence: 1,
  phonemes: [],
  variants: [],
  syllables: Array.from({ length: syllables }, () => ({
    onset: [],
    nucleus: [],
    coda: [],
    stress: 1,
    weight: 1,
    flexible: false,
    start,
    end: start + text.length,
  })),
  syllable_counts: [syllables],
})

const line = (n: number, text: string, words: WordProfile[], meter: number[]): AnalyzedLine => ({
  position: { line_number: n, section: 'Verse', section_index: 0, line_index: n, align_key: `v/${n}` },
  text,
  profile: {
    text,
    text_hash: '',
    analyzer_version: '',
    words,
    syllable_count: meter.length,
    syllable_range: [meter.length, meter.length],
    pattern: '',
    meter: { name: 'iambic', feet: 1, fit: 0.9 },
    meter_scores: meter,
    end_word: words.length - 1,
  },
  rhyme: null,
  comparison: null,
})

const analysis = (lines: AnalyzedLine[]): DraftAnalysis => ({
  lines,
  sections: [],
  is_scaffold: true,
  has_scaffold: false,
})

describe('matchLines', () => {
  const a = line(1, 'night sky', [word('night', 0), word('sky', 6)], [1, 0.5])

  it('matches by line number and text', () => {
    expect(matchLines(['[Verse]', 'night sky'], analysis([a]))[1].status).toBe('fresh')
  })

  it('follows a moved line by its text', () => {
    const m = matchLines(['[Verse]', 'new line', 'night sky'], analysis([a]))
    expect(m[2]).toEqual({ status: 'fresh', line: a })
    expect(m[1].status).toBe('stale')
  })

  it('marks edited lines stale', () => {
    expect(matchLines(['[Verse]', 'night skies'], analysis([a]))[1].status).toBe('stale')
  })
})

describe('segments', () => {
  it('covers the line contiguously, including trailing punctuation', () => {
    const text = 'night sky!'
    const segs = segments(text, line(0, text, [word('night', 0), word('sky', 6)], [1, 0.5]), 'auto')
    expect(segs.map((s) => [s.from, s.to])).toEqual([
      [0, 6],
      [6, 10],
    ])
    expect(segs[1].band).toBe(band(0.5))
  })
})

describe('sectionLines', () => {
  it('expands a selection to its whole section', () => {
    const text = '[A]\none\ntwo\n\n[B]\nthree'
    expect(sectionLines(text, [2])).toEqual([1, 2])
    expect(sectionLines(text, [5])).toEqual([5])
  })
})
