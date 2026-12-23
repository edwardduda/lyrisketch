export type Asset = { path: string; hash: string; size: number }
export type Manifest = { wasm: Asset; index: Asset; extra: Asset; chunks: Asset[] }
const CACHE = 'lyrisketch-rhymes-v1'

async function valid(response: Response, asset: Asset) {
  if (!response.ok) return
  const data = await response.arrayBuffer()
  if (data.byteLength !== asset.size) return
  if (globalThis.crypto?.subtle) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== asset.hash) return
  }
  return data
}

// Cache failure (private browsing, quota, eviction) must not prevent online use.
export async function assetStore() {
  let cache: Cache | undefined
  try { cache = await caches.open(CACHE) } catch { /* use HTTP cache */ }
  return {
    async read(asset: Asset) {
      const hit = await cache?.match(asset.path).catch(() => undefined)
      if (hit) {
        const data = await valid(hit, asset).catch(() => undefined)
        if (data) return data
        await cache?.delete(asset.path).catch(() => {})
      }
      const response = await fetch(asset.path, {
        priority: 'low', cache: hit ? 'reload' : 'default', signal: AbortSignal.timeout(90000),
      })
      const data = await valid(response, asset)
      if (!data) throw new Error('Invalid rhyme model asset')
      if (cache) await cache.put(asset.path, new Response(data)).catch(() => {})
      return data
    },
    async prune(manifest: Manifest) {
      if (!cache) return
      const keep = new Set([manifest.wasm, manifest.index, manifest.extra, ...manifest.chunks].map(a => a.path))
      for (const request of await cache.keys()) {
        if (!keep.has(new URL(request.url).pathname)) await cache.delete(request)
      }
    },
  }
}
