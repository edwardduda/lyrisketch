import type {
  Draft,
  DraftAnalysis,
  Project,
  Revision,
  RhymeType,
  SongDetail,
  SongSummary,
} from './types'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const OFFLINE_MESSAGE =
  "Can't reach the LyriSketch API. Start it with: uv run uvicorn api.main:app --port 8000"

/** Fired whenever a request finds the API unreachable, so the app can show it at once. */
export const OFFLINE_EVENT = 'songcraft:api-offline'

function offline(): ApiError {
  window.dispatchEvent(new Event(OFFLINE_EVENT))
  return new ApiError(0, OFFLINE_MESSAGE)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    })
  } catch {
    throw offline()
  }
  if (!res.ok) {
    let detail: string | null = null
    try {
      detail = (await res.json()).detail ?? null
    } catch {
      /* non-JSON error body */
    }
    // The Vite dev proxy answers with a bare 5xx when the API process isn't running.
    if (detail == null && res.status >= 500) throw offline()
    throw new ApiError(res.status, detail ?? res.statusText)
  }
  return res.status === 204 ? (undefined as T) : res.json()
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
})

export interface AnalyzeBody {
  draft_id: number
  content?: string
  line_numbers?: number[] | null
}

export const api = {
  health: () => request<{ ok: boolean }>('/health'),
  projects: () => request<Project[]>('/projects'),
  createProject: (name: string, color: string) =>
    request<Project>('/projects', json('POST', { name, color })),
  updateProject: (id: number, patch: { name?: string; color?: string }) =>
    request<Project>(`/projects/${id}`, json('PATCH', patch)),
  deleteProject: (id: number) => request<void>(`/projects/${id}`, json('DELETE')),

  songs: (params: { project_id?: number; q?: string }) => {
    const qs = new URLSearchParams()
    if (params.project_id != null) qs.set('project_id', String(params.project_id))
    if (params.q) qs.set('q', params.q)
    return request<SongSummary[]>(`/songs?${qs}`)
  },
  song: (id: number) => request<SongDetail>(`/songs/${id}`),
  createSong: (project_id: number, title: string) =>
    request<SongDetail>('/songs', json('POST', { project_id, title })),
  updateSong: (id: number, patch: { title?: string; project_id?: number }) =>
    request<SongDetail>(`/songs/${id}`, json('PATCH', patch)),
  deleteSong: (id: number) => request<void>(`/songs/${id}`, json('DELETE')),

  draft: (id: number) => request<Draft>(`/drafts/${id}`),
  createDraft: (song_id: number, copy_from?: number) =>
    request<Draft>(`/songs/${song_id}/drafts`, json('POST', { copy_from })),
  saveDraft: (id: number, patch: { content?: string; name?: string }) =>
    request<Draft>(`/drafts/${id}`, json('PUT', patch)),
  deleteDraft: (id: number) => request<void>(`/drafts/${id}`, json('DELETE')),
  makeScaffold: (id: number) => request<Draft>(`/drafts/${id}/scaffold`, json('POST')),
  revisions: (id: number) => request<Revision[]>(`/drafts/${id}/revisions`),
  restoreRevision: (id: number, rev: number) =>
    request<Draft>(`/drafts/${id}/revisions/${rev}/restore`, json('POST')),

  analysis: (id: number) => request<DraftAnalysis>(`/drafts/${id}/analysis`),
  analyze: (body: AnalyzeBody) =>
    request<DraftAnalysis>('/analysis/analyze', json('POST', body)),
  compare: (body: AnalyzeBody) =>
    request<DraftAnalysis>('/analysis/compare', json('POST', body)),
  editRhyme: (id: number, align_key: string, group: string | null, type: RhymeType | null) =>
    request<DraftAnalysis>(`/drafts/${id}/rhymes`, json('PUT', { align_key, group, type })),
}
