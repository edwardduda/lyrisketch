// @vitest-environment jsdom
import { act, cleanup, render, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Editor } from '@tiptap/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api/client'
import { resetWorkspace, useUI } from '../store'
import { LyricEditor } from './LyricEditor'
import type { Draft } from '../api/types'

let editor: Editor | null = null
vi.mock('@tiptap/react', async original => {
  const real = await original<typeof import('@tiptap/react')>()
  return { ...real, useEditor: (...args: Parameters<typeof real.useEditor>) => { editor = real.useEditor(...args); return editor } }
})
vi.mock('../api/hooks', async original => ({ ...await original<typeof import('../api/hooks')>(), useAnalysis: () => ({ data: undefined }) }))
vi.mock('../lib/useAnalysisActions', () => ({ useAnalysisActions: () => ({ run: () => {} }) }))
const draft: Draft = { id: 1, song_id: 2, name: 'Draft', ordinal: 0, is_scaffold: false, content: 'Alpha beta\nGamma delta\n\nLast line', updated_at: '2026-10-21T00:00:00Z' }
afterEach(() => { cleanup(); resetWorkspace(); vi.restoreAllMocks() })
test('real TipTap selection preserves partial lines and blank lines on control focus, and clears on edits/draft changes', async () => {
  vi.spyOn(api, 'saveDraft').mockResolvedValue(draft)
  const qc = new QueryClient()
  const tree = (d: Draft) => <QueryClientProvider client={qc}><LyricEditor key={d.id} draft={d} /><button>Critique control</button></QueryClientProvider>
  const view = render(tree(draft))
  act(() => { editor!.commands.setTextSelection({ from: 7, to: 29 }) })
  expect(useUI.getState().critiqueSelection).toEqual({ draftId: 1, text: 'beta\nGamma delta\n\nL' })
  fireEvent.focus(view.getByText('Critique control'))
  expect(useUI.getState().critiqueSelection?.text).toBe('beta\nGamma delta\n\nL')
  act(() => { editor!.commands.insertContent('replacement') })
  expect(useUI.getState().critiqueSelection).toBeNull()
  act(() => { editor!.commands.setTextSelection({ from: 1, to: 3 }) })
  expect(useUI.getState().critiqueSelection?.text).toBe('Al')
  view.rerender(tree({ ...draft, id: 2 }))
  expect(useUI.getState().critiqueSelection).toBeNull()
})
