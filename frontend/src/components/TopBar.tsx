import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Cloud,
  CloudAlert,
  Copy,
  Link2,
  Loader,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Pencil,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { Draft, SongDetail } from '../api/types'
import { relativeTime } from '../lib/format'
import { ProjectPicker } from './ProjectPicker'
import { useDelete } from '../lib/useDelete'
import { editorBridge, useUI } from '../store'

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
  const { saveStatus, savedAt, songHistory, goBack, sidebarOpen, toolsOpen, set, setDraft } =
    useUI()
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(song.title)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const now = useNow()
  const { deleteSong } = useDelete()

  useEffect(() => setTitle(song.title), [song.title])

  useEffect(() => {
    if (!menuOpen) return
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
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

  const share = async () => {
    const text = editorBridge.getText() ?? draft?.content ?? ''
    await navigator.clipboard.writeText(`${song.title}\n\n${text.trim()}\n`)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  const action = async (fn: () => Promise<unknown>) => {
    setMenuOpen(false)
    await fn()
  }

  const status =
    saveStatus === 'saving'
      ? { icon: <Loader size={18} className="spin" />, text: 'Saving…' }
      : saveStatus === 'dirty'
        ? { icon: <Cloud size={18} />, text: 'Unsaved changes' }
        : saveStatus === 'error'
          ? { icon: <CloudAlert size={18} />, text: 'Save failed, retrying on next edit' }
          : { icon: <Cloud size={18} />, text: `Saved ${relativeTime(savedAt, now)}` }

  return (
    <header className="topbar">
      {!sidebarOpen && (
        <button className="icon-btn" onClick={() => set({ sidebarOpen: true })} aria-label="Show sidebar">
          <PanelLeft size={18} />
        </button>
      )}
      <button
        className="icon-btn"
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
          <button className="icon-btn small" onClick={() => setEditing(true)} aria-label="Rename song">
            <Pencil size={15} strokeWidth={1.6} />
          </button>
        </div>
        <ProjectPicker song={song} />
      </div>

      <div className="save-state">
        {status.icon}
        <span>{status.text}</span>
      </div>
      <span className="divider" />
      <button className="share-btn" onClick={share}>
        {copied ? <Copy size={16} /> : <Link2 size={16} />}
        {copied ? 'Copied' : 'Share'}
      </button>
      <div className="menu-anchor" ref={menuRef}>
        <button className="icon-btn boxed" onClick={() => setMenuOpen(!menuOpen)} aria-label="More">
          <MoreHorizontal size={18} />
        </button>
        {menuOpen && draft && (
          <div className="menu" role="menu">
            <button
              disabled={draft.is_scaffold}
              onClick={() =>
                action(async () => {
                  await api.makeScaffold(draft.id)
                  await refreshSong()
                  qc.invalidateQueries({ queryKey: ['analysis'] })
                  qc.invalidateQueries({ queryKey: keys.draft(draft.id) })
                })
              }
            >
              {draft.is_scaffold ? 'This draft is the scaffold' : 'Use this draft as scaffold'}
            </button>
            <button
              onClick={() =>
                action(async () => {
                  const name = window.prompt('Rename draft', draft.name)?.trim()
                  if (!name) return
                  await api.saveDraft(draft.id, { name })
                  await refreshSong()
                  qc.invalidateQueries({ queryKey: keys.draft(draft.id) })
                })
              }
            >
              Rename draft
            </button>
            <button
              onClick={() =>
                action(async () => {
                  const text = editorBridge.getText() ?? draft.content
                  const blob = new Blob([text], { type: 'text/plain' })
                  const a = document.createElement('a')
                  a.href = URL.createObjectURL(blob)
                  a.download = `${song.title} - ${draft.name}.txt`
                  a.click()
                  URL.revokeObjectURL(a.href)
                })
              }
            >
              Export as text
            </button>
            <hr />
            <button
              className="danger"
              disabled={draft.is_scaffold}
              title={draft.is_scaffold ? 'Choose another scaffold first' : undefined}
              onClick={() =>
                action(async () => {
                  if (!window.confirm(`Delete ${draft.name}? This can't be undone.`)) return
                  await api.deleteDraft(draft.id)
                  setDraft(null)
                  await refreshSong()
                })
              }
            >
              Delete draft
            </button>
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
        <button className="tools-btn" onClick={() => set({ toolsOpen: true })}>
          <PanelRight size={16} /> Tools
        </button>
      )}
    </header>
  )
}
