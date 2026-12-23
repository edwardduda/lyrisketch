import { create } from 'zustand'
import type { Revision, RhymeType } from './api/types'

export type ToolId = 'critique' | 'rhyme' | 'inspector'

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
  analysisIssue: import('./lib/liveAnalysis').AnalysisIssue | null
  toolsOpen: boolean
  /** Phone tools sheet height: half keeps the lyrics in view, full is for reading results. */
  toolsSheet: 'half' | 'full'
  /** Tool shown in the tools panel. On touch, Critique makes the lyrics read-only. */
  activeTool: ToolId
  /** Line shown in the inspector: hovered lyric or cursor line, unless pinned. */
  inspectedLine: number | null
  inspectorPinned: boolean
  critiqueSelection: { draftId: number; text: string } | null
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
  analysisIssue: null,
  toolsOpen: false,
  toolsSheet: 'half',
  activeTool: 'inspector',
  inspectedLine: null,
  inspectorPinned: false,
  selectedLines: [], critiqueSelection: null,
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
      inspectorPinned: false,
      selectedLines: [], critiqueSelection: null,
      rhymeEdit: null,
    })
  },
  goBack: () => {
    const history = [...get().songHistory]
    const prev = history.pop()
    if (prev != null)
      set({ songId: prev, draftId: null, songHistory: history, critiqueSelection: null, previewRevision: null, inspectedLine: null, inspectorPinned: false, selectedLines: [], rhymeEdit: null })
  },
  setDraft: (id) =>
    set({ draftId: id, previewRevision: null, inspectedLine: null, inspectorPinned: false, selectedLines: [], critiqueSelection: null, rhymeEdit: null }),
  set: (patch) => set(patch),
}))

/** Lets toolbar/tools read and flush the live editor text without prop drilling. */
export const editorBridge = {
  getText: (_draftId?: number): string | null => null,
  flush: async (): Promise<void> => {},
  selectLine: (_line: number): void => {},
}

export function resetWorkspace() {
  useUI.setState({
    toolsOpen: false, activeTool: 'inspector', analysisIssue: null,
    projectId: null, songId: null, draftId: null, songHistory: [],
    inspectedLine: null, inspectorPinned: false, selectedLines: [], critiqueSelection: null, previewRevision: null,
    saveStatus: 'saved', savedAt: null, rhymeEdit: null,
  })
  editorBridge.getText = () => null
  editorBridge.flush = async () => {}
  editorBridge.selectLine = () => {}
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
