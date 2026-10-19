import { useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { Project } from '../api/types'
import { useUI } from '../store'

/** Project renames and moving songs between projects. */
export function useProjectActions() {
  const qc = useQueryClient()

  const renameProject = async (project: Project, name: string) => {
    const next = name.trim()
    if (!next || next === project.name) return
    qc.setQueryData<Project[]>(keys.projects, (old) =>
      old?.map((p) => (p.id === project.id ? { ...p, name: next } : p)),
    )
    try {
      await api.updateProject(project.id, { name: next })
    } finally {
      qc.invalidateQueries({ queryKey: keys.projects })
    }
  }

  const moveSong = async (songId: number, projectId: number) => {
    await api.updateSong(songId, { project_id: projectId })
    // Follow the open song into its new project so it stays visible in the list.
    if (useUI.getState().songId === songId) useUI.getState().selectProject(projectId)
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['songs'] }),
      qc.invalidateQueries({ queryKey: keys.song(songId) }),
    ])
  }

  return { renameProject, moveSong }
}

/** dataTransfer type for dragging a song row onto a project folder. */
export const SONG_DRAG_TYPE = 'application/x-songcraft-song'
