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
vi.mock('../lib/useLiveAnalysis', () => ({ useLiveAnalysis: () => () => {} }))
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
test('phone tools keep the keyboard down while a tap still selects the line', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 600px'), addEventListener() {}, removeEventListener() {} }))
  useUI.setState({ toolsOpen: false })
  const qc = new QueryClient()
  const view = render(<QueryClientProvider client={qc}><LyricEditor draft={draft} /></QueryClientProvider>)
  const doc = view.container.querySelector('.lyric-doc')!
  expect(doc.hasAttribute('inputmode')).toBe(false)
  act(() => useUI.setState({ toolsOpen: true }))
  expect(doc.getAttribute('inputmode')).toBe('none')
  act(() => { editor!.commands.setTextSelection(14) })
  expect(useUI.getState().selectedLines).toEqual([1])
  expect(useUI.getState().inspectedLine).toBe(1)
  // A tap on a different line only selects it.
  fireEvent.pointerDown(doc.querySelector('[data-line="0"]')!)
  fireEvent.click(doc.querySelector('[data-line="0"]')!)
  expect(useUI.getState().toolsOpen).toBe(true)
  expect(doc.getAttribute('inputmode')).toBe('none')
  // Tapping the already selected line again closes the tools and starts typing.
  const line = doc.querySelector('[data-line="1"]')!
  fireEvent.pointerDown(line)
  expect(doc.hasAttribute('inputmode')).toBe(false)
  act(() => { (doc as HTMLElement).focus() })
  expect(useUI.getState().toolsOpen).toBe(false)
  expect(doc.hasAttribute('inputmode')).toBe(false)
  vi.unstubAllGlobals()
})
test('Critique on touch makes the lyrics read-only but still selectable', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 600px') || query.includes('pointer: coarse'), addEventListener() {}, removeEventListener() {} }))
  useUI.setState({ toolsOpen: true, activeTool: 'critique' })
  const qc = new QueryClient()
  const view = render(<QueryClientProvider client={qc}><LyricEditor draft={draft} /></QueryClientProvider>)
  const doc = view.container.querySelector('.lyric-doc')!
  expect(doc.getAttribute('contenteditable')).toBe('false')
  act(() => { editor!.commands.setTextSelection({ from: 1, to: 20 }) })
  expect(useUI.getState().selectedLines).toEqual([0, 1])
  expect(useUI.getState().critiqueSelection?.text).toBe('Alpha beta\nGamma d')
  // Tapping a selected line does not start editing or close the tools.
  act(() => { editor!.commands.setTextSelection(14) })
  fireEvent.pointerDown(doc.querySelector('[data-line="1"]')!)
  fireEvent.click(doc.querySelector('[data-line="1"]')!)
  expect(useUI.getState().toolsOpen).toBe(true)
  // A text drag is cancelled instead of moving lyrics.
  const drag = new Event('dragstart', { bubbles: true, cancelable: true })
  doc.querySelector('[data-line="1"]')!.dispatchEvent(drag)
  expect(drag.defaultPrevented).toBe(true)
  act(() => useUI.setState({ activeTool: 'inspector' }))
  expect(doc.getAttribute('contenteditable')).toBe('true')
  act(() => useUI.setState({ activeTool: 'critique' }))
  expect(doc.getAttribute('contenteditable')).toBe('false')
  act(() => useUI.setState({ toolsOpen: false }))
  expect(doc.getAttribute('contenteditable')).toBe('true')
  useUI.setState({ activeTool: 'inspector' })
  vi.unstubAllGlobals()
})
