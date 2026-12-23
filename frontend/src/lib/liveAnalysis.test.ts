import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { liveAnalysis } from './liveAnalysis'
import type { AnalysisIssue } from './liveAnalysis'

const context = (content: string) => ({
  draft: { id: 1, content, is_scaffold: true, profiles: [], overrides: [] }, scaffold: null,
})
const sent = vi.fn()
class FakeWorker {
  terminate = vi.fn()
  postMessage = (job: { id: number }) => sent(this, job)
  onmessage!: (event: { data: unknown }) => void
}

function setup() {
  const publish = vi.fn()
  const report = vi.fn<(issue: AnalysisIssue | null) => void>()
  const runner = liveAnalysis(publish, report)
  const reply = (index: number, error?: string, limit = false) => {
    const [worker, job] = sent.mock.calls[index]
    worker.onmessage({ data: { id: job.id, result: {}, error, limit } })
  }
  runner.schedule(context('First'))
  vi.advanceTimersByTime(0)
  return { runner, publish, report, reply }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
  sent.mockClear()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

test('a burst of edits retains only the latest request and ignores obsolete replies', () => {
  const { runner, publish, reply } = setup()
  runner.schedule(context('Second'), 1000)
  vi.advanceTimersByTime(800)
  runner.schedule(context('Third'), 1000)
  vi.advanceTimersByTime(999)
  reply(0)
  expect(publish).not.toHaveBeenCalled()
  expect(sent).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  expect(sent.mock.calls[1][1].context.draft.content).toBe('Third')
  reply(1)
  expect(publish).toHaveBeenCalledOnce()
  runner.dispose()
})

test('a slow analysis cannot queue multiple edits or publish after disposal', () => {
  const { runner, publish, reply } = setup()
  runner.schedule(context('New'))
  vi.advanceTimersByTime(1000)
  expect(sent).toHaveBeenCalledOnce()
  reply(0)
  expect(sent).toHaveBeenCalledTimes(2)
  runner.dispose()
  reply(1)
  expect(publish).not.toHaveBeenCalled()
  expect(sent.mock.calls[0][0].terminate).toHaveBeenCalledOnce()
})

test('one automatic retry precedes manual recovery and clears the failure', () => {
  const { runner, publish, report, reply } = setup()
  reply(0, 'Unavailable')
  const reference = { ...context('Reference').draft, id: 2 }
  runner.schedule({ ...context('First'), scaffold: reference })
  vi.advanceTimersByTime(500)
  expect(sent.mock.calls[1][1].context.scaffold).toEqual(reference)
  reply(1, 'Still unavailable')
  vi.advanceTimersByTime(30000)
  expect(sent).toHaveBeenCalledTimes(2)
  report.mock.lastCall?.[0]?.retry?.()
  vi.advanceTimersByTime(0)
  reply(2)
  expect(publish).toHaveBeenCalledOnce()
  expect(report).toHaveBeenLastCalledWith(null)
  runner.dispose()
})

test('size limits explain the problem without a retry loop', () => {
  const { runner, report, reply } = setup()
  reply(0, 'Too long', true)
  vi.advanceTimersByTime(30000)
  expect(sent).toHaveBeenCalledOnce()
  expect(report.mock.lastCall?.[0]).toEqual({ message: 'Too long', retry: undefined })
  runner.dispose()
})
