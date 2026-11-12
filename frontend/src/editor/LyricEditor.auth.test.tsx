// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../api/client'
import { setApiSession } from '../auth/session'
import { editorBridge, resetWorkspace, useUI } from '../store'
import { LyricEditor } from './LyricEditor'
import type { Draft } from '../api/types'

const mock = vi.hoisted(() => ({ text: '', update: () => {} }))
vi.mock('@tiptap/react', () => {
  const editor = {
    isDestroyed: false,
    state: { doc: { forEach: (fn: (node: { textContent: string }) => void) => fn({ textContent: mock.text }) }, tr: { setMeta: () => ({}) } },
    view: { dispatch: () => {} },
  }
  return { EditorContent: () => null, useEditor: (options: { onUpdate: (event: unknown) => void }) => { mock.update = () => options.onUpdate({ editor }); return editor } }
})
vi.mock('../api/hooks', async importOriginal => ({ ...await importOriginal<typeof import('../api/hooks')>(), useAnalysis: () => ({ data: undefined }) }))
vi.mock('../lib/useAnalysisActions', () => ({ useAnalysisActions: () => ({ run: () => {} }) }))

const draft: Draft = { id: 1, song_id: 2, name: 'Draft', ordinal: 0, is_scaffold: true, content: '', updated_at: '2026-10-21T00:00:00Z' }
const session = (id: string) => ({ access_token: id, user: { id } }) as Session
function mount() {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return Object.assign(render(<QueryClientProvider client={cache}><LyricEditor draft={draft} /></QueryClientProvider>), { cache })
}
function type(text: string) { act(() => { mock.text = text; mock.update() }) }
beforeEach(() => { vi.useFakeTimers(); resetWorkspace(); useUI.setState({ songId: draft.song_id, draftId: draft.id }); setApiSession(session('alice')) })
afterEach(() => { setApiSession(null); cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

test('text typed during an in-flight autosave is drained after the first save', async () => {
  let complete!: (value: Draft) => void
  const save = vi.spyOn(api, 'saveDraft').mockImplementationOnce(() => new Promise(done => { complete = done })).mockResolvedValue({ ...draft, content: 'second' })
  mount()
  type('first')
  await act(async () => { await vi.advanceTimersByTimeAsync(700) })
  type('second')
  await act(async () => { await vi.advanceTimersByTimeAsync(700) })
  expect(save).toHaveBeenCalledTimes(1)
  await act(async () => complete({ ...draft, content: 'first' }))
  expect(save).toHaveBeenCalledTimes(2)
  expect(save.mock.calls[1]).toEqual([1, { content: 'second' }])
  expect(useUI.getState().saveStatus).toBe('saved')
})

test('explicit flush waits for pending saves, and a failed flush can be retried', async () => {
  const save = vi.spyOn(api, 'saveDraft').mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({ ...draft, content: 'keep this' })
  mount()
  type('keep this')
  await act(async () => { await expect(editorBridge.flush()).rejects.toThrow(/could not be saved/) })
  expect(useUI.getState().saveStatus).toBe('error')
  await act(async () => { await editorBridge.flush() })
  expect(save).toHaveBeenCalledTimes(2)
  expect(useUI.getState().saveStatus).toBe('saved')
})

test('account switches prevent delayed autosave and unmount writes', async () => {
  const save = vi.spyOn(api, 'saveDraft').mockResolvedValue(draft)
  const view = mount()
  type('private to alice')
  setApiSession(session('bob'))
  resetWorkspace()
  view.unmount()
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(save).not.toHaveBeenCalled()
  expect(useUI.getState().saveStatus).toBe('saved')
})

test('late save completion cannot update the next account’s save status', async () => {
  let complete!: (value: Draft) => void
  vi.spyOn(api, 'saveDraft').mockImplementation(() => new Promise(done => { complete = done }))
  mount()
  type('private to alice')
  await act(async () => { await vi.advanceTimersByTimeAsync(700) })
  setApiSession(session('bob'))
  resetWorkspace()
  useUI.setState({ saveStatus: 'dirty' })
  await act(async () => complete({ ...draft, content: 'private to alice' }))
  expect(useUI.getState().saveStatus).toBe('dirty')
})

test('late save completion updates its cache but not another draft’s status', async () => {
  let complete!: (value: Draft) => void
  vi.spyOn(api, 'saveDraft').mockImplementation(() => new Promise(done => { complete = done }))
  const view = mount()
  type('save the old draft')
  await act(async () => { await vi.advanceTimersByTimeAsync(700) })
  act(() => useUI.setState({ songId: 9, draftId: 10, saveStatus: 'dirty', savedAt: 'new timestamp' }))
  view.unmount()
  await act(async () => complete({ ...draft, content: 'save the old draft' }))
  expect(useUI.getState().saveStatus).toBe('dirty')
  expect(useUI.getState().savedAt).toBe('new timestamp')
  expect(view.cache.getQueryData(['draft', draft.id])).toMatchObject({ content: 'save the old draft' })
})
