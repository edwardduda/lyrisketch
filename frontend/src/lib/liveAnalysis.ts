import type { AnalysisContext } from '../../cloudflare/analysis'
import type { DraftAnalysis } from '../api/types'

export interface PreviewReply {
  id: number
  result: DraftAnalysis
  reference?: DraftAnalysis
  error?: string
  limit?: boolean
}

export interface AnalysisIssue { message: string; retry?: () => void }

// One worker per open editor. Never send profiles, save requests or sync jobs to the server.
export function liveAnalysis(publish: (reply: PreviewReply) => void, report: (issue: AnalysisIssue | null) => void) {
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout>
  let watchdog: ReturnType<typeof setTimeout>
  let generation = 0
  let busy = false
  let ready = false
  let retried = false
  let recovering = false
  let latest: AnalysisContext | undefined

  function stop() {
    clearTimeout(watchdog)
    worker?.terminate()
    worker = undefined
    busy = false
  }

  function fail(id: number, message: string, limit = false) {
    stop()
    if (id !== generation) return start()
    if (!limit && !retried) {
      retried = true
      ready = true
      recovering = true
      timer = setTimeout(() => { recovering = false; start() }, 500)
    } else {
      report({ message, retry: limit ? undefined : () => {
        if (latest && id === generation) schedule(latest)
      } })
    }
  }

  function start() {
    if (!latest || !ready || busy) return
    const id = generation
    ready = false
    busy = true
    try {
      worker ??= new Worker(new URL('../native/analysis.worker.ts', import.meta.url), { type: 'module' })
      const current = worker
      current.onmessage = ({ data }: MessageEvent<PreviewReply>) => {
        if (current !== worker || data.id !== id) return
        clearTimeout(watchdog)
        busy = false
        if (id !== generation) return start()
        if (data.error) return fail(id, data.error, data.limit)
        publish(data)
      }
      current.onerror = current.onmessageerror = () => {
        if (current === worker) fail(id, 'Could not load the local analyzer.')
      }
      watchdog = setTimeout(() => fail(id, 'Analysis took too long.'), 20000)
      current.postMessage({ id, context: latest })
    } catch {
      fail(id, 'Could not start analysis.')
    }
  }

  function schedule(context: AnalysisContext, delay = 0) {
    // A scaffold or saved corrections can arrive while startup is being retried.
    // Use those inputs for the pending retry without resetting its budget.
    if (recovering && latest?.draft.content === context.draft.content) {
      latest = context
      return
    }
    recovering = false
    generation++
    latest = context
    ready = retried = false
    report(null)
    clearTimeout(timer)
    timer = setTimeout(() => { ready = true; start() }, delay)
  }

  return { schedule, dispose() {
    generation++
    latest = undefined
    clearTimeout(timer)
    stop()
  } }
}
