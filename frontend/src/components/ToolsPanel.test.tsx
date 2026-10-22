// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { AnalyzedLine, Draft, DraftAnalysis } from '../api/types'
import { editorBridge, resetWorkspace, useUI } from '../store'
import { lyricPositions } from '../lib/lyrics'
import { useSettings } from '../settings'
import { ToolsPanel, type ToolId } from './ToolsPanel'

const draft: Draft = { id: 2, song_id: 1, name: 'Rewrite', ordinal: 1, is_scaffold: false, content: '[Verse]\nDraft first\n\n[Chorus]\nDraft chorus\n[Verse]\nDraft second\nExtra', updated_at: '' }
const scaffold: Draft = { ...draft, id: 1, name: 'Original', is_scaffold: true, content: '[Chorus]\nScaffold chorus\n\n[Verse]\nScaffold first\n\n[Verse]\nScaffold second' }
const profile = (text: string): AnalyzedLine['profile'] => ({ text, text_hash: '', analyzer_version: '', words: [], syllable_count: 3, syllable_range: [3, 3], pattern: 'x / x', meter: { name: 'iambic', feet: 2, fit: 0.8 }, meter_scores: [], end_word: null })
const analyzed = (d: Draft): DraftAnalysis => ({ lines: lyricPositions(d.content).map(e => ({ ...e, profile: profile(e.text), rhyme: null, comparison: null })), sections: [], is_scaffold: d.is_scaffold, has_scaffold: !d.is_scaffold })
let cache: QueryClient
let analysis: DraftAnalysis
function mount(initial: ToolId = 'inspector') {
  function Harness() {
    const [open, setOpen] = useState(initial)
    return <ToolsPanel draft={draft} open={open} setOpen={setOpen} />
  }
  return render(<QueryClientProvider client={cache}><Harness /></QueryClientProvider>)
}
function pair() { return screen.getByRole('table', { name: 'Draft and scaffold line comparison' }) }
beforeEach(() => {
  resetWorkspace()
  useUI.setState({ draftId: 2 })
  useSettings.setState({ lens: 'auto' })
  editorBridge.getText = () => draft.content
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  analysis = analyzed(draft)
  cache.setQueryData(keys.analysis(2), analysis)
  cache.setQueryData(keys.analysis(1), analyzed(scaffold))
  cache.setQueryData(keys.draft(1), scaffold)
  cache.setQueryData(keys.song(1), { id: 1, drafts: [scaffold, draft] })
})
afterEach(() => { cleanup(); cache.clear(); vi.restoreAllMocks(); resetWorkspace() })

test('only the active tool occupies the workspace and switching preserves the inspected line', () => {
  mount('analyze')
  expect(screen.getAllByRole('heading').map(e => e.textContent)).toEqual(['Analyze'])
  fireEvent.click(screen.getByRole('button', { name: 'Line inspector' }))
  expect(screen.getAllByRole('heading').map(e => e.textContent)).toEqual(['Line inspector'])
  fireEvent.click(screen.getByRole('button', { name: 'Next lyric line' }))
  fireEvent.click(screen.getByRole('button', { name: 'Compare to scaffold' }))
  expect(screen.getAllByRole('heading').map(e => e.textContent)).toEqual(['Compare to scaffold'])
  expect(within(pair()).getByText('Draft chorus')).toBeTruthy()
  expect(within(pair()).getByText('Scaffold chorus')).toBeTruthy()
})

test('pairs by named section and occurrence despite different headers and blank lines', () => {
  mount()
  expect(within(pair()).getByText('Scaffold first')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next lyric line' }))
  fireEvent.click(screen.getByRole('button', { name: 'Next lyric line' }))
  expect(within(pair()).getByText('Draft second')).toBeTruthy()
  expect(within(pair()).getByText('Scaffold second')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next lyric line' }))
  expect(within(pair()).getByText('No matching line in this section.')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Next lyric line' }) as HTMLButtonElement).disabled).toBe(true)
})

test('shows live text before analysis and drops metrics and fit after edits', () => {
  analysis.lines[0].comparison = { reference_text: 'Scaffold first', line_score: 0.8, components: {}, word_scores: [], syllable_scores: [], explanations: [] }
  cache.setQueryData(keys.analysis(2), analysis)
  mount()
  expect(screen.getByText('Fit to scaffold')).toBeTruthy()
  editorBridge.getText = () => draft.content.replace('Draft first', 'Just edited')
  act(() => useUI.setState({ saveStatus: 'dirty' }))
  expect(within(pair()).getByText('Just edited')).toBeTruthy()
  expect(screen.queryByText('Fit to scaffold')).toBeNull()
  expect(screen.getByText(/This line changed since it was analyzed/)).toBeTruthy()
  expect(within(pair()).queryByText('Draft first')).toBeNull()
})

test('never shows a saved fit for an edited scaffold or a moved lyric', () => {
  analysis.lines[0].comparison = { reference_text: 'Old scaffold', line_score: 0.8, components: {}, word_scores: [], syllable_scores: [], explanations: [] }
  cache.setQueryData(keys.analysis(2), analysis)
  mount()
  expect(screen.queryByText('Fit to scaffold')).toBeNull()
  expect(within(pair()).getByText('Scaffold first')).toBeTruthy()
})

test('comparison targets the inspected line even when the editor selection is elsewhere', async () => {
  useUI.setState({ songId: 1, inspectedLine: 6, selectedLines: [1], inspectorPinned: true, toolsOpen: true })
  const compare = vi.spyOn(api, 'compare').mockResolvedValue(analysis)
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'This line' }))
  await waitFor(() => expect(compare).toHaveBeenCalledWith({ draft_id: 2, line_numbers: [6] }))
  expect(within(pair()).getByText('Draft second')).toBeTruthy()
  expect(useUI.getState().toolsOpen).toBe(true)
})

test('the pair is readable before either draft has been analyzed', () => {
  cache.setQueryData(keys.analysis(2), { ...analysis, lines: analysis.lines.map(l => ({ ...l, profile: null })) })
  cache.setQueryData(keys.analysis(1), { ...analyzed(scaffold), lines: [] })
  mount()
  expect(within(pair()).getByText('Draft first')).toBeTruthy()
  expect(within(pair()).getByText('Scaffold first')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Analyze this line' })).toBeTruthy()
  expect(screen.queryByText('Fit to scaffold')).toBeNull()
})

test('pinning survives tool changes, arrow navigation selects the matching editor line, draft switches reset it', () => {
  const select = vi.spyOn(editorBridge, 'selectLine')
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'Pin inspected line' }))
  expect(useUI.getState().inspectorPinned).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Compare to scaffold' }))
  expect(screen.getByRole('button', { name: 'Unpin inspected line' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Next lyric line' }))
  expect(select).toHaveBeenCalledWith(4)
  expect(useUI.getState().inspectedLine).toBe(4)
  act(() => useUI.getState().setDraft(1))
  expect(useUI.getState().inspectorPinned).toBe(false)
})
