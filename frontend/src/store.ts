import { create } from 'zustand'
import type { Revision, RhymeType } from './api/types'

export type SaveStatus = 'saved' | 'saving' | 'dirty' | 'error'

export interface RhymeEditTarget {
  alignKey: string
  group: string | null
  type: RhymeType | null
  x: number
  y: number
}

interface UIState {
  projectId: number | null
  songId: number | null
  draftId: number | null
  songHistory: number[]
  sidebarOpen: boolean
  toolsOpen: boolean
  /** Line shown in the inspector: last hovered analyzed line or the cursor line. Sticky. */
  inspectedLine: number | null
  selectedLines: number[]
  previewRevision: Revision | null
  saveStatus: SaveStatus
  savedAt: string | null
  rhymeEdit: RhymeEditTarget | null

  selectProject: (id: number) => void
  openSong: (id: number, projectId?: number) => void
  goBack: () => void
  setDraft: (id: number | null) => void
  set: (patch: Partial<UIState>) => void
}

export const useUI = create<UIState>((set, get) => ({
  projectId: null,
  songId: null,
  draftId: null,
  songHistory: [],
  sidebarOpen: true,
  toolsOpen: true,
  inspectedLine: null,
  selectedLines: [],
  previewRevision: null,
  saveStatus: 'saved',
  savedAt: null,
  rhymeEdit: null,

  selectProject: (id) => set({ projectId: id }),
  openSong: (id, projectId) => {
    const { songId, songHistory } = get()
    if (id === songId) return
    set({
      songId: id,
      draftId: null,
      projectId: projectId ?? get().projectId,
      songHistory: songId ? [...songHistory, songId].slice(-20) : songHistory,
      previewRevision: null,
      inspectedLine: null,
      selectedLines: [],
      rhymeEdit: null,
    })
  },
  goBack: () => {
    const history = [...get().songHistory]
    const prev = history.pop()
    if (prev != null)
      set({ songId: prev, draftId: null, songHistory: history, previewRevision: null, inspectedLine: null })
  },
  setDraft: (id) =>
    set({ draftId: id, previewRevision: null, inspectedLine: null, selectedLines: [], rhymeEdit: null }),
  set: (patch) => set(patch),
}))

/** Lets toolbar/tools read and flush the live editor text without prop drilling. */
export const editorBridge = {
  getText: (): string | null => null,
  flush: async (): Promise<void> => {},
}

/** Opens the rhyme group/type popover for a line (from a chip or the line inspector). */
export function openRhymeEditor(
  alignKey: string,
  group: string | null,
  type: string | null | undefined,
  at: { x: number; y: number },
) {
  useUI.getState().set({
    rhymeEdit: { alignKey, group, type: (type || null) as RhymeType | null, ...at },
  })
}
