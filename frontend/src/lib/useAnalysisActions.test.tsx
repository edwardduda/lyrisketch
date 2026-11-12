// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api/client'
import { editorBridge, resetWorkspace, useUI } from '../store'
import { useAnalysisActions } from './useAnalysisActions'

afterEach(() => { cleanup(); resetWorkspace(); vi.restoreAllMocks() })

test('analysis captures its editor, target and selection before a navigation during save', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  useUI.setState({ songId: 1, draftId: 10, selectedLines: [1] })
  let finishSave!: () => void
  const oldFlush = vi.fn(() => new Promise<void>(resolve => { finishSave = resolve }))
  const newFlush = vi.fn(async () => {})
  editorBridge.flush = oldFlush
  editorBridge.getText = () => '[Verse]\nOriginal words'
  const analysis = { lines: [], sections: [], is_scaffold: false, has_scaffold: true }
  vi.spyOn(api, 'analyze').mockResolvedValue(analysis)
  const { result } = renderHook(useAnalysisActions, { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={cache}>{children}</QueryClientProvider> })
  act(() => result.current.run('analyze', 'selection'))
  act(() => {
    useUI.setState({ songId: 2, draftId: 20, selectedLines: [5] })
    editorBridge.flush = newFlush
    editorBridge.getText = () => 'Different lyrics'
  })
  await waitFor(() => expect(oldFlush).toHaveBeenCalled())
  expect(api.analyze).not.toHaveBeenCalled()
  await act(async () => finishSave())
  await waitFor(() => expect(cache.getQueryData(['analysis', 10])).toEqual(analysis))
  expect(api.analyze).toHaveBeenCalledWith({ draft_id: 10, line_numbers: [1] })
  expect(newFlush).not.toHaveBeenCalled()
  expect(cache.getQueryData(['analysis', 20])).toBeUndefined()
  expect(result.current.summary).toBeNull()
  expect(result.current.pending).toBeUndefined()
  cache.clear()
})
