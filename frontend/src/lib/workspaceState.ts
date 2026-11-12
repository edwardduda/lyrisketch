import type { Draft, Project, SongDetail, SongSummary } from '../api/types'

export interface Resource<T> {
  data: T | undefined
  isError: boolean
  refetch: () => unknown
}
export type WorkspaceState =
  | { kind: 'loading'; label: string }
  | { kind: 'error'; label: string; retry: () => unknown }
  | { kind: 'empty'; label: string }
  | { kind: 'no-drafts'; label: string }
  | { kind: 'ready'; draft: Draft }

/** Missing data is only empty once the relevant request has succeeded. Disabled
 * dependent queries are intentionally covered by their upstream selection step. */
export function resolveWorkspaceState(input: {
  projectId: number | null; songId: number | null
  projects: Resource<Project[]>; songs: Resource<SongSummary[]>
  song: Resource<SongDetail>; draft: Resource<Draft>
}): WorkspaceState {
  const { projectId, songId, projects, songs, song, draft } = input
  const missing = (query: Resource<unknown>, label: string): WorkspaceState => query.isError
    ? { kind: 'error', label: `Could not load ${label}.`, retry: query.refetch }
    : { kind: 'loading', label: `Loading ${label}` }
  if (songId == null) {
    if (!projects.data) return missing(projects, 'projects')
    if (!projects.data.length) return { kind: 'empty', label: 'Create a project with the + next to Projects to get started.' }
    if (projectId == null) return { kind: 'loading', label: 'Opening workspace' }
    if (!songs.data) return missing(songs, 'songs')
    if (!songs.data.length) return { kind: 'empty', label: 'Choose a song, or press + next to Works to start a new one.' }
    return { kind: 'loading', label: 'Opening song' }
  }
  if (!song.data) return missing(song, 'song')
  if (!song.data.drafts.length) return { kind: 'no-drafts', label: 'This song has no drafts yet.' }
  if (!draft.data) return missing(draft, 'draft')
  return { kind: 'ready', draft: draft.data }
}
