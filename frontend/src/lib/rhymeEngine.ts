import type { RhymeMode, RhymeSuggestion } from '../api/types'
import { assetStore, type Manifest } from './rhymeAssets'

type Index = {
  count: number; dim: number; lookup: Record<string, number>
  words: string[]; phons: string[]; common: string; inflections: string[]
  rhyme: number[]; near: number[]; vowel: number[]; syllables: number[]
  ranking: { pool: number; mmrLambda: number; maxPerRhyme: number; commonBonus: number; syllablePenalty: number }
}

type Kernel = {
  memory: WebAssembly.Memory
  address(slot: number): number
  scan(syllables: number, bonus: number, penalty: number): void
  selectTop(): void
}

const bare = (s: string) => s.replace(/[ˈˌ]/g, '')
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')

// Decode the small query and diversity pool on browsers without Float16Array.
// The full scan decodes packed FP16 directly in C++ SIMD.
function halfTable() {
  return Float32Array.from({ length: 65536 }, (_, bits) => {
    const exp = (bits >> 10) & 31
    const fraction = bits & 1023
    return (bits & 32768 ? -1 : 1) * (exp ? 1024 + fraction : fraction) * 2 ** ((exp || 1) - 25)
  })
}

export async function loadEngine(manifest: Manifest) {
  const store = await assetStore()
  const { instance } = await WebAssembly.instantiate(await store.read(manifest.wasm))
  const kernel = instance.exports as unknown as Kernel
  const d: Index = JSON.parse(new TextDecoder().decode(await store.read(manifest.index)))
  const r = d.ranking
  if (d.count !== 114772 || d.dim !== 256 || r.pool !== 400) throw new Error('Incompatible rhyme index')
  const buffer = kernel.memory.buffer
  const packed = new Uint16Array(buffer, kernel.address(0), d.count * d.dim)
  const query = new Float32Array(buffer, kernel.address(1), d.dim)
  const scores = new Float64Array(buffer, kernel.address(2), d.count)
  new Uint8Array(buffer, kernel.address(3), d.count).set(Uint8Array.from(d.common, Number))
  new Uint8Array(buffer, kernel.address(4), d.count).set(d.syllables.slice(0, d.count))
  const order = new Uint32Array(buffer, kernel.address(5), r.pool)
  const extra = new Float32Array(await store.read(manifest.extra))
  if (extra.length !== (d.phons.length - d.count) * d.dim) throw new Error('Incomplete rhyme queries')
  let offset = 0
  for (const chunk of manifest.chunks) {
    const rows = new Uint16Array(await store.read(chunk))
    packed.set(rows, offset)
    offset += rows.length
  }
  if (offset !== packed.length) throw new Error('Incomplete rhyme vectors')
  void store.prune(manifest).catch(() => {})
  const half = halfTable()
  function unpack(i: number, target: Float32Array) {
    for (let j = 0; j < d.dim; j++) target[j] = half[packed[i * d.dim + j]]
    return target
  }

  // Incremental maximal marginal relevance. Each iteration only needs the
  // similarity to the last selection, since the earlier maximum is retained.
  function diverse(pool: number[], k: number) {
    const chosen: number[] = []
    const counts = new Map<number, number>()
    const redundancy = new Float64Array(pool.length).fill(-Infinity)
    const vectors = pool.map(i => unpack(i, new Float32Array(d.dim)))
    let last: Float32Array | undefined
    while (chosen.length < k) {
      let best = -Infinity, pos = -1
      for (let j = 0; j < pool.length; j++) {
        const i = pool[j]
        if (i < 0 || (counts.get(d.rhyme[i]) ?? 0) >= r.maxPerRhyme) continue
        if (last) {
          let dot = 0
          for (let n = 0; n < d.dim; n++) dot += last[n] * vectors[j][n]
          redundancy[j] = Math.max(redundancy[j], dot)
        }
        const value = r.mmrLambda * scores[i] - (1 - r.mmrLambda) * (last ? redundancy[j] : 0)
        if (value > best) { best = value; pos = j }
      }
      if (pos < 0) break
      const i = pool[pos], key = d.rhyme[i]
      chosen.push(i)
      last = vectors[pos]
      counts.set(key, (counts.get(key) ?? 0) + 1)
      pool[pos] = -1
    }
    return chosen
  }

  return (word: string, mode: RhymeMode, k: number): RhymeSuggestion[] | null => {
    if (!Object.hasOwn(d.lookup, word)) return null
    const q = d.lookup[word]
    if (q < d.count) unpack(q, query)
    else query.set(extra.subarray((q - d.count) * d.dim, (q - d.count + 1) * d.dim))
    kernel.scan(d.syllables[q], r.commonBonus, r.syllablePenalty)
    kernel.selectTop()
    const seen = new Set<string>(), pool: number[] = []
    const qp = bare(d.phons[q]), qw = letters(word)
    for (const i of order) {
      const candidate = d.words[i].toLowerCase()
      if (seen.has(candidate)) continue
      seen.add(candidate)
      const cp = bare(d.phons[i]), cw = letters(candidate)
      if (cp === qp || d.inflections.some(s => cp === qp + s || qp === cp + s)) continue
      if (qw.length >= 3 && cw.length >= 3 && (qw.includes(cw) || cw.includes(qw))) continue
      if (mode !== 'all' && (mode === 'perfect') !== (d.rhyme[i] === d.rhyme[q])) continue
      pool.push(i)
    }
    const chosen = mode === 'perfect' ? pool.slice(0, k) : diverse(pool, k)
    return chosen.map(i => ({
      word: d.words[i], phon: d.phons[i],
      kind: d.rhyme[i] === d.rhyme[q] ? 'perfect' : d.near[i] === d.near[q] ? 'near'
        : d.vowel[i] === d.vowel[q] ? 'assonance' : 'slant',
    }))
  }
}
