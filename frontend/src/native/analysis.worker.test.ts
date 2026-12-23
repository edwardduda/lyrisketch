import { afterEach, expect, test, vi } from 'vitest'
import type { AnalysisContext } from '../../cloudflare/analysis'
import type { PreviewReply } from '../lib/liveAnalysis'

afterEach(() => vi.unstubAllGlobals())

test('local worker reuses unchanged sections, applies saved corrections and handles limits', async () => {
  let handle!: (event: { data: { id: number; context: AnalysisContext } }) => void
  const postMessage = vi.fn<(reply: PreviewReply) => void>()
  vi.stubGlobal('self', { addEventListener: (_: string, listener: typeof handle) => { handle = listener }, postMessage })
  await import('./analysis.worker')
  const content = '[Verse]\nHello sky\nSay goodbye\n[Chorus]\nKeep the light'
  const context: AnalysisContext = {
    draft: { id: 1, content, profiles: [], overrides: [], is_scaffold: false },
    scaffold: { id: 2, content, profiles: [], overrides: [], is_scaffold: true },
  }
  function run() {
    handle({ data: { id: 1, context } })
    return postMessage.mock.lastCall![0]
  }
  const first = run()
  expect(first.result.lines[0].comparison?.reference_text).toBe('Hello sky')
  expect(first.reference?.lines[1].profile).toBeTruthy()
  context.draft.content = content.replace('sky', 'night')
  context.draft.overrides.push({ align_key: 'verse#1/1', group_label: 'C', rhyme_type: 'slant' })
  const second = run()
  expect(second.result.lines[0].profile?.text).toBe('Hello night')
  expect(second.result.lines[1].rhyme).toMatchObject({ overridden: true, group: 'C' })
  expect(second.result.lines[2].profile).toBe(first.result.lines[2].profile)
  expect(second.result.lines[2].rhyme).toBe(first.result.lines[2].rhyme)
  context.draft.overrides = []
  expect(run().result.lines[1].rhyme?.overridden).toBe(false)
  context.draft.content = 'a\n'.repeat(501)
  expect(run()).toMatchObject({ limit: true, error: expect.stringContaining('500') })
  context.draft.content = ('one '.repeat(100) + '\n').repeat(41)
  expect(run()).toMatchObject({ limit: true, error: expect.stringContaining('4,000') })
})
