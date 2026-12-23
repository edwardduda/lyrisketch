import type { AnalyzedLine, DraftAnalysis, LinePosition } from '../api/types'
import type { Lens } from '../settings'
import { band, type Band } from './format'

const SECTION_RE = /^\s*\[[^\]]+\]\s*$/

export const isSectionHeader = (line: string) => SECTION_RE.test(line)

/** Current document positions, using the analyzer's section/occurrence/lyric index rules. */
export function lyricPositions(content: string): { text: string; position: LinePosition }[] {
  const lines: { text: string; position: LinePosition }[] = []
  let section = 'Untitled', sectionIndex = 0, lineIndex = 0, seenHeader = false
  const occurrences = new Map<string, number>()
  for (const [number, text] of content.split('\n').entries()) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(text)
    if (header) {
      if (seenHeader || lines.length) sectionIndex++
      seenHeader = true
      section = header[1].trim()
      lineIndex = 0
      occurrences.set(section.toLowerCase(), (occurrences.get(section.toLowerCase()) ?? 0) + 1)
    } else if (/['’]?[A-Za-z0-9]+(?:['’][A-Za-z]+)*['’]?/.test(text)) {
      lines.push({ text, position: {
        line_number: number, section, section_index: sectionIndex, line_index: lineIndex,
        align_key: `${section.toLowerCase()}#${occurrences.get(section.toLowerCase()) ?? 1}/${lineIndex++}`,
      } })
    }
  }
  return lines
}

/** A profile may follow moved text; its scaffold score only belongs to its original slot. */
export function currentLine(
  entry: ReturnType<typeof lyricPositions>[number],
  matches: LineMatch[],
): AnalyzedLine {
  const match = matches[entry.position.line_number]
  const stored = match?.status === 'fresh' ? match.line : undefined
  return {
    ...entry,
    profile: stored?.profile ?? null,
    rhyme: stored?.position.align_key === entry.position.align_key ? stored.rhyme : null,
    comparison: stored?.position.align_key === entry.position.align_key ? stored.comparison : null,
  }
}

/** Line numbers of every lyric line in the sections touched by `lines`. */
export function sectionLines(text: string, lines: number[]): number[] {
  const all = text.split('\n')
  const sectionOf: number[] = []
  let section = 0
  all.forEach((line, i) => {
    if (isSectionHeader(line)) section += 1
    sectionOf[i] = section
  })
  const wanted = new Set(lines.map((n) => sectionOf[n]))
  return all
    .map((line, i) => ({ line, i }))
    .filter(({ line, i }) => wanted.has(sectionOf[i]) && line.trim() && !isSectionHeader(line))
    .map(({ i }) => i)
}

export type LineStatus = 'none' | 'fresh' | 'stale'

export interface LineMatch {
  status: LineStatus
  line?: AnalyzedLine
}

/**
 * Pair each editor paragraph with stored analysis. Profiles are keyed by text on the
 * server, so a moved line keeps its analysis; an edited line shows as stale.
 */
export function matchLines(texts: string[], analysis: DraftAnalysis | null | undefined): LineMatch[] {
  const analyzed = (analysis?.lines ?? []).filter((l) => l.profile)
  const byNumber = new Map(analyzed.map((l) => [l.position.line_number, l]))
  const byText = new Map<string, AnalyzedLine>()
  for (const l of analyzed) if (!byText.has(l.text)) byText.set(l.text, l)
  return texts.map((text, i) => {
    const same = byNumber.get(i)
    if (same && same.text === text) return { status: 'fresh', line: same }
    const moved = byText.get(text)
    if (moved) return { status: 'fresh', line: moved }
    if (same) return { status: 'stale', line: same }
    return { status: 'none' }
  })
}

export interface Segment {
  from: number
  to: number
  score: number | null
  band: Band | null
  word: number
  uncertain: boolean
}

export type ScoreSource = 'scaffold' | 'meter'

export function scoreSource(line: AnalyzedLine, lens: Lens): ScoreSource | null {
  if (lens === 'scaffold' && !line.comparison) return null
  if (lens === 'meter' || !line.comparison) return 'meter'
  return 'scaffold'
}

export function wordScores(line: AnalyzedLine, lens: Lens): number[] | null {
  const profile = line.profile!
  const source = scoreSource(line, lens)
  if (source === null) return null
  if (source === 'scaffold') return line.comparison!.word_scores
  let k = 0
  return profile.words.map((w) => {
    const scores = w.syllables.map(() => profile.meter_scores[k++] ?? 1)
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 1
  })
}

export function lineScore(line: AnalyzedLine, lens: Lens): number | null {
  const source = scoreSource(line, lens)
  if (source === null) return null
  if (source === 'scaffold') return line.comparison!.line_score
  return line.profile!.meter.fit
}

/** Contiguous per-word underline segments covering the whole line (trailing space included). */
export function segments(text: string, line: AnalyzedLine, lens: Lens): Segment[] {
  const words = line.profile?.words ?? []
  const scores = wordScores(line, lens)
  const end = text.trimEnd().length
  return words.map((w, k) => ({
    from: w.start,
    to: k < words.length - 1 ? words[k + 1].start : Math.max(end, w.end),
    score: scores === null ? null : scores[k] ?? 1,
    band: scores === null ? null : band(scores[k] ?? 1),
    word: k,
    uncertain: w.source === 'heuristic',
  }))
}

export type CritiqueScope = 'line' | 'section' | 'song'

/** Text sent for a scope: the cursor's lines, their whole sections, or the whole draft. */
export function scopeText(content: string, scope: CritiqueScope, lines: number[]) {
  if (scope === 'song') return content.trim()
  const all = content.split('\n')
  const numbers = scope === 'section' ? sectionLines(content, lines)
    : lines.filter(n => all[n]?.trim() && !isSectionHeader(all[n]))
  return numbers.map(n => all[n]).join('\n')
}
