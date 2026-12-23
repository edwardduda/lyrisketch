import type { RhymeKind, RhymeMode, RhymeSuggestion } from '../api/types'
import { webRhymes } from './rhymeClient'
import { isIOS, rhymeBridge } from '../native/platform'

// Web uses FP16 SIMD in a dedicated worker. Keep the old lists for browsers
// that cannot run the kernel or complete the download.
export class RhymeNotFound extends Error {
  constructor(word: string) {
    super(`“${word}” isn’t in the rhyme dictionary.`)
  }
}

const KINDS: RhymeKind[] = ['perfect', 'near', 'assonance', 'slant']

/** Lowercase with outer punctuation removed ("Night," -> "night"). A leading apostrophe stays
 *  because the dictionary has words like 'bout and 'cause. */
export function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/[‘’]/g, "'").replace(/^[^a-z']+|[^a-z']+$/g, '').replace(/'+$/, '')
}

/** Last word of a lyric line, for prefilling the search box. */
export function lastWord(line: string): string {
  const words = line.split(/\s+/).map(normalizeWord).filter((w) => /[a-z]/.test(w))
  return words.at(-1) ?? ''
}

export function shardKey(word: string): string {
  const letters = word.replace(/[^a-z]/g, '')
  return (letters.slice(0, 2) || '_').padEnd(2, '_')
}

type Shard = Record<string, { p: number[]; n: number[] }>
const shards = new Map<string, Promise<Shard>>()
let words: Promise<string[]> | null = null

async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`Couldn't load rhyme data (${res.status}).`)
  return res.json() as Promise<T>
}

function cached<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let entry = map.get(key)
  if (!entry) {
    entry = load()
    entry.catch(() => map.delete(key))
    map.set(key, entry)
  }
  return entry
}

async function findPrecomputed(word: string, mode: RhymeMode, k: number): Promise<RhymeSuggestion[]> {
  const key = shardKey(word)
  // shards only exist for letter pairs that start a dictionary word
  const shard = await cached(shards, key, () => getJSON<Shard>(`/rhymes/${key}.json`).catch((): Shard => ({})))
  const entry = shard[word]
  if (!entry) throw new RhymeNotFound(word)
  if (!words) {
    words = getJSON<string[]>('/rhymes/words.json')
    words.catch(() => (words = null))
  }
  const list = await words
  const perfect = entry.p.map((i): RhymeSuggestion => ({ word: list[i], kind: 'perfect' }))
  const near = entry.n.map((v): RhymeSuggestion => ({ word: list[v >> 2], kind: KINDS[v & 3] }))
  const results = mode === 'perfect' ? perfect : mode === 'near' ? near : interleave(perfect, near)
  return results.slice(0, k)
}

/** The website has no 'all' list of its own; alternate perfect and near so both show up. */
function interleave(a: RhymeSuggestion[], b: RhymeSuggestion[]): RhymeSuggestion[] {
  const out: RhymeSuggestion[] = []
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.push(a[i])
    if (b[i]) out.push(b[i])
  }
  return out
}

export async function findRhymes(input: string, mode: RhymeMode = 'perfect', k = 20): Promise<RhymeSuggestion[]> {
  const word = normalizeWord(input)
  if (!word) return []
  if (!isIOS) {
    const engine = webRhymes()
    if (engine) {
      let results
      try {
        results = await engine.search(word, mode, k)
      } catch {
        return findPrecomputed(word, mode, k)
      }
      if (!results) throw new RhymeNotFound(word)
      return results
    }
    return findPrecomputed(word, mode, k)
  }
  try {
    const { results } = await rhymeBridge.find({ word, mode, k })
    return results
  } catch (e) {
    if ((e as { code?: string }).code === 'NOT_FOUND') throw new RhymeNotFound(word)
    throw e
  }
}

/** Load the on-device model ahead of the first search. */
export function warmUpRhymes(): void {
  if (isIOS) rhymeBridge.warmUp().catch(() => {})
  else void webRhymes()?.ready.catch(() => {})
}
