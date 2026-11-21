import type { Draft, DraftAnalysis, LineProfile, Project, Revision, SongSummary } from '../api/types'
import type { AnalysisContext, DraftInput } from '../../cloudflare/analysis'
import type { Override } from '../../cloudflare/rhyme'
import type { AnalysisJob } from './analysis.worker'
import { storage } from './platform'

type Fields = Record<string, unknown>
type Transport = <T>(path: string, init?: RequestInit) => Promise<T>
type Profile = DraftInput['profiles'][number] & { id: number; draft_id: number }
type Rhyme = Override & { id: number; draft_id: number }
type Library = {
  projects: Project[]
  songs: SongSummary[]
  drafts: Draft[]
  revisions: (Revision & { draft_id: number })[]
  profiles: Profile[]
  overrides: Rhyme[]
}
const kinds = ['projects', 'songs', 'drafts', 'revisions', 'profiles', 'overrides'] as const
type Kind = typeof kinds[number]
const empty = (): Library => ({ projects: [], songs: [], drafts: [], revisions: [], profiles: [], overrides: [] })
type AnalysisRequest = { body: { draft_id: number; line_numbers?: number[] | null }; mode: 'analyze' | 'compare'; content: string; scaffold: string | null }
type Pending = {
  id: string
  action: string
  data: Fields
  expected: Fields | null
  sent?: boolean
  created?: [Kind, number][]
}
type State = {
  library: Library
  pending: Pending[]
  analyses: AnalysisRequest[]
  mappings: Partial<Record<Kind, Record<number, number>>>
  next: number
  downloaded: boolean
  download?: { index: number; after: number; library: Library }
}
type SyncResult = { status: 'applied' | 'conflict' | 'recovered'; value?: { id: number; drafts?: { id: number }[] }; newSong?: boolean }
export type SyncStatus = { pending: number; message: string; conflict: boolean }
let sequence = 0
let active: Workspace | undefined
export const workspace = () => active

const workerReplies = new Map<number, { resolve: (value: AnalysisReply) => void; reject: (error: Error) => void }>()
type AnalysisReply = { result: DraftAnalysis; profiles: LineProfile[]; scaffoldProfiles: LineProfile[] }
let worker: Worker | undefined
function analyze(context: AnalysisContext, mode: AnalysisJob['mode'], numbers: number[] | null): Promise<AnalysisReply> {
  if (!worker) {
    worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<AnalysisReply & { id: number; error?: string }>) => {
      const reply = workerReplies.get(data.id)
      workerReplies.delete(data.id)
      if (data.error) reply?.reject(new Error(data.error))
      else reply?.resolve(data)
    }
    worker.onerror = () => {
      for (const reply of workerReplies.values()) reply.reject(new Error('Could not start offline analysis. Try again.'))
      workerReplies.clear()
      worker?.terminate()
      worker = undefined
    }
  }
  const id = ++sequence
  return new Promise((resolve, reject) => {
    workerReplies.set(id, { resolve, reject })
    worker!.postMessage({ id, context, mode, numbers } satisfies AnalysisJob)
  })
}

function find<T extends { id: number }>(items: T[], id: number | undefined): T {
  const item = items.find(item => item.id === id)
  if (!item) throw new Error('This item is not available on this device.')
  return item
}

const rawDate = (value: string) => value.replace(/Z$/, '')
const newest = <T extends { id: number; updated_at: string }>(a: T, b: T) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id
const structure = (lib: Library, song: SongSummary) => ({
  ...song,
  drafts: lib.drafts.filter(draft => draft.song_id === song.id).sort((a, b) => a.ordinal - b.ordinal)
    .map(({ content: _content, song_id: _song, ...summary }) => summary),
})
const mutation = (action: string, data: Fields, expected: Fields | null = null, created?: Pending['created']): Pending =>
  ({ id: crypto.randomUUID(), action, data, expected, created })

export class Workspace {
  readonly key: string
  private readonly transport: Transport
  private state: Promise<State>
  private tail: Promise<unknown> = Promise.resolve()
  private running = false
  private stopped = false
  private refresh = false
  private timer?: number
  private syncTimer?: number
  private message = ''
  private conflict = false
  private changed: (status: SyncStatus, refresh?: boolean) => void

  constructor(id: string, transport: Transport, changed: Workspace['changed']) {
    this.key = 'library-v1:' + id
    this.transport = transport
    this.changed = changed
    this.state = storage().getItem(this.key).then(value => value
      ? JSON.parse(value) as State
      : { library: empty(), pending: [], analyses: [], mappings: {}, next: -1, downloaded: false })
    active = this
  }

  start() {
    window.addEventListener('online', this.resume)
    document.addEventListener('visibilitychange', this.resume)
    this.timer = window.setInterval(this.resume, 45_000)
    void this.read().then(state => this.notify(state)).catch(() => {})
    this.resume()
  }

  stop() {
    this.stopped = true
    if (active === this) active = undefined
    window.removeEventListener('online', this.resume)
    document.removeEventListener('visibilitychange', this.resume)
    window.clearInterval(this.timer)
    window.clearTimeout(this.syncTimer)
  }

  async exportPending() {
    const state = await this.read()
    return state.pending.map(op => [op.data.recovery_title, op.data.recovery_name, op.data.content]
      .filter(value => typeof value === 'string').join('\n')).filter(Boolean).join('\n\n---\n\n')
  }

  count = async () => (await this.state).pending.length
  clear = async () => { this.stop(); await this.tail.catch(() => {}); await storage().removeItem(this.key) }

  private resume = () => {
    if (document.visibilityState !== 'hidden') this.sync()
  }

  private scheduleSync() {
    window.clearTimeout(this.syncTimer)
    this.syncTimer = window.setTimeout(() => this.sync(), 750)
  }

  sync() {
    this.refresh = true
    if (!this.running && !this.stopped && navigator.onLine) void this.drain()
  }

  private notify(state: State, refresh?: boolean) {
    if (!this.stopped) this.changed({ pending: state.pending.length, message: this.message, conflict: this.conflict }, refresh)
  }

  private async read() {
    await this.tail.catch(() => {})
    return this.state
  }

  private edit<T>(fn: (state: State) => T): Promise<T> {
    const task = this.tail.catch(() => {}).then(async () => {
      if (this.stopped) throw new Error('Workspace changed.')
      const next = structuredClone(await this.state)
      const result = fn(next)
      await storage().setItem(this.key, JSON.stringify(next))
      this.state = Promise.resolve(next)
      this.notify(next)
      return result
    })
    this.tail = task
    return task
  }

  async resolveConflict() {
    if (!this.conflict) return
    await this.edit(state => { state.pending.shift() })
    this.conflict = false
    this.message = ''
    this.sync()
  }

  private wire(state: State, pending: Pending) {
    const data = { ...pending.data }
    const keys = { project_id: 'projects', song_id: 'songs', draft_id: 'drafts', recovery_song_id: 'songs' } as const
    for (const [key, table] of Object.entries(keys)) {
      if (typeof data[key] === 'number') data[key] = this.remote(state, table, data[key])
    }
    const expected = pending.expected && { ...pending.expected }
    if (expected && typeof expected.scaffold === 'number') expected.scaffold = this.remote(state, 'drafts', expected.scaffold)
    if (expected && typeof expected.project_id === 'number') expected.project_id = this.remote(state, 'projects', expected.project_id)
    if (expected?.songs) expected.songs = Object.fromEntries(Object.entries(expected.songs).map(([id, time]) => [
      this.remote(state, 'songs', +id), time,
    ]))
    return { operation_id: pending.id, action: pending.action, data, expected }
  }

  async resolvePath(path: string) {
    const match = /^(\/critiques\?draft_id=)(-\d+)(.*)$/.exec(path)
    if (!match) return path
    const remote = this.remote(await this.read(), 'drafts', Number(match[2]))
    if (remote < 0) throw new Error('Synchronize this draft before using Critique.')
    return match[1] + remote + match[3]
  }

  async serverDraft(id: number) {
    const remote = this.remote(await this.read(), 'drafts', id)
    if (remote < 0) throw new Error('Synchronize this draft before using Critique.')
    return remote
  }

  private remote(state: State, kind: Kind, id: number) {
    return state.mappings[kind]?.[id] ?? id
  }

  private async drain() {
    this.running = true
    try {
      while (!this.stopped && navigator.onLine) {
        const state = await this.read()
        const pending = state.pending[0]
        if (pending) {
          const payload = await this.edit(next => {
            const item = next.pending[0]
            item.sent = true
            return this.wire(next, item)
          })
          const response = await this.transport<SyncResult>('/mobile/v1/mutations', request('POST', payload))
          if (this.stopped) return
          if (response.status === 'conflict') {
            this.conflict = true
            this.message = 'An item changed on another device. Review the pending change before syncing.'
            this.notify(state)
            return
          }
          await this.edit(next => {
            if (response.status === 'recovered') {
              const old = Number(pending.data.draft_id)
              const replacement = response.newSong ? response.value?.drafts?.[0]?.id : response.value?.id
              if (replacement != null) {
                const local = next.library.drafts.find(draft => draft.id === old)
                if (local) next.library.drafts.push({ ...local, id: replacement, is_scaffold: Boolean(response.newSong),
                  song_id: response.newSong ? response.value!.id : local.song_id, name: local.name + ' (Recovered)' })
                for (const item of next.pending.slice(1)) {
                  if (item.data.draft_id === old && item.action === 'drafts.update' && 'content' in item.data) item.data.draft_id = replacement
                }
              }
              this.message = 'Both versions were kept. Your lyrics are in a recovered draft.'
            }
            if (pending.created && response.value) {
              for (const [kind, local] of pending.created) {
                const remote = kind === 'drafts' && pending.action === 'songs.create'
                  ? response.value.drafts?.[0]?.id : response.value.id
                if (remote != null) (next.mappings[kind] ??= {})[local] = remote
              }
            }
            next.pending.shift()
          })
          this.refresh = true
          continue
        }
        if (state.analyses.length) {
          const item = state.analyses[0]
          const draft = state.library.drafts.find(d => d.id === item.body.draft_id)
          const scaffold = state.library.drafts.find(d => d.song_id === draft?.song_id && d.is_scaffold && d.id !== draft?.id)
          if (draft?.content === item.content && (!item.scaffold || scaffold?.content === item.scaffold)) {
            const id = this.remote(state, 'drafts', item.body.draft_id)
            // Server checks the synchronized snapshot before writing profiles.
            await this.transport('/analysis/' + item.mode, request('POST', { ...item.body, draft_id: id,
              expected_content: item.content, expected_scaffold: item.scaffold })).catch(error => {
              if (![404, 409, 422].includes(status(error))) throw error
            })
          }
          await this.edit(next => { next.analyses.shift() })
          this.refresh = true
          continue
        }
        if (!this.refresh) return
        this.refresh = false
        await this.download()
      }
    } catch (error) {
      if (!this.stopped) {
        const code = status(error)
        this.conflict = [404, 409, 422].includes(code) && (await this.count()) > 0
        this.message = this.conflict
          ? 'A pending change could not be applied. Review it before continuing.'
          : code === 401 ? 'Sign in again to synchronize. Your work is saved on this device.'
          : error instanceof Error ? error.message : 'Could not synchronize. Try again when connected.'
        this.notify(await this.read())
      }
    } finally { this.running = false }
  }

  private async download() {
    await this.edit(state => {
      state.download ??= { index: 0, after: 0, library: empty() }
    })
    while (!this.stopped) {
      const state = await this.read()
      const download = state.download
      if (state.pending.length || !download) return
      const kind = kinds[download.index]
      if (!kind) {
        await this.edit(next => {
          if (next.pending.length || !next.download) return
          this.applyDownload(next, next.download.library)
          next.download = undefined
          next.downloaded = true
        })
        const complete = await this.read()
        if (complete.downloaded && !complete.download) this.notify(complete, true)
        return
      }
      if (!state.downloaded) {
        this.message = 'Downloading ' + kind + ' for offline use…'
        this.notify(state)
      }
      const page = await this.transport<Library[Kind]>('/mobile/v1/library?' + new URLSearchParams({ kind, after: String(download.after) }))
      await this.edit(next => {
        if (next.pending.length || !next.download) return
        const staging = next.download
        const rows = staging.library[kind] as { id: number }[]
        rows.push(...page)
        if (page.length < 20) {
          staging.index++
          staging.after = 0
        } else staging.after = page[page.length - 1].id
      })
    }
  }

  private applyDownload(state: State, incoming: Library) {
    const local = (kind: Kind, id: number) => {
      const match = Object.entries(state.mappings[kind] ?? {}).find(([, remote]) => remote === id)
      return match ? Number(match[0]) : id
    }
    const previous = state.library
    const drafts = incoming.drafts.map(row => ({ ...row, id: local('drafts', row.id), song_id: local('songs', row.song_id) }))
    const current = new Set(drafts.map(draft => draft.id))
    const profiles = incoming.profiles.map(row => ({ ...row, draft_id: local('drafts', row.draft_id) }))
    const profileKeys = new Set(profiles.map(p => `${p.draft_id}/${p.text_hash}/${p.analyzer_version}`))
    state.library = {
      projects: incoming.projects.map(row => ({ ...row, id: local('projects', row.id) })),
      songs: incoming.songs.map(row => ({ ...row, id: local('songs', row.id), project_id: local('projects', row.project_id) })),
      drafts,
      revisions: incoming.revisions.map(row => ({ ...row, draft_id: local('drafts', row.draft_id) })),
      profiles: [...profiles, ...previous.profiles.filter(p => p.id < 0 && current.has(p.draft_id)
        && !profileKeys.has(`${p.draft_id}/${p.text_hash}/${p.analyzer_version}`))],
      overrides: incoming.overrides.map(row => ({ ...row, draft_id: local('drafts', row.draft_id) })),
    }
    if (!this.message.startsWith('Both versions')) this.message = 'Library synchronized'
  }

  private async analysis(id: number, mode: AnalysisJob['mode'], numbers: number[] | null) {
    const state = await this.read()
    const lib = state.library
    const draft = find(lib.drafts, id)
    const scaffold = lib.drafts.find(row => row.song_id === draft.song_id && row.is_scaffold && row.id !== id)
    const input = (row: Draft): DraftInput => ({
      ...row,
      profiles: lib.profiles.filter(p => p.draft_id === row.id),
      overrides: lib.overrides.filter(r => r.draft_id === row.id),
    })
    const computed = await analyze({ draft: input(draft), scaffold: scaffold ? input(scaffold) : null }, mode, numbers)
    if (mode !== 'read') {
      await this.edit(next => {
        const persist = (id: number, profiles: LineProfile[]) => {
          for (const profile of profiles) {
            next.library.profiles = next.library.profiles.filter(p => p.draft_id !== id || p.text_hash !== profile.text_hash)
            next.library.profiles.push({ id: next.next--, draft_id: id, analyzer_version: profile.analyzer_version, text_hash: profile.text_hash, profile })
          }
        }
        persist(id, computed.profiles)
        if (scaffold) persist(scaffold.id, computed.scaffoldProfiles)
        next.analyses.push({ body: { draft_id: id, line_numbers: numbers }, mode, content: draft.content,
          scaffold: mode === 'compare' ? scaffold?.content ?? null : null })
      })
      this.sync()
    }
    return computed.result
  }

  async handle(path: string, init?: RequestInit): Promise<unknown> {
    const url = new URL(path, 'https://local.lyrisketch')
    const [, root, rawId, sub, revision] = url.pathname.split('/')
    const method = init?.method ?? 'GET'
    const id = rawId == null ? undefined : Number(rawId)
    const input = typeof init?.body === 'string' ? JSON.parse(init.body) as Fields : {}
    if (root === 'analysis') return this.analysis(Number(input.draft_id), rawId === 'compare' ? 'compare' : 'analyze', input.line_numbers as number[] | null ?? null)
    if (root === 'drafts' && sub === 'analysis') return this.analysis(id!, 'read', null)
    if (method === 'GET') {
      const state = await this.read()
      const lib = state.library
      if (root === 'projects') return [...lib.projects].sort((a, b) => a.sort - b.sort || a.id - b.id)
      if (root === 'songs' && id == null) {
        const q = url.searchParams.get('q')?.toLowerCase()
        const project = url.searchParams.get('project_id')
        return lib.songs.filter(song => (!project || +project === song.project_id)
          && (!q || song.title.toLowerCase().includes(q)
            || lib.drafts.some(draft => draft.song_id === song.id && draft.content.toLowerCase().includes(q)))).sort(newest)
      }
      if (root === 'songs') return structure(lib, find(lib.songs, id))
      if (root === 'drafts' && sub === 'revisions') return lib.revisions.filter(row => row.draft_id === id)
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
      return find(lib.drafts, id)
    }
    const result = await this.edit(state => {
      state.download = undefined
      const lib = state.library
      const now = new Date().toISOString()
      const queue = (...args: Parameters<typeof mutation>) => {
        const [action, data, expected] = args
        const last = state.pending.at(-1)
        if (action === 'drafts.update' && last?.action === action && !last.sent && last.data.draft_id === data.draft_id
          && last.data.content === expected?.content && !('name' in last.data) && !('name' in data)) {
          last.data = { ...last.data, ...data }
          return
        }
        state.pending.push(mutation(...args))
      }
      const addDraft = (song: SongSummary, content: string, scaffold: boolean) => {
        const ordinal = scaffold ? 0 : Math.max(0, ...lib.drafts.filter(d => d.song_id === song.id).map(d => d.ordinal)) + 1
        const draft: Draft = { id: state.next--, song_id: song.id, content, ordinal, updated_at: now,
          name: 'Draft ' + (ordinal + 1), is_scaffold: scaffold }
        lib.drafts.push(draft)
        lib.revisions.push({ id: state.next--, draft_id: draft.id, content, created_at: now })
        return draft
      }
      const removeDraft = (draft: Draft) => {
        lib.drafts = lib.drafts.filter(d => d.id !== draft.id)
        lib.revisions = lib.revisions.filter(r => r.draft_id !== draft.id)
        lib.overrides = lib.overrides.filter(r => r.draft_id !== draft.id)
        lib.profiles = lib.profiles.filter(p => p.draft_id !== draft.id)
      }
      const removeSong = (song: SongSummary) => {
        lib.songs = lib.songs.filter(s => s.id !== song.id)
        lib.drafts.filter(d => d.song_id === song.id).forEach(removeDraft)
      }
      if (root === 'projects') {
        if (method === 'POST') {
          const project = { id: state.next--, name: String(input.name), color: String(input.color),
            sort: Math.max(0, ...lib.projects.map(p => p.sort)) + 1 }
          lib.projects.push(project)
          queue('projects.create', input, null, [['projects', project.id]])
          return project
        }
        const project = find(lib.projects, id)
        const expected = { name: project.name, color: project.color }
        if (method === 'DELETE') {
          const songs = lib.songs.filter(s => s.project_id === id)
          queue('projects.delete', { project_id: id }, { ...expected,
            songs: Object.fromEntries(songs.map(s => [s.id, rawDate(s.updated_at)])) })
          songs.forEach(removeSong)
          lib.projects = lib.projects.filter(p => p.id !== id)
          return
        }
        queue('projects.update', { ...input, project_id: id }, expected)
        Object.assign(project, input)
        return project
      }
      if (root === 'songs') {
        if (method === 'POST' && id == null) {
          find(lib.projects, Number(input.project_id))
          const song = { id: state.next--, project_id: Number(input.project_id), title: String(input.title), updated_at: now }
          lib.songs.push(song)
          const draft = addDraft(song, '[Verse 1]\n', true)
          queue('songs.create', input, null, [['songs', song.id], ['drafts', draft.id]])
          return structure(lib, song)
        }
        const song = find(lib.songs, id)
        if (sub === 'drafts') {
          const draft = addDraft(song, input.copy_from == null ? '' : find(lib.drafts, Number(input.copy_from)).content, false)
          queue('drafts.create', { song_id: id, name: draft.name, content: draft.content }, null, [['drafts', draft.id]])
          return draft
        }
        if (method === 'DELETE') {
          queue('songs.delete', { song_id: id }, { title: song.title, project_id: song.project_id, updated_at: rawDate(song.updated_at) })
          removeSong(song)
          return
        }
        queue('songs.update', { ...input, song_id: id }, { title: song.title, project_id: song.project_id })
        Object.assign(song, input, { updated_at: now })
        return structure(lib, song)
      }
      const draft = find(lib.drafts, id)
      const song = find(lib.songs, draft.song_id)
      const params = { draft_id: id }
      if (sub === 'scaffold') {
        const scaffold = lib.drafts.find(d => d.song_id === draft.song_id && d.is_scaffold)
        queue('drafts.scaffold', params, { scaffold: scaffold?.id ?? null })
        for (const row of lib.drafts) if (row.song_id === draft.song_id) row.is_scaffold = row.id === draft.id
        return draft
      }
      if (sub === 'rhymes') {
        const old = lib.overrides.find(r => r.draft_id === id && r.align_key === input.align_key)
        queue('rhymes.set', { ...input, ...params }, { override: old ? { group: old.group_label, type: old.rhyme_type } : null })
        if (old) lib.overrides = lib.overrides.filter(r => r.id !== old.id)
        if (input.group != null || input.type != null) lib.overrides.push({ id: state.next--, draft_id: draft.id,
          align_key: String(input.align_key), group_label: input.group as string | null, rhyme_type: input.type as Override['rhyme_type'] })
        return draft
      }
      if (method === 'DELETE') {
        if (draft.is_scaffold) throw new Error('Choose another scaffold before deleting this draft.')
        queue('drafts.delete', params, { content: draft.content, name: draft.name, is_scaffold: false })
        removeDraft(draft)
        return
      }
      const content = sub === 'revisions' ? find(lib.revisions.filter(r => r.draft_id === id), Number(revision)).content : input.content
      const patch: Fields = {}
      const expected: Fields = {}
      if (typeof content === 'string' && content !== draft.content) {
        if (new TextEncoder().encode(JSON.stringify({ content, expected: draft.content })).length > 900_000) {
          throw new Error('This draft is too large to synchronize. Split it into shorter drafts.')
        }
        patch.content = content
        expected.content = typeof input.local_base_content === 'string' ? input.local_base_content : draft.content
        draft.content = content
        draft.updated_at = song.updated_at = now
        const history = lib.revisions.filter(r => r.draft_id === id)
        const last = history.at(-1)
        if (last && history.length > 1 && Date.now() - Date.parse(last.created_at) < 120_000) last.content = content
        else lib.revisions.push({ id: state.next--, draft_id: draft.id, content, created_at: now })
      }
      if (typeof input.name === 'string' && input.name !== draft.name) {
        patch.name = input.name
        expected.name = draft.name
        draft.name = input.name
      }
      if (Object.keys(patch).length) queue('drafts.update', { ...params, ...patch,
        recovery_song_id: draft.song_id, recovery_title: song.title, recovery_name: draft.name }, expected)
      return draft
    })
    this.scheduleSync()
    return sub === 'rhymes' ? this.analysis(id!, 'read', null) : result
  }
}

function request(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) }
}
function status(error: unknown) {
  return (error as { status?: number })?.status ?? 0
}
