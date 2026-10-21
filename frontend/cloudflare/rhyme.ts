import type { RhymeInfo, RhymeType, WordProfile } from '../src/api/types'
export const rhymeScores: Record<RhymeType, number> = { identical: 0.9, perfect: 1, slant: 0.75, assonance: 0.55, consonance: 0.4, weak: 0.35, none: 0 }
const bare = (p: string) => p.replace(/\d/g, '')
const vowel = (p: string) => /\d$/.test(p)
const equal = (a: string[], b: string[]) => a.join(' ') === b.join(' ')
const manners = ['P B T D K G', 'F V TH DH S Z SH ZH HH', 'CH JH', 'M N NG', 'L R', 'W Y'].map(s => s.split(' '))
const near = (a: string, b: string) => a === b || ['IH IY', 'EH AE', 'AH ER', 'AA AO', 'UH UW', 'AH UH', 'EH EY', 'OW AO'].some(s => s.split(' ').includes(a) && s.split(' ').includes(b))
export function tail(phones: string[]): string[] {
  const indices = phones.flatMap((p, i) => vowel(p) ? [i] : [])
  for (const stress of ['1', '2']) {
    const last = indices.filter(i => phones[i].endsWith(stress)).at(-1)
    if (last != null) return phones.slice(last)
  }
  return indices.length ? phones.slice(indices.at(-1)) : []
}
function similarRest(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    const [long, short] = a.length > b.length ? [a, b] : [b, a]
    return long.length === short.length + 1 && ['S', 'Z', 'T', 'D'].includes(long.at(-1)!) && similarRest(long.slice(0, -1), short)
  }
  return a.every((p, i) => vowel(p) === vowel(b[i]) && (vowel(p) ? near(bare(p), bare(b[i])) : manners.some(m => m.includes(p) && m.includes(b[i]))))
}
function classifyPhones(a: string[], b: string[]): RhymeType {
  if (!a.length || !b.length) return 'none'
  if (equal(a.map(bare), b.map(bare))) return 'identical'
  const ta = tail(a), tb = tail(b)
  if (!ta.length || !tb.length) return 'none'
  if (equal(ta.map(bare), tb.map(bare))) return 'perfect'
  if (bare(ta[0]) === bare(tb[0])) return similarRest(ta.slice(1), tb.slice(1)) ? 'slant' : 'assonance'
  if (near(bare(ta[0]), bare(tb[0])) && equal(ta.slice(1).map(bare), tb.slice(1).map(bare))) return 'slant'
  const coda = (ps: string[]) => ps.slice(ps.map(vowel).lastIndexOf(true) + 1)
  if (coda(a).length && equal(coda(a), coda(b)) && ta.length > 1) return 'consonance'
  const fa = a.slice(a.map(vowel).lastIndexOf(true)), fb = b.slice(b.map(vowel).lastIndexOf(true))
  if (fa[0]?.endsWith('0') && fb[0]?.endsWith('0') && equal(fa.map(bare), fb.map(bare))) return 'weak'
  return 'none'
}
export function classify(a: WordProfile, b: WordProfile): [RhymeType, number] {
  if (a.norm === b.norm) return ['identical', 0.9]
  if (!a.variants.length || !b.variants.length) {
    const ortho = (s: string) => /[aeiouy]+[^aeiouy]*$/.exec(s)?.[0] ?? s
    return ortho(a.norm) === ortho(b.norm) ? ['slant', 0.75] : ['none', 0]
  }
  let best: [RhymeType, number] = ['none', 0]
  for (const va of a.variants) for (const vb of b.variants) {
    const kind = classifyPhones(va, vb)
    if (rhymeScores[kind] > best[1]) best = [kind, rhymeScores[kind]]
  }
  return best
}
export type Override = { align_key: string; group_label: string | null; rhyme_type: RhymeType | null }
export function detectScheme(ends: (WordProfile | null)[], overrides: (Override | undefined)[]): RhymeInfo[] {
  const members = new Map<string, number[]>()
  let labelIndex = 0
  return ends.map((end, i) => {
    const override = overrides[i]
    if (!end) return { group: override?.group_label ?? null, type: override?.rhyme_type ?? null, score: 0, tail: [], overridden: !!override }
    const scored = new Map<string, [RhymeType, number]>()
    for (const [label, indices] of members) for (const j of indices) {
      if (!ends[j]) continue
      const pair = classify(end, ends[j]!)
      if (pair[1] > (scored.get(label)?.[1] ?? -1)) scored.set(label, pair)
    }
    let group = override?.group_label ?? '', kind: RhymeType | null = null, score = 0
    if (group) [kind, score] = scored.get(group) ?? ['none', 0]
    else {
      const best = [...scored].sort((a, b) => b[1][1] - a[1][1])[0]
      if (best && best[1][1] >= 0.5) { group = best[0]; [kind, score] = best[1] }
      else do { group = String.fromCharCode(65 + labelIndex % 26).repeat(Math.floor(labelIndex / 26) + 1); labelIndex++ } while (members.has(group))
    }
    if (!members.has(group)) { members.set(group, []); if (!override?.group_label) kind = null }
    members.get(group)!.push(i)
    if (override?.rhyme_type) { kind = override.rhyme_type; score = rhymeScores[kind] }
    return { group, type: kind, score, tail: tail(end.phonemes), overridden: !!override }
  })
}
