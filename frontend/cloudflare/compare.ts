import type { Explanation, LineComparison, LineProfile, SyllableProfile, WordProfile } from '../src/api/types'
import { classify } from './rhyme'
const round = (n: number) => Math.round(n * 1000) / 1000
const mismatch = (a: SyllableProfile, b: SyllableProfile) => Math.abs(a.weight - b.weight) * (a.flexible || b.flexible ? 0.5 : 1)
const flatten = (line: LineProfile) => line.words.flatMap((w, word) => w.syllables.map(s => ({ syl: s, word, elidable: Math.min(...w.syllable_counts) < w.syllables.length && s.stress === 0 })))
function distance(a: (string | null)[], b: (string | null)[]) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  a.forEach((x, i) => { const cur = [i + 1]; b.forEach((y, j) => cur.push(Math.min(prev[j + 1] + 1, cur[j] + 1, prev[j] + Number(x !== y)))); prev = cur })
  return prev[b.length]
}
export function compareLine(ref: LineProfile, cand: LineProfile, rhymeTarget = 0, partners: WordProfile[] = [], refPartner?: string): LineComparison {
  const explanations: Explanation[] = []
  const explain = (kind: Explanation['kind'], severity: Explanation['severity'], message: string, word_index: number | null = null) => explanations.push({ kind, severity, message, word_index })
  const diff = cand.syllable_count - ref.syllable_count
  const delta = Math.max(0, cand.syllable_range[0] - ref.syllable_range[1], ref.syllable_range[0] - cand.syllable_range[1])
  const components: Record<string, number> = { syllables: Math.max(0, 1 - 0.25 * delta) }
  if (!delta && !diff) explain('syllables', 'ok', `${cand.syllable_count} syllables, matches the scaffold`)
  else if (!delta) explain('syllables', 'ok', 'Syllables match with an alternate pronunciation')
  else explain('syllables', delta >= 2 ? 'bad' : 'warn', `${diff > 0 ? '+' : '−'}${Math.abs(diff)} syllable${Math.abs(diff) === 1 ? '' : 's'} (${cand.syllable_count} vs ${ref.syllable_count} in the scaffold)`)
  const rs = flatten(ref), cs = flatten(cand), n = rs.length, m = cs.length
  const matrix = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  for (let i = 1; i <= n; i++) matrix[i][0] = -2 * i
  for (let j = 1; j <= m; j++) matrix[0][j] = -2 * j
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) matrix[i][j] = Math.max(matrix[i - 1][j - 1] + 1 - 2 * mismatch(rs[i - 1].syl, cs[j - 1].syl), matrix[i - 1][j] - 2, matrix[i][j - 1] - 2)
  const pairs: [number | null, number | null][] = []
  let i = n, j = m
  while (i || j) {
    if (i && j && Math.abs(matrix[i][j] - (matrix[i - 1][j - 1] + 1 - 2 * mismatch(rs[i - 1].syl, cs[j - 1].syl))) < 1e-9) { pairs.push([--i, --j]); continue }
    if (i && Math.abs(matrix[i][j] - (matrix[i - 1][j] - 2)) < 1e-9) pairs.push([--i, null])
    else pairs.push([null, --j])
  }
  const scores = Array<number>(m).fill(0)
  let total = 0, soft = 0, missing = 0
  for (const [ri, ci] of pairs.reverse()) {
    if (ri != null && ci != null) {
      const r = rs[ri], c = cs[ci], mis = mismatch(r.syl, c.syl)
      scores[ci] = 1 - mis; total += 1 - mis
      if (!r.syl.flexible && !c.syl.flexible && Math.abs(r.syl.weight - c.syl.weight) >= 0.75) {
        const w = cand.words[c.word], chunk = cand.text.slice(c.syl.start, c.syl.end)
        const display = w.syllables.map(s => { const t = cand.text.slice(s.start, s.end); return s.stress === 1 || s.stress === 2 ? t.toUpperCase() : t.toLowerCase() }).join('-')
        explain('stress', 'bad', `Stress clash in '${display}': ${c.syl.weight > r.syl.weight ? `stressed '${chunk}' lands where the scaffold has a weak beat` : `unstressed '${chunk}' lands on one of the scaffold's strong beats`}`, c.word)
      } else if (mis) soft++
    } else if (ci != null) { scores[ci] = cs[ci].elidable ? 0.7 : 0.2; if (cs[ci].elidable) total += 0.7 }
    else if (rs[ri!].elidable) total += 0.7
    else missing++
  }
  components.stress = total / Math.max(n, m, 1)
  if (soft) explain('stress', 'warn', `${soft} soft stress shift${soft > 1 ? 's' : ''} on flexible words (can usually be sung through)`)
  if (missing) explain('stress', 'warn', `${missing} scaffold beat${missing > 1 ? 's' : ''} left unfilled`)
  const wordScores = cand.words.map((_, wi) => { const mine = cs.flatMap((s, k) => s.word === wi ? [scores[k]] : []); return mine.reduce((a, b) => a + b, 0) / (mine.length || 1) })
  if (rhymeTarget && partners.length && cand.end_word != null) {
    const end = cand.words[cand.end_word]
    const best = partners.map(p => ({ p, pair: classify(end, p) })).sort((a, b) => b.pair[1] - a.pair[1])[0]
    components.rhyme = Math.min(1, best.pair[1] / rhymeTarget)
    wordScores[cand.end_word] = Math.min(wordScores[cand.end_word], components.rhyme)
    if (best.pair[1]) explain('rhyme', components.rhyme >= 0.8 ? 'ok' : components.rhyme >= 0.55 ? 'warn' : 'bad', `'${end.text}' rhymes with '${best.p.text}' (${best.pair[0]})`, cand.end_word)
    else explain('rhyme', 'bad', `'${end.text}' breaks the scaffold's rhyme${refPartner ? ` like '${refPartner}'` : ''}`, cand.end_word)
  }
  const rp = ref.words.map(w => w.pos), cp = cand.words.map(w => w.pos)
  components.pos = 1 - distance(rp, cp) / Math.max(rp.length, cp.length, 1)
  if (components.pos < 0.55) explain('pos', 'warn', `Grammatical shape differs from the scaffold (${cp.join(' ')} vs ${rp.join(' ')})`)
  cand.words.forEach((w, wi) => { if (w.source === 'heuristic') explain('confidence', 'warn', `'${w.text}' isn't in the dictionary; syllables are estimated`, wi) })
  const weights: Record<string, number> = { syllables: 0.35, stress: 0.4, rhyme: 0.15, pos: 0.1 }
  const entries = Object.entries(components)
  return { reference_text: ref.text, line_score: round(entries.reduce((sum, [k, v]) => sum + weights[k] * v, 0) / entries.reduce((sum, [k]) => sum + weights[k], 0)),
    components: Object.fromEntries(entries.map(([k, v]) => [k, round(v)])), word_scores: wordScores.map(round), syllable_scores: scores.map(round), explanations }
}
