import { useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { Draft, Project, SongDetail, SongSummary } from '../api/types'
import { useUI } from '../store'

/** Confirmed deletes for songs and projects that keep the open song/project valid. */
export function useDelete() {
  const qc = useQueryClient()

  const forgetSongs = (ids: Set<number>) => {
    // Drop them from cached lists first, so nothing auto-opens a song that no longer exists.
    qc.setQueriesData<SongSummary[]>({ queryKey: ['songs'] }, (old) =>
      old?.filter((s) => !ids.has(s.id)),
    )
    const { songId, songHistory } = useUI.getState()
    useUI.setState({
      songHistory: songHistory.filter((id) => !ids.has(id)),
      ...(songId != null && ids.has(songId)
        ? { songId: null, draftId: null, previewRevision: null, rhymeEdit: null }
        : {}),
    })
    const draftIds = new Set<number>()
    for (const id of ids) {
      qc.getQueryData<SongDetail>(keys.song(id))?.drafts.forEach((d) => draftIds.add(d.id))
    }
    for (const [, draft] of qc.getQueriesData<Draft>({ queryKey: ['draft'] })) {
      if (draft && ids.has(draft.song_id)) draftIds.add(draft.id)
    }
    for (const id of draftIds) {
      qc.removeQueries({ queryKey: keys.draft(id) })
      qc.removeQueries({ queryKey: keys.analysis(id) })
      qc.removeQueries({ queryKey: keys.overrides(id) })
      qc.removeQueries({ queryKey: keys.revisions(id) })
    }
    for (const id of ids) qc.removeQueries({ queryKey: keys.song(id) })
  }

  const deleteSong = async (song: Pick<SongSummary, 'id' | 'title'>) => {
    if (!window.confirm(`Delete "${song.title}" and all of its drafts? This can't be undone.`))
      return false
    await api.deleteSong(song.id)
    forgetSongs(new Set([song.id]))
    await qc.invalidateQueries({ queryKey: ['songs'] })
    return true
  }

  const deleteProject = async (project: Project, projects: Project[]) => {
    const songs = await api.songs({ project_id: project.id })
    const what = songs.length
      ? ` and its ${songs.length} song${songs.length === 1 ? '' : 's'}`
      : ''
    if (!window.confirm(`Delete the project "${project.name}"${what}? This can't be undone.`))
      return false
    await api.deleteProject(project.id)
    qc.setQueryData<Project[]>(keys.projects, (old) => old?.filter((p) => p.id !== project.id))
    forgetSongs(new Set(songs.map((s) => s.id)))
    if (useUI.getState().projectId === project.id) {
      const next = projects.find((p) => p.id !== project.id)
      useUI.setState({ projectId: next?.id ?? null })
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: keys.projects }),
      qc.invalidateQueries({ queryKey: ['songs'] }),
    ])
    return true
  }

  return { deleteSong, deleteProject }
}
