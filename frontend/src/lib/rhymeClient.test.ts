import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const instances: FakeWorker[] = []
class FakeWorker {
  constructor() { instances.push(this) }
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage!: (event: { data: unknown }) => void
  reply(data: unknown) { this.onmessage({ data }) }
}

beforeEach(() => {
  vi.resetModules()
  instances.length = 0
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('navigator', {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('cancels an unmounted editor and skips speculative downloads with Data Saver', async () => {
  const { scheduleWebRhymes } = await import('./rhymeClient')
  scheduleWebRhymes()?.()
  vi.stubGlobal('navigator', { connection: { saveData: true } })
  scheduleWebRhymes()
  vi.advanceTimersByTime(5000)
  expect(instances).toHaveLength(0)
})

test('idle warmup and concurrent searches share one worker and wait for its ready signal', async () => {
  const { scheduleWebRhymes, webRhymes } = await import('./rhymeClient')
  scheduleWebRhymes()
  expect(instances).toHaveLength(0)
  vi.advanceTimersByTime(1000)
  expect(instances).toHaveLength(1)
  const first = webRhymes()!.search('dreams', 'perfect', 60)
  const second = webRhymes()!.search('unknown', 'near', 20)
  const worker = instances[0]
  expect(worker.postMessage).not.toHaveBeenCalled()
  worker.reply({ ready: true })
  await Promise.resolve()
  expect(worker.postMessage).toHaveBeenCalledWith({ id: 1, word: 'dreams', mode: 'perfect', k: 60 })
  worker.reply({ id: 2, results: null })
  worker.reply({ id: 1, results: [{ word: 'seems', kind: 'perfect' }] })
  expect(await first).toEqual([{ word: 'seems', kind: 'perfect' }])
  expect(await second).toBeNull()
  expect(instances).toHaveLength(1)
})

test('failed startup allows fallback and retries after cooldown', async () => {
  const { webRhymes } = await import('./rhymeClient')
  const loading = webRhymes()!.ready
  instances[0].reply({ failed: true })
  await expect(loading).rejects.toThrow()
  expect(instances[0].terminate).toHaveBeenCalled()
  expect(webRhymes()).toBeUndefined()
  vi.advanceTimersByTime(15001)
  webRhymes()
  expect(instances).toHaveLength(2)
  instances[1].reply({ ready: true })
})
