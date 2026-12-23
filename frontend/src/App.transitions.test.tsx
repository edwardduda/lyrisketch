// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { api } from './api/client'
import { keys } from './api/hooks'
import type { Draft, Project, SongDetail, Revision } from './api/types'
import { AuthContext } from './auth/AuthContext'
import { resetWorkspace, useUI } from './store'

vi.mock('./editor/LyricEditor', () => ({ LyricEditor: ({ draft }: { draft: Draft }) => <div data-testid="editor" data-draft={draft.id}>{draft.content}</div> }))
const project: Project = { id: 1, name: 'Songs', color: '#aaa', sort: 0 }
const draft = (id: number, songId = id): Draft => ({ id, song_id: songId, name: `Draft ${id}`, ordinal: 0, is_scaffold: true, updated_at: '2026-10-26T12:00:00Z', content: `Lyrics ${id}` })
const song = (id: number): SongDetail => ({ id, project_id: 1, title: `Song ${id}`, updated_at: '', drafts: [draft(id)] })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let cache: QueryClient
beforeEach(() => {
  resetWorkspace()
  useUI.setState({ sidebarOpen: true, toolsOpen: true })
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(api, 'overrides').mockResolvedValue([])
  vi.spyOn(api, 'health').mockResolvedValue({ ok: true })
  vi.spyOn(api, 'projects').mockResolvedValue([project])
  vi.spyOn(api, 'songs').mockResolvedValue([song(1), song(2), song(3)])
  vi.spyOn(api, 'song').mockImplementation(async id => song(id))
  vi.spyOn(api, 'draft').mockImplementation(async id => draft(id))
  vi.spyOn(api, 'revisions').mockResolvedValue([])
})
afterEach(() => { cleanup(); cache.clear(); resetWorkspace(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function mount() {
  return render(<QueryClientProvider client={cache}><AuthContext.Provider value={{ account: { id: 'test', email: 'test@example.test', profile: null }, signingOut: false, signOut: async () => {} }}><App /></AuthContext.Provider></QueryClientProvider>)
}
function seed(id = 1) {
  cache.setQueryData(keys.projects, [project])
  cache.setQueryData(keys.songs(1, ''), [song(1), song(2), song(3)])
  cache.setQueryData(keys.song(id), song(id))
  cache.setQueryData(keys.draft(id), draft(id))
  useUI.setState({ projectId: 1, songId: id, draftId: id })
}
function assertNoFalseEmpty() {
  expect(screen.queryByText(/Choose a song, or press/)).toBeNull()
  expect(screen.queryByText('No songs yet')).toBeNull()
  expect(screen.queryByText(/Create a project with/)).toBeNull()
}

test('startup stays loading through project, song list, song and draft requests', async () => {
  const projects = deferred<Project[]>(), songs = deferred<SongDetail[]>(), detail = deferred<SongDetail>(), text = deferred<Draft>()
  vi.mocked(api.projects).mockReturnValue(projects.promise)
  vi.mocked(api.songs).mockReturnValue(songs.promise)
  vi.mocked(api.song).mockReturnValue(detail.promise)
  vi.mocked(api.draft).mockReturnValue(text.promise)
  const view = mount()
  const canvas = view.container.querySelector('.canvas')!
  const loader = canvas.querySelector('.scansion')
  assertNoFalseEmpty()
  await act(async () => projects.resolve([project]))
  await waitFor(() => expect(api.songs).toHaveBeenCalled())
  assertNoFalseEmpty()
  await act(async () => songs.resolve([song(1)]))
  await waitFor(() => expect(api.song).toHaveBeenCalledWith(1))
  assertNoFalseEmpty()
  await act(async () => detail.resolve(song(1)))
  await waitFor(() => expect(api.draft).toHaveBeenCalledWith(1))
  expect(canvas.querySelector('.scansion')).toBe(loader)
  assertNoFalseEmpty()
  await act(async () => text.resolve(draft(1)))
  await screen.findByTestId('editor')
  expect(screen.getByTestId('editor').textContent).toBe('Lyrics 1')
})

test('uncached navigation keeps frame and loader, then cached Back opens without a loader', async () => {
  seed()
  const detail = deferred<SongDetail>(), text = deferred<Draft>()
  vi.mocked(api.song).mockReturnValue(detail.promise)
  vi.mocked(api.draft).mockReturnValue(text.promise)
  const view = mount()
  const canvas = view.container.querySelector('.canvas')
  fireEvent.click(screen.getByRole('button', { name: /Song 2.*Edited/ }))
  expect(screen.getByRole('heading', { name: 'Song 2' })).toBeTruthy()
  expect(screen.queryByTestId('editor')).toBeNull()
  expect(view.container.querySelector('.canvas')).toBe(canvas)
  expect(view.container.querySelector('.draft-strip')).toBeTruthy()
  expect(screen.getByRole('complementary', { name: 'Song tools' })).toBeTruthy()
  const loader = canvas!.querySelector('.scansion')
  await act(async () => detail.resolve(song(2)))
  await waitFor(() => expect(api.draft).toHaveBeenCalledWith(2))
  expect(canvas!.querySelector('.scansion')).toBe(loader)
  assertNoFalseEmpty()
  await act(async () => text.resolve(draft(2)))
  await screen.findByText('Lyrics 2')
  fireEvent.click(screen.getByRole('button', { name: 'Back to previous song' }))
  expect(screen.getByText('Lyrics 1')).toBeTruthy()
  expect(canvas!.querySelector('.scansion')).toBeNull()
  expect(useUI.getState().draftId).toBe(1)
})

test('rapid A to B to C ignores late B responses', async () => {
  seed()
  const b = deferred<SongDetail>()
  vi.mocked(api.song).mockImplementation(id => id === 2 ? b.promise : Promise.resolve(song(id)))
  mount()
  act(() => useUI.getState().openSong(2))
  act(() => useUI.getState().openSong(3))
  await screen.findByText('Lyrics 3')
  await act(async () => b.resolve(song(2)))
  expect(screen.getByRole('heading', { name: 'Song 3' })).toBeTruthy()
  expect(screen.getByText('Lyrics 3')).toBeTruthy()
  expect(useUI.getState().draftId).toBe(3)
  expect(api.draft).not.toHaveBeenCalledWith(2)
})

test('song failures have Retry and cached refresh failures retain the editor', async () => {
  seed()
  vi.mocked(api.song).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(song(2))
  const view = mount()
  act(() => useUI.getState().openSong(2))
  await screen.findByText('Could not load song.')
  fireEvent.click(within(view.container.querySelector('.canvas') as HTMLElement).getByRole('button', { name: 'Retry' }))
  await screen.findByText('Lyrics 2')
  vi.mocked(api.song).mockRejectedValue(new Error('Refresh unavailable'))
  await act(async () => { await cache.invalidateQueries({ queryKey: keys.song(2) }) })
  await screen.findByText('Could not refresh song.')
  expect(screen.getByText('Lyrics 2')).toBeTruthy()
})

test('draft failure retries and draft navigation uses matching text and revision states', async () => {
  seed()
  cache.setQueryData(keys.song(1), { ...song(1), drafts: [draft(1), draft(4, 1)] })
  vi.mocked(api.draft).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(draft(4, 1))
  const revisions = deferred<Revision[]>()
  vi.mocked(api.revisions).mockImplementation(id => id === 4 ? revisions.promise : Promise.resolve([]))
  const view = mount()
  fireEvent.click(screen.getByRole('tab', { name: 'Draft 4' }))
  await screen.findByText('Could not load draft.')
  fireEvent.click(within(view.container.querySelector('.canvas') as HTMLElement).getByRole('button', { name: 'Retry' }))
  await screen.findByText('Lyrics 4')
  expect(api.revisions).toHaveBeenCalledWith(4)
  expect(screen.getByRole('slider', { name: 'Revision history' })).toBeTruthy()
  expect(screen.queryByText('0 revisions')).toBeNull()
  expect(screen.getByText('Loading revision history')).toBeTruthy()
  expect((screen.getByRole('slider') as HTMLInputElement).disabled).toBe(true)
  await act(async () => revisions.resolve([{ id: 1, content: 'one', created_at: '' }, { id: 2, content: 'two', created_at: '' }]))
  await screen.findByText('2 revisions')
  const slider = screen.getByRole('slider') as HTMLInputElement
  expect(slider.disabled).toBe(false)
  fireEvent.change(slider, { target: { value: '0' } })
  expect(screen.getByText('one')).toBeTruthy()
  fireEvent.change(slider, { target: { value: '1' } })
  expect(screen.getByText('Lyrics 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Draft 1' }))
  expect(screen.getByText('Lyrics 1')).toBeTruthy()
  expect(view.container.querySelector('.canvas .scansion')).toBeNull()
})

test('empty states only follow successful results and no-draft songs can create a draft', async () => {
  vi.mocked(api.projects).mockResolvedValue([])
  const view = mount()
  await screen.findByText(/Create a project with/)
  await act(async () => { cache.setQueryData(keys.projects, [project]); cache.setQueryData(keys.songs(1, ''), []) })
  await screen.findByText(/Choose a song, or press/)
  await act(async () => { cache.setQueryData(keys.song(5), { ...song(5), drafts: [] }); useUI.getState().openSong(5) })
  await screen.findByText('This song has no drafts yet.')
  vi.spyOn(api, 'createDraft').mockResolvedValue(draft(5))
  fireEvent.click(screen.getByRole('button', { name: 'Create a draft' }))
  await screen.findByText('Lyrics 5')
  expect(view.container.querySelector('.canvas .scansion')).toBeNull()
})

test('sidebar search shows progress during debounce and failed lists do not say empty', async () => {
  seed()
  const results = deferred<SongDetail[]>()
  vi.mocked(api.songs).mockReturnValue(results.promise)
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'Search songs' }))
  fireEvent.change(screen.getByPlaceholderText('Search titles and lyrics'), { target: { value: 'missing' } })
  expect(screen.getByText('Searching songs')).toBeTruthy()
  expect(screen.queryByText('No matches')).toBeNull()
  await waitFor(() => expect(api.songs).toHaveBeenCalled())
  await act(async () => results.reject(new Error('Unavailable')))
  await screen.findByText('Could not load songs.')
  expect(screen.queryByText('No matches')).toBeNull()
  vi.mocked(api.songs).mockResolvedValue([])
  fireEvent.click(within(screen.getByRole('complementary', { name: 'Projects and songs' })).getByRole('button', { name: 'Retry' }))
  await screen.findByText('No matches')
})

test('Back clears draft-specific selection and popovers', () => {
  seed()
  useUI.getState().openSong(2)
  useUI.setState({ selectedLines: [9], inspectorPinned: true, rhymeEdit: { alignKey: 'a', group: null, type: null, x: 0, y: 0 }, previewRevision: { id: 5, content: 'old', created_at: '' } })
  useUI.getState().goBack()
  expect(useUI.getState()).toMatchObject({ songId: 1, selectedLines: [], inspectorPinned: false, rhymeEdit: null, previewRevision: null })
})

test('project failures retry without showing an empty workspace', async () => {
  vi.mocked(api.projects).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue([project])
  const view = mount()
  await waitFor(() => expect(within(view.container.querySelector('.canvas') as HTMLElement).getByText('Could not load projects.')).toBeTruthy())
  assertNoFalseEmpty()
  fireEvent.click(within(view.container.querySelector('.canvas') as HTMLElement).getByRole('button', { name: 'Retry' }))
  await screen.findByText('Lyrics 1')
})

test('background draft refresh retains the editor and does not replay its entry animation', async () => {
  seed()
  const view = mount()
  const reveal = view.container.querySelector('.workspace-reveal')
  vi.mocked(api.draft).mockRejectedValue(new Error('Unavailable'))
  await act(async () => { await cache.invalidateQueries({ queryKey: keys.draft(1) }) })
  await screen.findByText('Could not refresh draft.')
  expect(screen.getByText('Lyrics 1')).toBeTruthy()
  expect(view.container.querySelector('.workspace-reveal')).toBe(reveal)
})

test('draft navigation closes the previous draft menu and keeps the selected tool', async () => {
  seed()
  cache.setQueryData(keys.song(1), { ...song(1), drafts: [draft(1), draft(4, 1)] })
  cache.setQueryData(keys.draft(4), draft(4, 1))
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'Rhymes' }))
  fireEvent.click(screen.getByRole('button', { name: 'Draft actions' }))
  expect(screen.getByRole('menu')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Draft 4' }))
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByText('Rhyme scheme')).toBeTruthy()
  expect(screen.getByText('Lyrics 4')).toBeTruthy()
})

test('a created first draft remains available when its song refresh fails', async () => {
  seed()
  cache.setQueryData(keys.song(1), { ...song(1), drafts: [] })
  vi.spyOn(api, 'createDraft').mockResolvedValue(draft(1))
  vi.mocked(api.song).mockRejectedValue(new Error('Refresh unavailable'))
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'Create a draft' }))
  await screen.findByText('Lyrics 1')
  await screen.findByText('Could not refresh song.')
  expect(screen.queryByText('This song has no drafts yet.')).toBeNull()
})
