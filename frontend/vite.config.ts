import { cpSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { rhymeAssets } from './rhymeAssets.ts'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const rhymesData = fileURLToPath(new URL('./rhymes-data', import.meta.url))

/** Precomputed rhyme lists (ml/phonetic-embeddings/export_mobile.py) served at /rhymes/ on the
 *  website. The iOS app runs the model on the device instead, so its bundle leaves them out. */
function rhymeData(): Plugin {
  let outDir = 'dist'
  let skip = false
  return {
    name: 'rhyme-data',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
      skip = config.mode === 'ios'
    },
    configureServer(server) {
      server.middlewares.use('/rhymes', (req, res, next) => {
        const file = join(rhymesData, (req.url ?? '').split('?')[0].replace(/[^a-z_.]/g, ''))
        if (!file.endsWith('.json') || !existsSync(file)) return next()
        res.setHeader('Content-Type', 'application/json')
        res.end(readFileSync(file))
      })
    },
    closeBundle() {
      if (!skip && existsSync(rhymesData)) {
        cpSync(rhymesData, join(outDir, 'rhymes'), { recursive: true, filter: (src) => !src.endsWith('.md') })
      }
    },
  }
}

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), rhymeData(), mode !== 'ios' && mode !== 'test' && rhymeAssets()],
  resolve: {
    alias: command === 'build' && mode !== 'ios' ? [{
      find: /^\.\.\/native\/workspace$/,
      replacement: fileURLToPath(new URL('./src/native/workspace.web.ts', import.meta.url)),
    }] : [],
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
}))
