import { afterEach, expect, test, vi } from 'vitest'
import { assetStore } from './rhymeAssets'

const asset = { path: '/rhyme-model/test.bin', size: 3, hash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }

afterEach(() => vi.unstubAllGlobals())

test('repairs corrupt cached data and serves subsequent loads offline', async () => {
  let cached = new Response('bad')
  const cache = {
    match: async () => cached.clone(),
    put: async (_: string, response: Response) => { cached = response },
    delete: vi.fn(async () => true),
  }
  vi.stubGlobal('caches', { open: async () => cache })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('abc')))
  const store = await assetStore()
  expect(new TextDecoder().decode(await store.read(asset))).toBe('abc')
  expect(cache.delete).toHaveBeenCalledWith(asset.path)
  expect(new TextDecoder().decode(await (await assetStore()).read(asset))).toBe('abc')
  expect(fetch).toHaveBeenCalledOnce()
})

test('works without storage, but rejects a missing asset served as the app shell', async () => {
  vi.stubGlobal('caches', { open: async () => { throw new Error('storage disabled') } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('abc')).mockResolvedValueOnce(new Response('<html>')))
  const store = await assetStore()
  expect((await store.read(asset)).byteLength).toBe(3)
  await expect(store.read(asset)).rejects.toThrow('Invalid rhyme model asset')
})
