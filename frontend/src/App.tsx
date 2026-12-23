import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, History, PanelLeft, PanelRight, RotateCcw, ServerOff } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api, OFFLINE_EVENT } from './api/client'
import { useAuth } from './auth/AuthContext'
import { keys, useDraft, useProjects, useSong, useSongs } from './api/hooks'
import { DraftStrip } from './components/DraftStrip'
import { RhymePopover } from './components/RhymePopover'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { ToolsPanel } from './components/ToolsPanel'
import { ScansionLoader } from './components/ScansionLoader'
import { QueryNotice } from './components/QueryNotice'
import { resolveWorkspaceState } from './lib/workspaceState'
import { TopBar } from './components/TopBar'
import { LyricEditor } from './editor/LyricEditor'
import { clockTime } from './lib/format'
import { isSectionHeader } from './lib/lyrics'
import { isIOS } from './native/platform'
import { applySettings } from './settings'
import { useUI } from './store'
import type { SongDetail, Project, SongSummary } from './api/types'

const EMPTY_PROJECTS: Project[] = []
const EMPTY_SONGS: SongSummary[] = []

function CreateFirstDraft({ song }: { song: SongDetail }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const create = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const created = await api.createDraft(song.id)
      qc.setQueryData(keys.draft(created.id), created)
      qc.setQueryData<SongDetail>(keys.song(song.id), current => current && ({
        ...current, drafts: [...current.drafts.filter(d => d.id !== created.id), created],
      }))
      await qc.invalidateQueries({ queryKey: keys.song(song.id) })
      if (useUI.getState().songId === song.id) useUI.getState().setDraft(created.id)
    } catch { setError('Could not create a draft. Please try again.') }
    finally { setBusy(false) }
  }
  return <>
    <button className="primary-btn" disabled={busy} onClick={() => void create()}>{busy ? <ScansionLoader size="sm" label="Creating draft" /> : 'Create a draft'}</button>
    {error && <p role="alert" className="tool-error">{error}</p>}
  </>
}

function RevisionPreview({ draftId, onRestored }: { draftId: number; onRestored: () => void }) {
  const qc = useQueryClient()
  const { previewRevision, set } = useUI()
  if (!previewRevision) return null
  const restore = async () => {
    const draft = await api.restoreRevision(draftId, previewRevision.id)
    qc.setQueryData(keys.draft(draftId), draft)
    qc.invalidateQueries({ queryKey: keys.revisions(draftId) })
    if (useUI.getState().draftId === draftId) {
      set({ previewRevision: null, saveStatus: 'saved', savedAt: draft.updated_at })
      onRestored()
    }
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
        {isIOS
          ? <><strong>Working offline.</strong> Lyrics save on this device. Critique is available when connected.</>
          : <><strong>Can't reach your workspace.</strong> Saving and analysis are paused. Check your connection; this page reconnects on its own.</>}
      </div>
    </div>
  )
}

export default function App({ syncStatus }: { syncStatus?: ReactNode }) {
  const { signingOut } = useAuth()
  // Select only what App renders: a whole-store subscription would re-render the editor on
  // every selection change, and TipTap re-applies its state on each render, which fights an
  // in-progress drag selection.
  const { projectId, songId, draftId, setDraft, sidebarOpen, toolsOpen, toolsSheet, activeTool, previewRevision, set } =
    useUI(
      useShallow((s) => ({
        projectId: s.projectId,
        songId: s.songId,
        draftId: s.draftId,
        setDraft: s.setDraft,
        sidebarOpen: s.sidebarOpen,
        toolsOpen: s.toolsOpen,
        toolsSheet: s.toolsSheet,
        activeTool: s.activeTool,
        previewRevision: s.previewRevision,
        set: s.set,
      })),
    )
  const qc = useQueryClient()
  const projectsQuery = useProjects()
  const songsQuery = useSongs(projectId, '')
  const songQuery = useSong(songId)
  const projects = projectsQuery.data ?? EMPTY_PROJECTS
  const songs = songsQuery.data ?? EMPTY_SONGS
  const song = songQuery.data
  const incomingSummary = songs.find(s => s.id === songId) ?? qc.getQueriesData<SongSummary[]>({ queryKey: ['songs'] })
    .flatMap(([, entries]) => entries ?? []).find(s => s.id === songId)
  const effectiveDraftId = song?.drafts.find(d => d.id === draftId)?.id ?? song?.drafts[0]?.id ?? null
  const draftQuery = useDraft(effectiveDraftId)
  const draft = draftQuery.data
  const workspace = resolveWorkspaceState({ projectId, songId, projects: projectsQuery, songs: songsQuery, song: songQuery, draft: draftQuery })
  const canvasRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (canvasRef.current) canvasRef.current.scrollTop = 0
  }, [songId, effectiveDraftId])
  const [epoch, setEpoch] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => applySettings(), [])
  // Each time tools reopen, the phone sheet starts at half height with the lyrics in view.
  useEffect(() => { if (!toolsOpen) set({ toolsSheet: 'half' }) }, [toolsOpen, set])
  const { offline } = useApiStatus()

  // Open the first project and its most recent song on startup.
  useEffect(() => {
    if (projectId == null && projects.length) useUI.getState().selectProject(projects[0].id)
  }, [projectId, projects])

  useEffect(() => {
    if (songId == null && songs.length) useUI.getState().openSong(songs[0].id)
  }, [songId, songs])

  // Query the fallback immediately, then synchronize before controls can be used.
  useLayoutEffect(() => {
    if (draftId !== effectiveDraftId) setDraft(effectiveDraftId)
  }, [draftId, effectiveDraftId, setDraft])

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
    <div inert={signingOut} className={`app${sidebarOpen ? '' : ' no-sidebar'}${toolsOpen ? '' : ' no-tools'}${toolsSheet === 'full' ? ' sheet-full' : ''}`}>
      {sidebarOpen && (
        <>
          <Sidebar onOpenSettings={() => setSettingsOpen(true)} />
          <div className="scrim left" onClick={() => set({ sidebarOpen: false })} />
        </>
      )}
      <main className="main">
        {offline && <OfflineBanner />}
        {song ? <TopBar key={`topbar-${song.id}-${effectiveDraftId}`} song={song} draft={draft} /> : (
          <header className="topbar pending-topbar">
            {!sidebarOpen && <button className="icon-btn sidebar-toggle" aria-label="Show sidebar" aria-controls="song-sidebar" aria-expanded={sidebarOpen} onClick={() => set({ sidebarOpen: true, ...(window.matchMedia('(max-width: 820px)').matches ? { toolsOpen: false } : {}) })}><PanelLeft size={18} /></button>}
            <button className="icon-btn back-btn" disabled={!useUI.getState().songHistory.length} onClick={() => useUI.getState().goBack()} aria-label="Back to previous song"><ArrowLeft size={20} strokeWidth={1.6} /></button>
            <div className="title-block"><h1 className="song-heading">{incomingSummary?.title ?? (songId == null ? 'LyriSketch' : 'Opening song…')}</h1></div>
            {!toolsOpen && <button className="tools-btn" onClick={() => set({ toolsOpen: true, ...(window.matchMedia('(max-width: 820px)').matches ? { sidebarOpen: false } : {}) })} aria-expanded={false} aria-controls="song-tools"><PanelRight size={16} /> Tools</button>}
          </header>
        )}
        <div className="workspace">
          <div className="canvas" ref={canvasRef} aria-busy={workspace.kind === 'loading'}>
            {song && songQuery.isError && <QueryNotice query={songQuery} label="song" />}
            {draft && draftQuery.isError && <QueryNotice query={draftQuery} label="draft" />}
            {workspace.kind === 'ready' ? (
              <div className="workspace-reveal" key={`${workspace.draft.id}:${epoch}`}>
                {previewRevision && effectiveDraftId != null
                  ? <RevisionPreview draftId={effectiveDraftId} onRestored={() => setEpoch(e => e + 1)} />
                  : <LyricEditor draft={workspace.draft} />}
              </div>
            ) : (
              <div className="canvas-state">
                {workspace.kind === 'loading' ? <ScansionLoader label={workspace.label} /> : <>
                  <p role={workspace.kind === 'error' ? 'alert' : undefined}>{workspace.label}</p>
                  {workspace.kind === 'error' && <button className="primary-btn" onClick={() => void workspace.retry()}>Retry</button>}
                  {workspace.kind === 'no-drafts' && song && <CreateFirstDraft key={song.id} song={song} />}
                </>}
              </div>
            )}
          </div>
          {toolsOpen && <>
            <div className="scrim right" onClick={() => set({ toolsOpen: false })} />
            <ToolsPanel key={effectiveDraftId ?? `song-${songId}`} draft={draft} open={activeTool} setOpen={id => set({ activeTool: id })}
              loading={workspace.kind === 'loading'} unavailable={workspace.kind === 'error' ? 'The draft is unavailable. Retry loading it in the workspace.' : undefined} />
          </>}
        </div>
        <DraftStrip draft={draft} key={`strip-${songId}-${effectiveDraftId}`} song={song} activeDraftId={effectiveDraftId} />
        {syncStatus}
      </main>
      <RhymePopover />
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
