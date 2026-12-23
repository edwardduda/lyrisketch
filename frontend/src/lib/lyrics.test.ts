import { describe, expect, it, test } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AnalyzedLine, DraftAnalysis, WordProfile } from '../api/types'
import { Inspector } from '../components/ToolsPanel'
import { band, gray } from './format'
import { currentLine, lyricPositions, lineScore, matchLines, scoreSource, sectionLines, segments, wordScores, scopeText } from './lyrics'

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

describe('current line pairing', () => {
  it('keeps repeated section occurrences distinct and skips non-lyric paragraphs', () => {
    const lines = lyricPositions('Intro\n[Verse]\nOne\n\n—\n[Chorus]\nTwo\n[VERSE]\nThree')
    expect(lines.map(l => [l.position.line_number, l.position.align_key])).toEqual([
      [0, 'untitled#1/0'], [2, 'verse#1/0'], [6, 'chorus#1/0'], [8, 'verse#2/0'],
    ])
  })

  it('keeps a moved profile but drops scaffold scores and rhyme belonging to the old slot', () => {
    const original = { ...line(1, 'night sky', [], [1, 0.5]), position: lyricPositions('[Verse]\nnight sky')[0].position }
    original.comparison = { reference_text: 'bright moon', line_score: 0.7, components: {}, word_scores: [], syllable_scores: [], explanations: [] }
    const text = '[Chorus]\nnight sky'
    const result = currentLine(lyricPositions(text)[0], matchLines(text.split('\n'), analysis([original])))
    expect(result.profile).toBe(original.profile)
    expect(result.position.align_key).toBe('chorus#1/0')
    expect(result.comparison).toBeNull()
    expect(result.rhyme).toBeNull()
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

describe('analysis feedback', () => {
  const a = line(1, 'night sky', [word('night', 0), word('sky', 6)], [1, 0.5])
  const compared: AnalyzedLine = {
    ...a,
    comparison: {
      reference_text: 'bright moon',
      line_score: 0.7,
      components: { stress: 0.7 },
      word_scores: [0.4, 1],
      syllable_scores: [0.4, 1],
      explanations: [],
    },
  }

  it('does not substitute meter scores for a missing scaffold comparison', () => {
    expect(scoreSource(a, 'scaffold')).toBeNull()
    expect(lineScore(a, 'scaffold')).toBeNull()
    expect(wordScores(a, 'scaffold')).toBeNull()
    const segs = segments(a.text, a, 'scaffold')
    expect(segs.map((s) => [s.from, s.to, s.score, s.band])).toEqual([
      [0, 6, null, null],
      [6, 9, null, null],
    ])
    expect(scoreSource(a, 'auto')).toBe('meter')
    expect(wordScores(a, 'meter')).toEqual([1, 0.5])
  })

  it('uses comparisons in scaffold and automatic modes, while meter stays independent', () => {
    for (const lens of ['scaffold', 'auto'] as const) {
      expect(scoreSource(compared, lens)).toBe('scaffold')
      expect(lineScore(compared, lens)).toBe(0.7)
      expect(wordScores(compared, lens)).toEqual([0.4, 1])
    }
    expect(wordScores(compared, 'meter')).toEqual([1, 0.5])
  })

  it('shows the line meter in the inspector independently of scaffold comparisons', () => {
    const html = renderToStaticMarkup(createElement(Inspector, {
      line: compared, status: 'fresh',
    }))
    expect(html).not.toContain('scaffold')
    expect(html).not.toContain('bright moon')
    expect(html).toContain('iambic')
    expect(html).toContain('90% fit')
  })

  it('hides the old profile and comparison after a lyric is edited', () => {
    const match = matchLines(['[Verse]', 'night skies'], analysis([compared]))[1]
    const client = new QueryClient()
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(Inspector, {
        line: currentLine(lyricPositions('[Verse]\nnight skies')[0], [ { status: 'none' }, match ]), status: match.status,
      }),
    ))
    expect(html).toContain('Line details will appear after analysis.')
    expect(html).not.toContain('Analyze this line')
    expect(html).not.toContain('night sky')
    expect(html).not.toContain('bright moon')
    expect(html).not.toContain('meter-track')
    expect(html).not.toContain('word-table')
    client.clear()
  })

  it('emphasizes weak fits and fades strong fits using theme contrast tokens', () => {
    expect(gray(0)).toContain('var(--seg-strong) 100%')
    expect(gray(1)).toContain('var(--seg-strong) 0%')
  })
})

test('scopeText sends the cursor lines, their sections, or the whole draft', () => {
  const text = '[Verse]\nOne\nTwo\n\n[Chorus]\nThree\n'
  expect(scopeText(text, 'line', [0, 2])).toBe('Two')
  expect(scopeText(text, 'section', [5])).toBe('Three')
  expect(scopeText(text, 'section', [1, 5])).toBe('One\nTwo\nThree')
  expect(scopeText(text, 'song', [])).toBe(text.trim())
})
