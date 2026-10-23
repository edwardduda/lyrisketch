import { useQuery, useQueryClient } from '@tanstack/react-query'
import { History, PanelLeft, RotateCcw, ServerOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api, OFFLINE_EVENT } from './api/client'
import { useAuth } from './auth/AuthContext'
import { keys, useDraft, useProjects, useSong, useSongs } from './api/hooks'
import { DraftStrip } from './components/DraftStrip'
import { RhymePopover } from './components/RhymePopover'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { ToolsPanel, type ToolId } from './components/ToolsPanel'
import { ScansionLoader } from './components/ScansionLoader'
import { TopBar } from './components/TopBar'
import { LyricEditor } from './editor/LyricEditor'
import { clockTime } from './lib/format'
import { isSectionHeader } from './lib/lyrics'
import { applySettings } from './settings'
import { useUI } from './store'

function RevisionPreview({ draftId, onRestored }: { draftId: number; onRestored: () => void }) {
  const qc = useQueryClient()
  const { previewRevision, set } = useUI()
  if (!previewRevision) return null
  const restore = async () => {
    const draft = await api.restoreRevision(draftId, previewRevision.id)
    qc.setQueryData(keys.draft(draftId), draft)
    qc.invalidateQueries({ queryKey: keys.revisions(draftId) })
    set({ previewRevision: null, saveStatus: 'saved', savedAt: draft.updated_at })
    onRestored()
  }
  return (
    <div className="preview">
      <div className="preview-banner">
        <History size={16} />
        <span>Viewing revision from {clockTime(previewRevision.created_at)}</span>
        <button className="text-btn" onClick={() => set({ previewRevision: null })}>
          Back to current
        </button>
        <button className="primary-btn" onClick={restore}>
          <RotateCcw size={14} /> Restore
        </button>
      </div>
      <div className="lyric-doc readonly">
        {previewRevision.content.split('\n').map((line, i) => (
          <p key={i} className={`lyric-line${isSectionHeader(line) ? ' section-header' : ''}`}>
            {line || ' '}
          </p>
        ))}
      </div>
    </div>
  )
}

/** Polls the API so a stopped server shows up as a clear message instead of dead tools. */
function useApiStatus() {
  const qc = useQueryClient()
  const health = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    retry: false,
    refetchInterval: (q) => (q.state.status === 'error' ? 3000 : 30_000),
    refetchOnWindowFocus: true,
  })
  const { refetch } = health
  useEffect(() => {
    const recheck = () => refetch()
    window.addEventListener(OFFLINE_EVENT, recheck)
    return () => window.removeEventListener(OFFLINE_EVENT, recheck)
  }, [refetch])
  const wasOffline = useRef(false)
  useEffect(() => {
    if (health.isError) wasOffline.current = true
    else if (health.isSuccess && wasOffline.current) {
      wasOffline.current = false
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'health' })
    }
  }, [health.isError, health.isSuccess, qc])
  return { offline: health.isError, checking: health.isPending }
}

function OfflineBanner() {
  return (
    <div className="offline-banner" role="alert">
      <ServerOff size={18} />
      <div>
        <strong>Can't reach your workspace.</strong> Saving and analysis are paused. Check
        your connection; this page reconnects on its own.
      </div>
    </div>
  )
}

export default function App() {
  const { signingOut } = useAuth()
  // Select only what App renders: a whole-store subscription would re-render the editor on
  // every selection change, and TipTap re-applies its state on each render, which fights an
  // in-progress drag selection.
  const { projectId, songId, draftId, setDraft, sidebarOpen, toolsOpen, previewRevision, set } =
    useUI(
      useShallow((s) => ({
        projectId: s.projectId,
        songId: s.songId,
        draftId: s.draftId,
        setDraft: s.setDraft,
        sidebarOpen: s.sidebarOpen,
        toolsOpen: s.toolsOpen,
        previewRevision: s.previewRevision,
        set: s.set,
      })),
    )
  const { data: projects = [] } = useProjects()
  const { data: songs = [] } = useSongs(projectId, '')
  const { data: song } = useSong(songId)
  const { data: draft } = useDraft(draftId)
  const [openTool, setOpenTool] = useState<ToolId>('analyze')
  const [epoch, setEpoch] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => applySettings(), [])
  const { offline, checking } = useApiStatus()

  // Open the first project and its most recent song on startup.
  useEffect(() => {
    if (projectId == null && projects.length) useUI.getState().selectProject(projects[0].id)
  }, [projectId, projects])

  useEffect(() => {
    if (songId == null && songs.length) useUI.getState().openSong(songs[0].id)
  }, [songId, songs])

  useEffect(() => {
    if (song && (draftId == null || !song.drafts.some((d) => d.id === draftId))) {
      setDraft(song.drafts[0]?.id ?? null)
    }
  }, [song, draftId, setDraft])

  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 820px)')
    const compact = window.matchMedia('(max-width: 1180px)')
    const collapseSidebar = () => {
      if (narrow.matches) set({ sidebarOpen: false })
    }
    const collapseTools = () => {
      if (compact.matches) set({ toolsOpen: false })
    }
    collapseSidebar()
    collapseTools()
    narrow.addEventListener('change', collapseSidebar)
    compact.addEventListener('change', collapseTools)
    const resize = () => {
      const height = window.visualViewport?.height ?? window.innerHeight
      document.documentElement.style.setProperty('--app-height', `${height}px`)
    }
    resize()
    window.visualViewport?.addEventListener('resize', resize)
    window.addEventListener('resize', resize)
    return () => {
      narrow.removeEventListener('change', collapseSidebar)
      compact.removeEventListener('change', collapseTools)
      window.visualViewport?.removeEventListener('resize', resize)
      window.removeEventListener('resize', resize)
      document.documentElement.style.removeProperty('--app-height')
    }
  }, [set])

  useEffect(() => {
    const closePanels = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useUI.getState().rhymeEdit || settingsOpen) return
      if (window.matchMedia('(max-width: 1180px)').matches) set({ toolsOpen: false })
      if (window.matchMedia('(max-width: 820px)').matches) set({ sidebarOpen: false })
    }
    document.addEventListener('keydown', closePanels)
    return () => document.removeEventListener('keydown', closePanels)
  }, [set, settingsOpen])

  return (
    <div inert={signingOut} className={`app${sidebarOpen ? '' : ' no-sidebar'}${toolsOpen ? '' : ' no-tools'}`}>
      {sidebarOpen && (
        <>
          <Sidebar onOpenSettings={() => setSettingsOpen(true)} />
          <div className="scrim left" onClick={() => set({ sidebarOpen: false })} />
        </>
      )}
      <main className="main">
        {offline && <OfflineBanner />}
        {song ? (
          <>
            <TopBar song={song} draft={draft} />
            <div className="workspace">
              <div className="canvas">
                {previewRevision && draftId != null ? (
                  <RevisionPreview draftId={draftId} onRestored={() => setEpoch((e) => e + 1)} />
                ) : draft ? (
                  <LyricEditor key={`${draft.id}:${epoch}`} draft={draft} />
                ) : (
                  <div className="canvas-empty"><ScansionLoader label="Loading draft" /></div>
                )}
              </div>
              {toolsOpen && (
                <>
                  <div className="scrim right" onClick={() => set({ toolsOpen: false })} />
                  <ToolsPanel draft={draft} open={openTool} setOpen={setOpenTool} />
                </>
              )}
            </div>
            <DraftStrip song={song} />
          </>
        ) : (
          <>
            <header className="topbar empty-topbar">
              {!sidebarOpen && (
                <button
                  className="icon-btn"
                  aria-label="Show sidebar"
                  aria-controls="song-sidebar"
                  aria-expanded={sidebarOpen}
                  onClick={() => set({ sidebarOpen: true })}
                >
                  <PanelLeft size={18} />
                </button>
              )}
              <span className="song-heading">LyriSketch</span>
            </header>
            <div className="canvas-empty">
              {offline || checking
                ? ''
                : projects.length
                  ? 'Choose a song, or press + next to Works to start a new one.'
                  : 'Create a project with the + next to Projects to get started.'}
            </div>
          </>
        )}
      </main>
      <RhymePopover />
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
