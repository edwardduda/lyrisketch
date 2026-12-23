import type { QueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { SongDetail } from '../api/types'
import { editorBridge } from '../store'

export async function createWorkingDraft(cache: QueryClient, songId: number, source?: number) {
  await editorBridge.flush()
  const created = await api.createDraft(songId, source)
  cache.setQueryData(keys.draft(created.id), created)
  cache.setQueryData<SongDetail>(keys.song(songId), song => song && ({
    ...song, drafts: [...song.drafts.filter(d => d.id !== created.id), created],
  }))
  await cache.invalidateQueries({ queryKey: keys.song(songId) })
  return created
}
