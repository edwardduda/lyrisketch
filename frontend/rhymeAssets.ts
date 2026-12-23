import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)))

// The web and native apps share the same Git LFS vector file. Split only for
// serving, keeping each asset below Cloudflare's 25 MiB limit.
export function rhymeAssets(): Plugin {
  const vectors = read('./ios/App/App/Rhymes/rhyme-vectors.bin')
  const index = read('./rhyme-model/index.json')
  const metadata = JSON.parse(index.toString())
  if (digest(vectors) !== metadata.vectorsHash) {
    throw new Error('Rhyme vectors missing or out of date. Pull Git LFS files or rerun export_browser.py.')
  }
  const assets = new Map<string, Buffer>()
  function asset(name: string, data: Buffer) {
    const hash = digest(data)
    const path = '/rhyme-model/' + hash + '-' + name
    assets.set(path, data)
    return { path, hash, size: data.length }
  }
  const chunks = []
  const chunkSize = 20 * 1024 * 1024
  for (let pos = 0; pos < vectors.length; pos += chunkSize) {
    chunks.push(asset('vectors.bin', vectors.subarray(pos, pos + chunkSize)))
  }
  const manifest = {
    wasm: asset('search.wasm', read('./rhyme-model/search.wasm')),
    index: asset('index.json', index),
    extra: asset('extra.bin', read('./rhyme-model/extra.bin')),
    chunks,
  }
  return {
    name: 'rhyme-model',
    config: () => ({ define: { __RHYME_ASSETS__: JSON.stringify(manifest) } }),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const data = assets.get(req.url ?? '')
        if (!data) return next()
        res.setHeader('Content-Type', 'application/octet-stream')
        res.end(data)
      })
    },
    generateBundle() {
      for (const [path, source] of assets) {
        this.emitFile({ type: 'asset', fileName: path.slice(1), source })
      }
    },
  }
}
