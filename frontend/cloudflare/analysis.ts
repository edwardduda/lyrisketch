import { sha1 } from '@noble/hashes/legacy'
import { bytesToHex } from '@noble/hashes/utils'
import winkNLP from 'wink-nlp'
import type { ItemToken } from 'wink-nlp'
import model from 'wink-eng-lite-web-model'
import type { AnalyzedLine, DraftAnalysis, LineProfile, MeterFit, WordProfile } from '../src/api/types'
import { wordProfile } from './phonetics'
import { classify, detectScheme } from './rhyme'
import type { Override } from './rhyme'
import { compareLine } from './compare'

// Separate cache version: Wink uses a different contextual POS model than spaCy.
export const ANALYZER_VERSION = 'worker-wink-1.0.0'
const nlp = winkNLP(model, ['sbd', 'pos'])
const functionPOS = new Set(['DET', 'ADP', 'PRON', 'AUX', 'CCONJ', 'SCONJ', 'PART'])
const feet = { iambic: [0, 1], trochaic: [1, 0], anapestic: [0, 0, 1], dactylic: [1, 0, 0] }
export class AnalysisLimitError extends Error {}
export interface DraftInput {
  id: number
  content: string
  is_scaffold: boolean
  profiles: { text_hash: string; analyzer_version: string; profile: LineProfile }[]
  overrides: Override[]
}
export interface AnalysisContext { draft: DraftInput; scaffold: DraftInput | null }
export const lineHash = (text: string) => bytesToHex(sha1(text)).slice(0, 16)
export const tokens = (text: string) => [...text.matchAll(/['’]?[A-Za-z0-9]+(?:['’][A-Za-z]+)*['’]?/g)]
export function lyricLines(content: string): AnalyzedLine[] {
  const lines: AnalyzedLine[] = []
  let section = 'Untitled', sectionIndex = 0, lineIndex = 0, seenHeader = false
  const occurrences = new Map<string, number>()
  for (const [number, text] of content.split('\n').entries()) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(text)
    if (header) {
      if (seenHeader || lines.length) sectionIndex++
      seenHeader = true; section = header[1].trim(); lineIndex = 0
      occurrences.set(section.toLowerCase(), (occurrences.get(section.toLowerCase()) ?? 0) + 1)
    } else if (tokens(text).length) lines.push({ text, position: { line_number: number, section, section_index: sectionIndex, line_index: lineIndex++, align_key: `${section.toLowerCase()}#${occurrences.get(section.toLowerCase()) ?? 1}/${lineIndex - 1}` }, profile: null, rhyme: null, comparison: null })
  }
  return lines
}
export function fitMeter(weights: number[]): [MeterFit, number[]] {
  if (!weights.length) return [{ name: 'free', feet: 0, fit: 0 }, []]
  let name: keyof typeof feet = 'iambic', best = -1, scores: number[] = []
  for (const [key, foot] of Object.entries(feet)) {
    const fits = weights.map((w, i) => 1 - Math.abs(foot[i % foot.length] - w))
    const fit = fits.reduce((a, b) => a + b, 0) / weights.length
    if (fit > best) { name = key as keyof typeof feet; best = fit; scores = fits }
  }
  return [{ name: best >= 0.6 ? name : 'free', feet: Math.ceil(weights.length / feet[name].length), fit: Math.round(best * 1000) / 1000 }, scores]
}
export function analyzeLine(text: string): LineProfile {
  const matches = tokens(text)
  if (text.length > 2000 || matches.length > 150) throw new AnalysisLimitError('A lyric line is too long to analyze. Split it into lines of at most 150 words and 2,000 characters.')
  const words = matches.map(m => wordProfile(m[0], m.index))
  // Wink expands contractions into multiple tokens; align by source offsets below.
  const tags: { start: number; end: number; pos: string }[] = []
  let offset = 0
  nlp.readDoc(text).tokens().each((token: ItemToken) => {
    const value = token.out(nlp.its.value)
    const spaces = token.out(nlp.its.precedingSpaces)
    const start = text.indexOf(value, offset + spaces.length)
    if (start >= 0) { tags.push({ start, end: start + value.length, pos: token.out(nlp.its.pos) }); offset = start + value.length }
  })
  words.forEach((w, wi) => {
    w.pos = tags.find(t => t.start < w.end && t.end > w.start)?.pos ?? null
    w.syllables.forEach(s => {
      if (w.syllables.length === 1) { s.flexible = true; s.weight = functionPOS.has(w.pos ?? '') ? 0 : 1; if (wi === words.length - 1) s.weight = Math.max(s.weight, 0.5) }
      else if (s.stress == null) { s.weight = 0.5; s.flexible = true }
      else s.weight = s.stress === 1 ? 1 : s.stress === 2 ? 0.5 : 0
    })
  })
  const weights = words.flatMap(w => w.syllables.map(s => s.weight))
  if (weights.length > 256) throw new AnalysisLimitError('A lyric line has too many syllables to compare. Split it into shorter lines.')
  const [meter, scores] = fitMeter(weights)
  return { text, text_hash: lineHash(text), analyzer_version: ANALYZER_VERSION, words, syllable_count: weights.length,
    syllable_range: [words.reduce((s, w) => s + Math.min(...w.syllable_counts), 0), words.reduce((s, w) => s + Math.max(...w.syllable_counts), 0)],
    pattern: weights.map(w => w >= 0.75 ? '/' : w >= 0.5 ? '\\' : 'x').join(' '), meter, meter_scores: scores, end_word: words.length ? words.length - 1 : null }
}
export function cachedProfiles(draft: DraftInput) {
  // Verify exact text too: a trimmed hash must not reuse shifted character offsets.
  return new Map(draft.profiles.filter(p => p.analyzer_version === ANALYZER_VERSION && p.profile.analyzer_version === ANALYZER_VERSION).map(p => [p.text_hash, p.profile]))
}
export function expandSections(lines: AnalyzedLine[], wanted: number[] | null): AnalyzedLine[] {
  if (wanted == null) return lines
  const numbers = new Set(wanted), sections = new Set(lines.filter(l => numbers.has(l.position.line_number)).map(l => l.position.section_index))
  return lines.filter(l => sections.has(l.position.section_index))
}
export function computeProfiles(draft: DraftInput, selected: AnalyzedLine[]): LineProfile[] {
  const cache = cachedProfiles(draft), result: LineProfile[] = []
  for (const line of selected) {
    const h = lineHash(line.text)
    if (cache.get(h)?.text === line.text) continue
    const profile = analyzeLine(line.text)
    cache.set(h, profile); result.push(profile)
  }
  return result
}
// Only the editor supplies this cache. Server requests never share calculated feedback.
export type SchemeCache = Map<number, Map<number, { key: string; info: ReturnType<typeof detectScheme> }>>
function assembledLines(draft: DraftInput, schemes?: SchemeCache): AnalyzedLine[] {
  const cache = cachedProfiles(draft), lines = lyricLines(draft.content)
  const overrides = new Map(draft.overrides.map(o => [o.align_key, o]))
  for (const line of lines) { const p = cache.get(lineHash(line.text)); if (p?.text === line.text) line.profile = p }
  const sections = new Map<number, AnalyzedLine[]>()
  for (const line of lines) { const key = line.position.section_index; if (!sections.has(key)) sections.set(key, []); sections.get(key)!.push(line) }
  const previous = schemes?.get(draft.id)
  const next = new Map<number, { key: string; info: ReturnType<typeof detectScheme> }>()
  for (const [index, section] of sections) {
    const edits = section.map(l => overrides.get(l.position.align_key))
    const key = schemes ? JSON.stringify([section.map(l => l.profile?.text), edits]) : ''
    const cached = previous?.get(index)
    const info = cached?.key === key ? cached.info : detectScheme(section.map(l => endWord(l.profile)), edits)
    if (schemes) next.set(index, { key, info })
    section.forEach((line, i) => { line.rhyme = line.profile || info[i].overridden ? info[i] : null })
  }
  schemes?.set(draft.id, next)
  return lines
}
const endWord = (p: LineProfile | null): WordProfile | null => p && p.end_word != null ? p.words[p.end_word] : null
export function buildAnalysis(context: AnalysisContext, schemes?: SchemeCache): DraftAnalysis {
  const lines = assembledLines(context.draft, schemes), refs = context.scaffold ? assembledLines(context.scaffold, schemes) : []
  const refByKey = new Map(refs.map(l => [l.position.align_key, l])), candByKey = new Map(lines.map(l => [l.position.align_key, l]))
  for (const line of lines) {
    const ref = refByKey.get(line.position.align_key)
    if (!line.profile || !ref?.profile) continue
    const partners = refs.filter(p => p !== ref && p.profile && p.position.section_index === ref.position.section_index && ref.rhyme?.group && p.rhyme?.group === ref.rhyme.group)
    const refEnd = endWord(ref.profile)!
    const target = Math.max(0, ...partners.map(p => classify(refEnd, endWord(p.profile)!)[1]))
    const candPartners = partners.map(p => endWord(candByKey.get(p.position.align_key)?.profile ?? null)).filter((p): p is WordProfile => p != null)
    line.comparison = compareLine(ref.profile, line.profile, target, candPartners, partners.length ? endWord(partners[0].profile)!.text : undefined)
  }
  const sections = new Map<number, DraftAnalysis['sections'][number]>()
  for (const line of lines) {
    const p = line.position
    if (!sections.has(p.section_index)) sections.set(p.section_index, { label: p.section, section_index: p.section_index, scheme: '' })
    sections.get(p.section_index)!.scheme += line.rhyme?.group ?? '-'
  }
  return { lines, sections: [...sections.values()], is_scaffold: context.draft.is_scaffold, has_scaffold: context.scaffold != null }
}

/** Produces profiles for the same scope in either runtime. No storage or network access. */
export function analyzeScope(context: AnalysisContext, compare: boolean, numbers: number[] | null) {
  const { draft, scaffold } = context
  if (compare && (!scaffold || draft.is_scaffold)) throw new AnalysisLimitError('Comparison needs a different draft marked as the scaffold.')
  const all = lyricLines(draft.content)
  if (all.length > 500) throw new AnalysisLimitError('Analyze songs of at most 500 lyric lines. Split this song into smaller drafts.')
  if (all.reduce((n, line) => n + tokens(line.text).length, 0) > 4000) throw new AnalysisLimitError('Analyze drafts of at most 4,000 words. Split this song into smaller drafts.')
  const selected = compare ? expandSections(all, numbers) : all.filter(line => numbers == null || numbers.includes(line.position.line_number))
  const keys = new Set(selected.map(line => line.position.align_key))
  const refs = compare && scaffold ? lyricLines(scaffold.content) : []
  if (refs.length > 500 || refs.reduce((n, line) => n + tokens(line.text).length, 0) > 4000) throw new AnalysisLimitError('The scaffold is too large to compare. Split it into smaller drafts.')
  const refSelected = expandSections(refs, refs.filter(line => keys.has(line.position.align_key)).map(line => line.position.line_number))
  return {
    profiles: computeProfiles(draft, selected),
    scaffoldProfiles: compare && scaffold ? computeProfiles(scaffold, refSelected) : [],
    liveHashes: all.map(line => lineHash(line.text)),
    scaffoldLiveHashes: refs.map(line => lineHash(line.text)),
  }
}
