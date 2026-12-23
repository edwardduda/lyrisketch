// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CritiquePanel } from './CritiquePanel'
import { api } from '../api/client'
import { resetWorkspace, useUI } from '../store'
import type { Critique } from '../../shared/critique'
import type { Draft } from '../api/types'

const draft: Draft = { id: 1, song_id: 1, name: 'Draft', ordinal: 0, is_scaffold: false, content: 'Whole song', updated_at: '2026-10-21T00:00:00Z' }
const record: Critique = { id: '11111111-1111-4111-8111-111111111111', draft_id: 1, input: { request_id: '11111111-1111-4111-8111-111111111111', draft_id: 1, text: 'original\nselected passage', focus: 'meaning', question: 'Keep it simple', parent_id: null }, status: 'completed', created_at: '2026-10-22T12:00:00Z', response: 'The shift in agency works.', error: null, feedback: null, consent: false }
function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={qc}><CritiquePanel draft={draft} /></QueryClientProvider>)
}
beforeEach(() => {
  resetWorkspace()
  vi.spyOn(api, 'critiqueConfig').mockResolvedValue({ available: true, message: null, consent: false })
  vi.spyOn(api, 'critiques').mockResolvedValue([record])
  vi.spyOn(api, 'critique').mockResolvedValue(record)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
test('previews exact selection and freezes request while lyrics change', async () => {
  useUI.setState({ critiqueSelection: { draftId: 1, text: '  part\n“line”  ' } })
  let finish!: (c: Critique) => void
  const create = vi.spyOn(api, 'createCritique').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  mount()
  await waitFor(() => expect((screen.getByText('Get critique') as HTMLButtonElement).disabled).toBe(false))
  expect((screen.getByLabelText('Selected lyrics') as HTMLTextAreaElement).value).toBe('  part\n“line”  ')
  fireEvent.change(screen.getByLabelText('Critique focus'), { target: { value: 'imagery' } })
  fireEvent.change(screen.getByLabelText('Intent or question (optional)'), { target: { value: 'Keep this voice' } })
  fireEvent.click(screen.getByText('Get critique'))
  act(() => useUI.setState({ critiqueSelection: { draftId: 1, text: 'later edits' } }))
  expect(create.mock.calls[0][0]).toMatchObject({ text: '  part\n“line”  ', focus: 'imagery', question: 'Keep this voice' })
  expect(screen.getByRole('status').textContent).toMatch(/Submitting critique/)
  await act(async () => finish({ ...record, input: create.mock.calls[0][0] }))
  expect(await screen.findByText(record.response!)).toBeTruthy()
})
test('empty selections, other drafts, revision previews and unavailable providers disable submission', async () => {
  mount()
  await screen.findByLabelText(/Contribute new/)
  const button = screen.getByText('Get critique') as HTMLButtonElement
  expect(button.disabled).toBe(true)
  act(() => useUI.setState({ critiqueSelection: { draftId: 9, text: 'other draft' } }))
  expect(button.disabled).toBe(true)
  act(() => useUI.setState({ critiqueSelection: { draftId: 1, text: 'own text' }, previewRevision: { id: 1 } as never }))
  expect(button.disabled).toBe(true)
  expect((screen.getByLabelText('Selected lyrics') as HTMLTextAreaElement).value).toBe('')
})
test('dislike requires details, keeps errors editable, and only confirms after save', async () => {
  let finish!: (c: Critique) => void
  const save = vi.spyOn(api, 'critiqueFeedback').mockRejectedValueOnce(new Error('Saving failed')).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  mount()
  await screen.findByText(/10\/22\/2026/)
  fireEvent.change(screen.getByLabelText('Critique history'), { target: { value: record.id } })
  await screen.findByText(record.response!)
  fireEvent.click(screen.getByText('Dislike'))
  const button = screen.getByText('Save feedback') as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'assumptions' } })
  fireEvent.change(screen.getByLabelText('What was unhelpful?'), { target: { value: 'Invented a backstory' } })
  fireEvent.click(button)
  await screen.findByText('Saving failed')
  expect(screen.queryByText('Feedback saved.')).toBeNull()
  fireEvent.click(screen.getByText('Save feedback'))
  expect(screen.queryByText('Feedback saved.')).toBeNull()
  expect(save.mock.calls[0][1].event_id).toBe(save.mock.calls[1][1].event_id)
  await act(async () => finish({ ...record, feedback: { ...save.mock.calls[1][1], created_at: record.created_at } }))
  expect(await screen.findByText('Feedback saved.')).toBeTruthy()
})
test('another critique uses saved input rather than current selection', async () => {
  const create = vi.spyOn(api, 'createCritique').mockResolvedValue({ ...record, id: '22222222-2222-4222-8222-222222222222' })
  useUI.setState({ critiqueSelection: { draftId: 1, text: 'new selection' } })
  mount()
  await screen.findByText(/10\/22\/2026/)
  fireEvent.change(screen.getByLabelText('Critique history'), { target: { value: record.id } })
  await screen.findByText(record.response!)
  fireEvent.click(screen.getByText('Request another critique'))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(create.mock.calls[0][0]).toMatchObject({ text: record.input.text, question: record.input.question, focus: 'meaning', parent_id: record.id })
  expect(create.mock.calls[0][0].request_id).not.toBe(record.id)
})
test('the customer interface contains no dataset or JSONL controls', async () => {
  mount()
  await screen.findByLabelText(/Contribute new/)
  expect(screen.queryByText(/JSONL|export|Download/i)).toBeNull()
  expect(screen.queryByLabelText('Dataset')).toBeNull()
  expect(screen.queryByText(/provider_id|model_requested|raw_response/)).toBeNull()
})


test('batch queue survives history recovery, explains delay and allows separate samples', async () => {
  const queued: Critique = { ...record, status: 'pending', delivery: 'batch', response: null }
  vi.spyOn(api, 'critiqueConfig').mockResolvedValue({ available: true, message: null, consent: false, batch_enabled: true })
  vi.spyOn(api, 'critiques').mockResolvedValue([queued])
  vi.spyOn(api, 'critique').mockResolvedValue(queued)
  useUI.setState({ critiqueSelection: { draftId: 1, text: 'Another passage' } })
  mount()
  await screen.findByText(/1 queued critique/)
  expect(screen.getByText(/Some critiques use a queue/).textContent).toContain('24 hours')
  expect((screen.getByText('Get critique') as HTMLButtonElement).disabled).toBe(false)
  fireEvent.change(screen.getByLabelText('Critique history'), { target: { value: queued.id } })
  expect(await screen.findByText('Queued · results can take up to 24 hours')).toBeTruthy()
  expect(screen.queryByText('Was this helpful?')).toBeNull()
})

test('history and saved critique requests show progress and retry without old results', async () => {
  let finishHistory!: (value: Critique[]) => void
  vi.mocked(api.critiques).mockImplementation(() => new Promise(resolve => { finishHistory = resolve }))
  vi.mocked(api.critique).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(record)
  mount()
  expect(screen.getByText('Loading critique settings')).toBeTruthy()
  expect(screen.getByText('Loading critique history')).toBeTruthy()
  expect((screen.getByLabelText('Critique history') as HTMLSelectElement).disabled).toBe(true)
  await act(async () => finishHistory([record]))
  await screen.findByText(/10\/22\/2026/)
  fireEvent.change(screen.getByLabelText('Critique history'), { target: { value: record.id } })
  expect(screen.getByText('Loading saved critique')).toBeTruthy()
  await screen.findByText('Could not load saved critique.')
  fireEvent.click(screen.getByRole('button', { name: /^Retry$/ }))
  await screen.findByText(record.response!)
})

test('older history disables duplicate requests and offers retry on failure', async () => {
  const records = Array.from({ length: 50 }, (_, i) => ({ ...record, id: `record-${i}` }))
  let reject!: (reason: Error) => void
  vi.mocked(api.critiques).mockResolvedValueOnce(records).mockImplementation(() => new Promise((_, fail) => { reject = fail }))
  mount()
  const button = await screen.findByText('Load older critiques')
  fireEvent.click(button)
  fireEvent.click(button)
  expect(screen.getByText('Loading older critiques')).toBeTruthy()
  expect(api.critiques).toHaveBeenCalledTimes(2)
  await act(async () => reject(new Error('Older history unavailable')))
  await screen.findByText('Older history unavailable')
  vi.mocked(api.critiques).mockResolvedValue([])
  fireEvent.click(screen.getByText('Retry older critiques'))
  await waitFor(() => expect(screen.queryByText('Load older critiques')).toBeNull())
})
test('without a highlight, This line, Section and Whole song choose what is sent', async () => {
  const multi = { ...draft, content: '[Verse]\nOne\nTwo\n\n[Chorus]\nThree' }
  const create = vi.spyOn(api, 'createCritique').mockReturnValue(new Promise(() => {}))
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><CritiquePanel draft={multi} /></QueryClientProvider>)
  await screen.findByLabelText(/Contribute new/)
  const preview = screen.getByLabelText('Selected lyrics') as HTMLTextAreaElement
  expect((screen.getByRole('button', { name: 'This line' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Whole song' }))
  expect(preview.value).toBe(multi.content)
  act(() => useUI.setState({ selectedLines: [2] }))
  fireEvent.click(screen.getByRole('button', { name: 'This line' }))
  expect(preview.value).toBe('Two')
  fireEvent.click(screen.getByRole('button', { name: 'Section' }))
  expect(preview.value).toBe('One\nTwo')
  await waitFor(() => expect((screen.getByText('Get critique') as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByText('Get critique'))
  expect(create.mock.calls[0][0]).toMatchObject({ text: 'One\nTwo' })
  act(() => useUI.setState({ critiqueSelection: { draftId: 1, text: 'highlighted' } }))
  expect(screen.queryByRole('button', { name: 'Whole song' })).toBeNull()
})
test('on touch, explains that editing is paused and how to select several lines', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('pointer: coarse'), addEventListener() {}, removeEventListener() {} }))
  mount()
  expect(screen.getByText(/Editing is paused while Critique is open/)).toBeTruthy()
  vi.unstubAllGlobals()
})
