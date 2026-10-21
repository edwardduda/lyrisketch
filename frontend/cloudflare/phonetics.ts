import dictionary from './data/cmudict.json'
import type { SyllableProfile, WordProfile } from '../src/api/types'

const lexicon: Record<string, string[]> = dictionary
const bare = (p: string) => p.replace(/\d/g, '')
const vowel = (p: string) => /\d$/.test(p)
const sibilants = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH'])
const voiceless = new Set(['P', 'T', 'K', 'F', 'TH', 'S', 'SH', 'CH', 'HH'])
export function normalize(text: string) {
  return text.toLowerCase().replaceAll('’', "'").replace(/in'$/, 'ing').replace(/^'+|'+$/g, '')
}
function known(word: string): string[] | undefined {
  return Object.hasOwn(lexicon, word) && lexicon[word].length ? lexicon[word] : undefined
}
function inflect(base: string, suffix: string) {
  const last = bare(base.split(/[ /]/).at(-1)!)
  if (suffix === 'ed') return base + (['T', 'D'].includes(last) ? '/IH0 D' : voiceless.has(last) ? ' T' : ' D')
  return base + (sibilants.has(last) ? '/IH0 Z' : voiceless.has(last) ? ' S' : ' Z')
}
const suffixes: [string, string | null][] = [
  ['ing', 'IH0 NG'], ['ness', 'N AH0 S'], ['less', 'L AH0 S'], ['ful', 'F AH0 L'],
  ['est', 'AH0 S T'], ['ly', 'L IY0'], ['er', 'ER0'], ['ed', null], ['es', null], ['s', null], ['y', 'IY0'],
]
function lookup(word: string): { source: WordProfile['source']; variants: string[] } {
  const direct = known(word)
  if (direct) return { source: 'cmudict', variants: direct }
  if (word.endsWith("'s")) {
    const base = known(word.slice(0, -2))
    if (base) return { source: 'cmudict', variants: [inflect(base[0], 's')] }
  }
  for (const [suffix, phones] of suffixes) {
    if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue
    const stem = word.slice(0, -suffix.length)
    const candidates = [stem, stem + 'e']
    if (stem.length > 2 && stem.at(-1) === stem.at(-2)) candidates.push(stem.slice(0, -1))
    if (stem.endsWith('i')) candidates.push(stem.slice(0, -1) + 'y')
    for (const candidate of candidates) {
      const base = known(candidate)
      if (base) return { source: 'derived', variants: base.map(b => phones == null ? inflect(b, suffix) : b + '/' + phones) }
    }
  }
  for (let i = 3; i < word.length - 2; i++) {
    const left = known(word.slice(0, i)), right = known(word.slice(i))
    if (left && right) return { source: 'derived', variants: [left[0] + '/' + right[0]] }
  }
  return { source: 'heuristic', variants: [] }
}
function groups(text: string): [number, number][] {
  const lower = text.toLowerCase()
  const result: [number, number][] = [...lower.matchAll(/[aeiouy]+/g)].map(m => [m.index, m.index + m[0].length])
  if (result.length > 1 && lower.endsWith('e') && result.at(-1)![0] === lower.length - 1 &&
      !(lower.endsWith('le') && lower.length > 2 && !/[aeiouy]/.test(lower.at(-3)!))) result.pop()
  return result
}
function spans(text: string, n: number): [number, number][] {
  const gs = groups(text), bounds = [0]
  for (let i = 1; i < n; i++) bounds.push(gs.length === n ? gs[i - 1][1] + Math.floor((gs[i][0] - gs[i - 1][1]) / 2) : Math.round(text.length * i / n))
  bounds.push(text.length)
  return bounds.slice(0, -1).map((a, i) => [a, Math.max(bounds[i + 1], Math.min(a + 1, text.length))])
}
function syllable(phones: string[]): SyllableProfile {
  const index = phones.findIndex(vowel)
  return { onset: index < 0 ? phones : phones.slice(0, index), nucleus: index < 0 ? [] : [phones[index]],
    coda: index < 0 ? [] : phones.slice(index + 1), stress: index < 0 ? null : Number(phones[index].at(-1)),
    weight: 0.5, flexible: false, start: 0, end: 0 }
}
export function wordProfile(text: string, start = 0): WordProfile {
  const norm = normalize(text), entry = lookup(norm)
  const encoded = entry.variants.map(v => v.split('/').map(s => s.split(' ')))
  const syllables = encoded.length ? encoded[0].map(syllable) : Array.from({ length: Math.max(1, groups(norm).length) }, () => syllable([]))
  for (const [i, [a, b]] of spans(text, syllables.length).entries()) { syllables[i].start = start + a; syllables[i].end = start + b }
  const variants = encoded.map(v => v.flat())
  return { text, norm, start, end: start + text.length, pos: null, source: entry.source,
    confidence: { cmudict: 1, derived: 0.7, heuristic: 0.3 }[entry.source],
    phonemes: variants[0] ?? [], variants, syllables,
    syllable_counts: encoded.length ? [...new Set(encoded.map(v => v.length))].sort((a, b) => a - b) : [syllables.length] }
}
