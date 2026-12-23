import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { Draft, SongDetail } from '../api/types'
import { useFloatingPanel } from '../lib/useFloatingPanel'
import { copyLyrics, exportLyrics } from '../native/platform'
import { editorBridge, useUI } from '../store'

export function DraftMenu({ song, draft }: { song: SongDetail; draft: Draft }) {
  const qc = useQueryClient()
  const setDraft = useUI(s => s.setDraft)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)
  const { ref: menuPanelRef, style: menuStyle } = useFloatingPanel(menuOpen, menuRef, 'right')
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

  const share = async () => {
    const text = editorBridge.getText() ?? draft?.content ?? ''
    await copyLyrics(`${song.title}\n\n${text.trim()}\n`)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  const action = async (fn: () => Promise<unknown>) => {
    setMenuOpen(false)
    setError('')
    try { await fn() } catch { setError('Draft action failed. Please try again.') }
  }

  return (
    <div className="menu-anchor draft-actions" ref={menuRef}>
      <button className="icon-btn small" aria-label="Draft actions" aria-haspopup="menu" aria-expanded={menuOpen}
        onClick={() => setMenuOpen(!menuOpen)}><ChevronDown size={17} /></button>
      {(copied || error) && <span className="draft-notice" role="status">{error || 'Lyrics copied'}</span>}
      {menuOpen && (
        <div className="menu" role="menu" ref={menuPanelRef} style={menuStyle}>
          <button onClick={() => action(share)}>Copy lyrics</button>
          <button
            disabled={draft.is_scaffold}
            onClick={() =>
              action(async () => {
                await api.makeScaffold(draft.id)
                await refreshSong()
                for (const row of song.drafts) void qc.invalidateQueries({ queryKey: keys.draft(row.id) })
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
                await exportLyrics(`${song.title} - ${draft.name}`, text)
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
                if (!window.confirm(`Delete draft ${draft.name}? This can't be undone.`)) return
                await api.deleteDraft(draft.id)
                if (useUI.getState().draftId === draft.id) setDraft(null)
                await refreshSong()
              })
            }
          >
            Delete draft
          </button>
        </div>
      )}
    </div>
  )
}
