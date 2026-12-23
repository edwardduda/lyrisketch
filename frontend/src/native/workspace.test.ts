// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import type { Draft, Project, SongDetail } from '../api/types'
import { Workspace } from './workspace'

const files = vi.hoisted(() => new Map<string, string>())
const writes = vi.hoisted(() => ({ count: 0 }))
vi.mock('./platform', () => ({
  storage: () => ({
    getItem: async (key: string) => files.get(key) ?? null,
    setItem: async (key: string, value: string) => { writes.count++; files.set(key, value) },
    removeItem: async (key: string) => { files.delete(key) },
  }),
}))

const post = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) })
const noNetwork = vi.fn(async () => { throw new Error('Unexpected network request') })

afterEach(() => {
  vi.restoreAllMocks()
  files.clear()
  writes.count = 0
  noNetwork.mockClear()
})

test('offline writes survive restart and keep other accounts isolated', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  const workspace = new Workspace('writer', noNetwork, () => {})
  const project = await workspace.handle('/projects', post('POST', { name: 'Songs', color: '#abc' })) as Project
  const song = await workspace.handle('/songs', post('POST', { project_id: project.id, title: 'Offline song' })) as SongDetail
  const path = '/drafts/' + song.drafts[0].id
  await workspace.handle(path, post('PUT', { content: 'First edit', local_base_content: '[Verse 1]\n' }))
  await workspace.handle(path, post('PUT', { content: 'Latest lyrics', local_base_content: 'First edit' }))
  expect(await workspace.count()).toBe(3)
  workspace.stop()

  const another = new Workspace('another', noNetwork, () => {})
  expect(await another.handle('/projects')).toEqual([])
  another.stop()

  const restored = new Workspace('writer', noNetwork, () => {})
  expect((await restored.handle(path) as Draft).content).toBe('Latest lyrics')
  expect(await restored.count()).toBe(3)
  await restored.handle(path + '/rhymes', post('PUT', { align_key: 'untitled#1/0', group: 'C', type: 'perfect' }))
  const beforeRead = writes.count
  expect(await restored.handle(path + '/rhymes')).toMatchObject([{ group_label: 'C', rhyme_type: 'perfect' }])
  expect(writes.count).toBe(beforeRead)
  expect(JSON.parse(files.get(restored.key)!).analyses).toEqual([])
  expect(await restored.exportPending()).toContain('Latest lyrics')
  expect(noNetwork).not.toHaveBeenCalled()
  restored.stop()
})

type Row = Record<string, unknown> & { id: number }
/** A versioned library with enough profiles to require several pages. */
function server() {
  const rows: Record<string, Row[]> = {
    projects: [{ id: 1, name: 'Songs', color: '#abc', sort: 0 }],
    songs: [{ id: 2, project_id: 1, title: 'Synced song', updated_at: '2026-01-01T00:00:00' }],
    drafts: [{ id: 3, song_id: 2, name: 'Draft 1', ordinal: 0, is_scaffold: true, content: 'Hello night', updated_at: '2026-01-01T00:00:00' }],
    revisions: [],
    profiles: Array.from({ length: 45 }, (_, i) => ({ id: 100 + i, draft_id: 3, text_hash: 'h' + i, analyzer_version: 'v1', profile: {} })),
    overrides: [],
  }
  const pages: string[][] = []
  let hold: Promise<void> | null = null
  const transport = vi.fn(async (path: string, init?: RequestInit): Promise<unknown> => {
    const records = Object.fromEntries(Object.entries(rows).flatMap(([kind, items]) =>
      items.map(row => [kind + ':' + row.id, row])))
    const versions = Object.fromEntries(Object.entries(records).map(([key, row]) => [key, JSON.stringify(row)]))
    const token = JSON.stringify(versions)
    const input = JSON.parse(String(init?.body))
    if (path === '/mobile/v1/manifest') return input.known === token ? { unchanged: true } : { token, versions }
    if (path === '/mobile/v1/page') {
      const keys = Object.keys(input.wanted)
      pages.push(keys)
      if (hold) await hold
      return structuredClone(Object.fromEntries(keys.filter(key => input.wanted[key] === JSON.stringify(records[key]))
        .map(key => [key, records[key]])))
    }
    if (path === '/mobile/v1/mutations' && init?.method === 'POST') return { status: 'applied', value: { id: 3 } }
    throw new Error('Unexpected request ' + path)
  })
  return { rows, transport, pages, pause: (until: Promise<void>) => { hold = until }, resume: () => { hold = null } }
}

function syncedWorkspace(transport: ReturnType<typeof server>['transport']) {
  const statuses: { message: string; refresh?: boolean }[] = []
  const workspace = new Workspace('syncer', transport as never, (status, refresh) => statuses.push({ message: status.message, refresh }))
  const synced = async (since: number) => vi.waitFor(() => {
    if (!statuses.slice(since).some(s => s.message === 'Library synchronized')) throw new Error('still syncing')
  })
  return { workspace, statuses, synced }
}

test('a library refresh saves once, and not at all when nothing changed', async () => {
  const api = server()
  const { workspace, statuses, synced } = syncedWorkspace(api.transport)

  workspace.sync()
  await synced(0)
  await vi.waitFor(() => expect(statuses.some(s => s.refresh)).toBe(true))
  // 45 profiles take three pages; the whole download is still one write
  expect(api.pages.map(page => page.length)).toEqual([20, 20, 8])
  expect(writes.count).toBe(1)
  expect((await workspace.handle('/drafts/3') as Draft).content).toBe('Hello night')

  let mark = statuses.length
  workspace.sync()
  await synced(mark)
  expect(api.pages).toHaveLength(3)
  expect(api.transport).toHaveBeenCalledTimes(5)
  expect(writes.count).toBe(1)
  expect(statuses.slice(mark).some(s => s.refresh)).toBe(false)

  api.rows.drafts[0].content = 'Hello light'
  mark = statuses.length
  workspace.sync()
  await synced(mark)
  expect(api.pages.slice(3)).toEqual([['drafts:3']])
  expect(writes.count).toBe(2)
  expect((await workspace.handle('/drafts/3') as Draft).content).toBe('Hello light')
  workspace.stop()
})

test('a local edit during a download wins over the downloaded copy', async () => {
  const api = server()
  const { workspace, statuses, synced } = syncedWorkspace(api.transport)
  workspace.sync()
  await synced(0)

  let release!: () => void
  api.pause(new Promise<void>(resolve => { release = resolve }))
  api.rows.drafts[0].content = 'Server text'
  workspace.sync()
  await vi.waitFor(() => expect(api.pages.length).toBe(4))
  await workspace.handle('/drafts/3', post('PUT', { content: 'My edit', local_base_content: 'Hello night' }))
  api.resume()
  release()

  // the edit is sent, then a fresh download runs; the stale page never overwrote it
  await vi.waitFor(() => expect(api.transport).toHaveBeenCalledWith('/mobile/v1/mutations', expect.anything()))
  const sent = api.transport.mock.calls.find(([path]) => path === '/mobile/v1/mutations')!
  expect(JSON.parse(String(sent[1]!.body)).data.content).toBe('My edit')
  expect(statuses.length).toBeGreaterThan(0)
  workspace.stop()
})

test('a restart reuses the manifest and deletions do not download other rows', async () => {
  const api = server()
  const first = syncedWorkspace(api.transport)
  first.workspace.sync()
  await first.synced(0)
  first.workspace.stop()
  const { workspace, statuses, synced } = syncedWorkspace(api.transport)
  workspace.sync()
  await synced(0)
  expect(api.pages).toHaveLength(3)
  expect(writes.count).toBe(1)
  api.rows.profiles.splice(0, 2)
  const mark = statuses.length
  workspace.sync()
  await synced(mark)
  expect(api.pages).toHaveLength(3)
  expect(JSON.parse(files.get(workspace.key)!).library.profiles).toHaveLength(43)
  workspace.stop()
})

test('an interrupted page keeps the old snapshot and retries only missing changes', async () => {
  const api = server()
  const { workspace, statuses, synced } = syncedWorkspace(api.transport)
  workspace.sync()
  await synced(0)
  const original = files.get(workspace.key)
  api.rows.drafts[0].content = 'New words'
  api.rows.profiles.push({ id: 150, draft_id: 3, text_hash: 'added', analyzer_version: 'v1', profile: {} })
  api.rows.profiles.shift()
  let release!: () => void
  api.pause(new Promise<void>(resolve => { release = resolve }))
  workspace.sync()
  await vi.waitFor(() => expect(api.pages).toHaveLength(4))
  delete api.rows.drafts[0].content
  // Simulate a page omitting a version that changed after the manifest.
  api.resume()
  release()
  await vi.waitFor(() => expect(statuses.at(-1)?.message).toContain('Library changed'))
  expect(files.get(workspace.key)).toBe(original)
  api.rows.drafts[0].content = 'Final words'
  const mark = statuses.length
  workspace.sync()
  await synced(mark)
  expect(api.pages.at(-1)).toEqual(['drafts:3', 'profiles:150'])
  expect((await workspace.handle('/drafts/3') as Draft).content).toBe('Final words')
  workspace.stop()
})

test('a legacy library gets a baseline and a rejected optimistic change restores only the affected row', async () => {
  const api = server()
  files.set('library-v1:syncer', JSON.stringify({
    library: api.rows, pending: [], analyses: [], mappings: {}, next: -1, downloaded: true, download: { incomplete: true },
  }))
  const { workspace, statuses, synced } = syncedWorkspace(api.transport)
  workspace.sync()
  await synced(0)
  expect(api.pages.flat()).toHaveLength(48)
  expect(JSON.parse(files.get(workspace.key)!)).not.toHaveProperty('download')
  await workspace.handle('/projects/1', post('PUT', { name: 'Temporary' }))
  api.transport.mockImplementationOnce(async () => ({ status: 'conflict' }))
  workspace.sync()
  await vi.waitFor(() => expect(statuses.at(-1)?.message).toContain('Review the pending change'))
  const mark = statuses.length
  await workspace.resolveConflict()
  await synced(mark)
  expect(api.pages.slice(3)).toEqual([['projects:1']])
  expect(await workspace.handle('/projects')).toMatchObject([{ name: 'Songs' }])
  workspace.stop()
})
