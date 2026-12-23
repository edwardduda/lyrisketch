import type { RhymeMode, RhymeSuggestion } from '../api/types'

type Result = RhymeSuggestion[] | null
type Reply = { ready: true } | { failed: true } | { id: number; results: Result }
let active: ReturnType<typeof connect> | undefined
let retryAfter = 0

function connect() {
  const worker = new Worker(new URL('./rhyme.worker.ts', import.meta.url), { type: 'module' })
  let sequence = 0
  const pending = new Map<number, { resolve: (value: Result) => void; reject: (error: Error) => void }>()
  let start!: () => void
  let abort!: (reason: Error) => void
  const ready = new Promise<void>((resolve, reject) => { start = resolve; abort = reject })
  const timer = setTimeout(fail, 180000)
  function fail() {
    if (active?.worker !== worker) return
    clearTimeout(timer)
    worker.terminate()
    active = undefined
    retryAfter = Date.now() + 15000
    const error = new Error('Could not load local rhyme engine')
    abort(error)
    for (const job of pending.values()) job.reject(error)
    pending.clear()
  }
  worker.onerror = worker.onmessageerror = fail
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    if ('failed' in data) return fail()
    if ('ready' in data) {
      clearTimeout(timer)
      return start()
    }
    pending.get(data.id)?.resolve(data.results)
    pending.delete(data.id)
  }
  return {
    worker, ready,
    async search(word: string, mode: RhymeMode, k: number) {
      await ready
      if (active?.worker !== worker) throw new Error('Rhyme engine stopped')
      return new Promise<Result>((resolve, reject) => {
        const id = ++sequence
        pending.set(id, { resolve, reject })
        worker.postMessage({ id, word, mode, k })
      })
    },
  }
}

export function webRhymes() {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined' || Date.now() < retryAfter) return
  try { return active ??= connect() } catch { retryAfter = Date.now() + 15000 }
}

/** Run only after a real editor mount. Data Saver users opt in by opening Rhymes. */
export function scheduleWebRhymes() {
  if (typeof Worker === 'undefined' || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return
  const warm = () => { void webRhymes()?.ready.catch(() => {}) }
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(warm, { timeout: 4000 })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(warm, 1000)
  return () => window.clearTimeout(id)
}
