import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const platform = vi.hoisted(() => ({
  isIOS: false,
  rhymeBridge: { find: vi.fn(), warmUp: vi.fn(() => Promise.resolve()) },
}))
vi.mock('../native/platform', () => platform)

const words = ['fight', 'light', 'mike', 'snide']
const shard = { night: { p: [0, 1], n: [2 * 4 + 1, 3 * 4 + 2] } }

async function load() {
  vi.resetModules()
  return import('./rhymes')
}

beforeEach(() => {
  platform.isIOS = false
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/rhymes/words.json') return new Response(JSON.stringify(words))
    if (path === '/rhymes/ni.json') return new Response(JSON.stringify(shard))
    return new Response('missing', { status: 404 })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('word helpers', () => {
  test('normalizes punctuation and case', async () => {
    const { normalizeWord, lastWord, shardKey } = await load()
    expect(normalizeWord('Night,')).toBe('night')
    expect(normalizeWord('“Love”')).toBe('love')
    expect(normalizeWord("'cause")).toBe("'cause")
    expect(normalizeWord("dreamin'")).toBe('dreamin')
    expect(lastWord('Dancing through the night!')).toBe('night')
    expect(lastWord('...')).toBe('')
    expect(shardKey("'bout")).toBe('bo')
    expect(shardKey('a')).toBe('a_')
  })
})

describe('website', () => {
  test('expands precomputed shards into words and kinds', async () => {
    const { findRhymes } = await load()
    expect(await findRhymes('Night', 'perfect')).toEqual([
      { word: 'fight', kind: 'perfect' },
      { word: 'light', kind: 'perfect' },
    ])
    expect(await findRhymes('night', 'near')).toEqual([
      { word: 'mike', kind: 'near' },
      { word: 'snide', kind: 'assonance' },
    ])
    expect((await findRhymes('night', 'all')).map((r) => r.word)).toEqual(['fight', 'mike', 'light', 'snide'])
    // shard and word list are fetched once
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('reports words missing from the dictionary', async () => {
    const { findRhymes, RhymeNotFound } = await load()
    await expect(findRhymes('nixxle')).rejects.toBeInstanceOf(RhymeNotFound)
    await expect(findRhymes('zzzz')).rejects.toBeInstanceOf(RhymeNotFound)
    expect(await findRhymes('  ')).toEqual([])
  })
})

describe('iOS', () => {
  test('uses the on-device model', async () => {
    platform.isIOS = true
    platform.rhymeBridge.find.mockResolvedValue({ results: [{ word: 'shove', kind: 'perfect', phon: 'ˈʃəv', score: 0.98 }] })
    const { findRhymes } = await load()
    expect(await findRhymes('Love', 'perfect', 5)).toEqual([{ word: 'shove', kind: 'perfect', phon: 'ˈʃəv', score: 0.98 }])
    expect(platform.rhymeBridge.find).toHaveBeenCalledWith({ word: 'love', mode: 'perfect', k: 5 })
    expect(fetch).not.toHaveBeenCalled()
  })

  test('maps NOT_FOUND to RhymeNotFound', async () => {
    platform.isIOS = true
    platform.rhymeBridge.find.mockRejectedValue(Object.assign(new Error('nope'), { code: 'NOT_FOUND' }))
    const { findRhymes, RhymeNotFound } = await load()
    await expect(findRhymes('blorp')).rejects.toBeInstanceOf(RhymeNotFound)
  })
})
