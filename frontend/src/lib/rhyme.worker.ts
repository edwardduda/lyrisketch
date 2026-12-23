import { loadEngine } from './rhymeEngine'
import type { Manifest } from './rhymeAssets'
import type { RhymeMode } from '../api/types'

declare const __RHYME_ASSETS__: Manifest
type Request = { id: number; word: string; mode: RhymeMode; k: number }

loadEngine(__RHYME_ASSETS__).then(find => {
  self.onmessage = ({ data }: MessageEvent<Request>) => {
    const { id, word, mode, k } = data
    self.postMessage({ id, results: find(word, mode, k) })
  }
  self.postMessage({ ready: true })
}).catch(() => self.postMessage({ failed: true }))
