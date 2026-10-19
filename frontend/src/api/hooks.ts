import { useQuery } from '@tanstack/react-query'
import { api } from './client'

export const keys = {
  projects: ['projects'] as const,
  songs: (projectId: number | null, q: string) => ['songs', projectId, q] as const,
  song: (id: number) => ['song', id] as const,
  draft: (id: number) => ['draft', id] as const,
  analysis: (id: number) => ['analysis', id] as const,
  revisions: (id: number) => ['revisions', id] as const,
}

export const useProjects = () => useQuery({ queryKey: keys.projects, queryFn: api.projects })

export const useSongs = (projectId: number | null, q: string) =>
  useQuery({
    queryKey: keys.songs(projectId, q),
    queryFn: () => api.songs({ project_id: q ? undefined : (projectId ?? undefined), q }),
    enabled: projectId != null || !!q,
  })

export const useSong = (id: number | null) =>
  useQuery({ queryKey: keys.song(id ?? -1), queryFn: () => api.song(id!), enabled: id != null })

export const useDraft = (id: number | null) =>
  useQuery({
    queryKey: keys.draft(id ?? -1),
    queryFn: () => api.draft(id!),
    enabled: id != null,
    staleTime: Infinity, // the editor owns live text; refetch only on explicit invalidation
  })

export const useAnalysis = (id: number | null) =>
  useQuery({
    queryKey: keys.analysis(id ?? -1),
    queryFn: () => api.analysis(id!),
    enabled: id != null,
  })

export const useRevisions = (id: number | null) =>
  useQuery({
    queryKey: keys.revisions(id ?? -1),
    queryFn: () => api.revisions(id!),
    enabled: id != null,
  })
