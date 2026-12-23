import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Cloud,
  CloudAlert,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import { ScansionLoader } from './ScansionLoader'
import type { Draft, SongDetail } from '../api/types'
import { relativeTime } from '../lib/format'
import { useFloatingPanel } from '../lib/useFloatingPanel'
import { ProjectPicker } from './ProjectPicker'
import { useDelete } from '../lib/useDelete'
import { isIOS } from '../native/platform'
import { useUI } from '../store'

function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(t)
  }, [ms])
  return now
}

export function TopBar({ song, draft }: { song: SongDetail; draft: Draft | undefined }) {
  const qc = useQueryClient()
  const { saveStatus, savedAt, songHistory, goBack, sidebarOpen, toolsOpen, set } =
    useUI()
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(song.title)
  const [menuOpen, setMenuOpen] = useState(false)
  const [moving, setMoving] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const { ref: menuPanelRef, style: menuStyle } = useFloatingPanel(menuOpen, menuRef, 'right')
  const now = useNow()
  const { deleteSong } = useDelete()

  useEffect(() => setTitle(song.title), [song.title])

  useEffect(() => {
    if (!menuOpen) return
    const close = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [menuOpen])

  const refreshSong = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: keys.song(song.id) }),
      qc.invalidateQueries({ queryKey: ['songs'] }),
    ])

  const rename = async () => {
    setEditing(false)
    const next = title.trim()
    if (!next || next === song.title) return setTitle(song.title)
    await api.updateSong(song.id, { title: next })
    refreshSong()
  }

  const action = async (fn: () => Promise<unknown>) => {
    setMenuOpen(false)
    await fn()
  }

  const status =
    saveStatus === 'saving'
      ? { icon: <span aria-hidden="true"><ScansionLoader size="sm" feet={2} label="Saving" /></span>, text: 'Saving…' }
      : saveStatus === 'dirty'
        ? { icon: <Cloud size={18} />, text: 'Unsaved changes' }
        : saveStatus === 'error'
          ? { icon: <CloudAlert size={18} />, text: 'Save failed, retrying on next edit' }
          : { icon: <Cloud size={18} />, text: isIOS ? "Saved on device" : `Saved ${relativeTime(savedAt, now)}` }

  return (
    <header className="topbar">
      {!sidebarOpen && (
        <button
          className="icon-btn sidebar-toggle"
          onClick={() => set({ sidebarOpen: true, ...(window.matchMedia('(max-width: 820px)').matches ? { toolsOpen: false } : {}) })}
          aria-label="Show sidebar"
          aria-expanded={sidebarOpen}
          aria-controls="song-sidebar"
        >
          <PanelLeft size={18} />
        </button>
      )}
      <button
        className="icon-btn back-btn"
        onClick={goBack}
        disabled={!songHistory.length}
        aria-label="Back to previous song"
      >
        <ArrowLeft size={20} strokeWidth={1.6} />
      </button>
      <div className="title-block">
        <div className="title-row">
          {editing ? (
            <input
              className="title-input"
              aria-label="Song title"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={rename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') rename()
                if (e.key === 'Escape') {
                  setTitle(song.title)
                  setEditing(false)
                }
              }}
            />
          ) : (
            <h1 className="song-heading" onDoubleClick={() => setEditing(true)}>
              {song.title}
            </h1>
          )}
        </div>
        <ProjectPicker song={song} open={moving} setOpen={setMoving} />
      </div>

      <div className="save-state" role="status" title={draft ? status.text : undefined}>
        {draft && status.icon}
        <span>{draft ? status.text : ''}</span>
      </div>
      <span className="divider" />
      <div className="menu-anchor song-menu" ref={menuRef}>
        <button className="icon-btn boxed" onClick={() => setMenuOpen(!menuOpen)} aria-label="Song actions" aria-haspopup="menu" aria-expanded={menuOpen}>
          <MoreHorizontal size={18} />
        </button>
        {menuOpen && (
          <div className="menu" role="menu" ref={menuPanelRef} style={menuStyle}>
            <button onClick={() => { setMenuOpen(false); setEditing(true) }}>Rename song</button>
            <button onClick={() => { setMenuOpen(false); setMoving(true) }}>Move to project</button>
            <hr />
            <button
              className="danger"
              onClick={() => action(() => deleteSong(song))}
            >
              Delete song
            </button>
          </div>
        )}
      </div>
      {!toolsOpen && (
        <button
          className="tools-btn"
          onClick={() => {
            const active = document.activeElement
            if (isIOS && active instanceof HTMLElement && active.isContentEditable) active.blur()
            set({ toolsOpen: true, ...(window.matchMedia('(max-width: 820px)').matches ? { sidebarOpen: false } : {}) })
          }}
          aria-expanded={toolsOpen}
          aria-controls="song-tools"
        >
          <PanelRight size={16} /> Tools
        </button>
      )}
    </header>
  )
}
