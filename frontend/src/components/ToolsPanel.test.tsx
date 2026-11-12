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
  mount('compare')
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
  mount('compare')
  expect(screen.getByText('Fit to scaffold')).toBeTruthy()
  editorBridge.getText = () => draft.content.replace('Draft first', 'Just edited')
  act(() => useUI.setState({ saveStatus: 'dirty' }))
  expect(within(pair()).getByText('Just edited')).toBeTruthy()
  expect(screen.queryByText('Fit to scaffold')).toBeNull()
  expect(screen.getByText(/Run a comparison/)).toBeTruthy()
  expect(within(pair()).getAllByText('iambic')).toHaveLength(1)
  expect(within(pair()).queryByText('Draft first')).toBeNull()
})

test('never shows a saved fit for an edited scaffold or a moved lyric', () => {
  analysis.lines[0].comparison = { reference_text: 'Old scaffold', line_score: 0.8, components: {}, word_scores: [], syllable_scores: [], explanations: [] }
  cache.setQueryData(keys.analysis(2), analysis)
  mount('compare')
  expect(screen.queryByText('Fit to scaffold')).toBeNull()
  expect(within(pair()).getByText('Scaffold first')).toBeTruthy()
})

test('comparison targets the inspected line even when the editor selection is elsewhere', async () => {
  useUI.setState({ songId: 1, inspectedLine: 6, selectedLines: [1], inspectorPinned: true, toolsOpen: true })
  const compare = vi.spyOn(api, 'compare').mockResolvedValue(analysis)
  mount('compare')
  fireEvent.click(screen.getByRole('button', { name: 'This line' }))
  await waitFor(() => expect(compare).toHaveBeenCalledWith({ draft_id: 2, line_numbers: [6] }))
  expect(within(pair()).getByText('Draft second')).toBeTruthy()
  expect(useUI.getState().toolsOpen).toBe(true)
})

test('the pair is readable before either draft has been analyzed', () => {
  cache.setQueryData(keys.analysis(2), { ...analysis, lines: analysis.lines.map(l => ({ ...l, profile: null })) })
  cache.setQueryData(keys.analysis(1), { ...analyzed(scaffold), lines: [] })
  mount('compare')
  expect(within(pair()).getByText('Draft first')).toBeTruthy()
  expect(within(pair()).getByText('Scaffold first')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'This line' })).toBeTruthy()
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

test.each(['auto', 'scaffold', 'meter'] as const)('inspector shows only line analysis with the %s underline setting', (lens) => {
  useSettings.setState({ lens })
  analysis.lines[0].comparison = { reference_text: 'Scaffold first', line_score: 0.2, components: { stress: 0.1 }, word_scores: [], syllable_scores: [], explanations: [{ kind: 'stress', severity: 'warn', message: 'Scaffold mismatch', word_index: null }] }
  analysis.lines[0].rhyme = { group: 'A', type: null, score: 1, tail: [], overridden: false }
  cache.setQueryData(keys.analysis(2), analysis)
  mount()
  expect(screen.getByText('Draft first')).toBeTruthy()
  expect(screen.getByText('syllables')).toBeTruthy()
  expect(screen.getByText('iambic')).toBeTruthy()
  expect(screen.getByText('2 feet · 80% fit')).toBeTruthy()
  expect(screen.getByText('Meter fit')).toBeTruthy()
  expect(screen.getByText('x / x')).toBeTruthy()
  expect(screen.getByText('Word breakdown')).toBeTruthy()
  expect(screen.getByText('Anchor rhyme')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(useUI.getState().rhymeEdit?.group).toBe('A')
  expect(screen.queryByRole('table', { name: 'Draft and scaffold line comparison' })).toBeNull()
  expect(screen.queryByText(/Scaffold first|Fit to scaffold|Scaffold mismatch|Not compared to scaffold|Matched by section/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'This line' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Compare to scaffold' }))
  expect(within(pair()).getByText('Scaffold first')).toBeTruthy()
  expect(screen.getByText('Scaffold mismatch')).toBeTruthy()
  expect(screen.getByText('Fit to scaffold')).toBeTruthy()
  expect(screen.queryByText('Word breakdown')).toBeNull()
  expect(screen.queryByText('Meter fit')).toBeNull()
})

test('inspector works without loading a scaffold and refreshes only the inspected line after an edit', async () => {
  cache.removeQueries({ queryKey: keys.song(1) })
  cache.removeQueries({ queryKey: keys.draft(1) })
  cache.removeQueries({ queryKey: keys.analysis(1) })
  const getSong = vi.spyOn(api, 'song')
  const getDraft = vi.spyOn(api, 'draft')
  const getAnalysis = vi.spyOn(api, 'analysis')
  const analyze = vi.spyOn(api, 'analyze').mockResolvedValue(analysis)
  mount()
  expect(screen.getByText('Meter fit')).toBeTruthy()
  expect(getSong).not.toHaveBeenCalled()
  expect(getDraft).not.toHaveBeenCalled()
  expect(getAnalysis).not.toHaveBeenCalled()
  editorBridge.getText = () => draft.content.replace('Draft first', 'Just edited')
  act(() => useUI.setState({ saveStatus: 'dirty', selectedLines: [6] }))
  expect(screen.getByText('Just edited')).toBeTruthy()
  expect(screen.getByText(/This line changed since it was analyzed/)).toBeTruthy()
  expect(screen.queryByText('Draft first')).toBeNull()
  expect(screen.queryByText('Meter fit')).toBeNull()
  expect(screen.queryByText('Word breakdown')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Analyze this line' }))
  await waitFor(() => expect(analyze).toHaveBeenCalledWith({ draft_id: 2, line_numbers: [1] }))
})

test('inspector shows the current lyric and a line analysis action before any analysis exists', () => {
  cache.setQueryData(keys.analysis(2), { ...analysis, lines: [] })
  mount()
  expect(screen.getByText('Draft first')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Analyze this line' })).toBeTruthy()
  expect(screen.queryByText('Scaffold first')).toBeNull()
  expect(screen.queryByText('Meter fit')).toBeNull()
})

test('analysis loading and errors do not masquerade as absent rhyme results', async () => {
  cache.removeQueries({ queryKey: keys.analysis(2) })
  let reject!: (reason: Error) => void
  vi.spyOn(api, 'analysis').mockImplementation(() => new Promise((_, fail) => { reject = fail }))
  mount('rhyme')
  expect(screen.getByText('Loading tool')).toBeTruthy()
  expect(screen.queryByText(/Add a \[Section\]/)).toBeNull()
  await act(async () => reject(new Error('Unavailable')))
  await screen.findByText('Could not load analysis.')
  expect(screen.queryByText(/Add a \[Section\]/)).toBeNull()
  vi.mocked(api.analysis).mockResolvedValue({ ...analysis, sections: [] })
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByText(/Add a \[Section\]/)
})

test('Display stays usable while a draft is loading', () => {
  function Harness() {
    const [open, setOpen] = useState<ToolId>('inspector')
    return <ToolsPanel draft={undefined} loading open={open} setOpen={setOpen} />
  }
  render(<QueryClientProvider client={cache}><Harness /></QueryClientProvider>)
  expect(screen.getByText('Loading tool')).toBeTruthy()
  expect(screen.queryByText(/Open a draft/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Display' }))
  expect(screen.getByText('Underline shows')).toBeTruthy()
  expect(screen.queryByText('Loading tool')).toBeNull()
})

test('a late comparison stays in its original draft cache without changing the new lens', async () => {
  let finish!: (value: DraftAnalysis) => void
  vi.spyOn(api, 'compare').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  useUI.setState({ songId: 1 })
  const view = mount('analyze')
  fireEvent.click(screen.getByRole('button', { name: 'Compare to scaffold' }))
  fireEvent.click(screen.getByRole('button', { name: 'Whole song' }))
  await waitFor(() => expect(api.compare).toHaveBeenCalled())
  view.unmount()
  act(() => { useUI.setState({ songId: 9, draftId: 90 }); useSettings.setState({ lens: 'meter' }) })
  const result = { ...analysis, has_scaffold: false }
  await act(async () => finish(result))
  expect(cache.getQueryData(keys.analysis(2))).toEqual(result)
  expect(cache.getQueryData(keys.analysis(90))).toBeUndefined()
  expect(useSettings.getState().lens).toBe('meter')
})
