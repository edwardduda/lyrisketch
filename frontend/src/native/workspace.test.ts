// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import type { Draft, Project, SongDetail } from '../api/types'
import { Workspace } from './workspace'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('./platform', () => ({
  storage: () => ({
    getItem: async (key: string) => files.get(key) ?? null,
    setItem: async (key: string, value: string) => { files.set(key, value) },
    removeItem: async (key: string) => { files.delete(key) },
  }),
}))

const post = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) })
const noNetwork = vi.fn(async () => { throw new Error('Unexpected network request') })

afterEach(() => {
  vi.restoreAllMocks()
  files.clear()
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
  expect(await restored.exportPending()).toContain('Latest lyrics')
  expect(noNetwork).not.toHaveBeenCalled()
  restored.stop()
})
