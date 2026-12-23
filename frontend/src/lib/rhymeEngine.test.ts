import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { loadEngine } from './rhymeEngine'

afterEach(() => vi.unstubAllGlobals())

test('the shipped FP16 kernel ranks dictionary words, aliases and query-only pronunciations', async () => {
  const files = new Map<string, Buffer>()
  function file(path: string) {
    const bytes = readFileSync(path)
    files.set(path, bytes)
    return { path, hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
  }
  const manifest = {
    wasm: file('rhyme-model/search.wasm'),
    index: file('rhyme-model/index.json'),
    extra: file('rhyme-model/extra.bin'),
    chunks: [file('ios/App/App/Rhymes/rhyme-vectors.bin')],
  }
  vi.stubGlobal('fetch', async (path: string) => new Response(new Uint8Array(files.get(path)!)))
  const find = await loadEngine(manifest)
  expect(find('dreams', 'perfect', 20)?.map(r => r.word)).toContain('teems')
  expect(find('aarti', 'near', 20)?.length).toBeGreaterThan(0)
  expect(find("don't", 'near', 60)?.every(r => r.kind !== 'perfect')).toBe(true)
  expect(find('night', 'all', 20)).toEqual(find('night', 'all', 60)?.slice(0, 20))
  expect(find('nixxle', 'perfect', 20)).toBeNull()
  expect(find('__proto__', 'perfect', 20)).toBeNull()
}, 15000)
