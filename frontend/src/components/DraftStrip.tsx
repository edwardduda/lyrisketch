import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, Plus, Anchor } from 'lucide-react'
import { api } from '../api/client'
import { keys, useRevisions } from '../api/hooks'
import type { SongDetail } from '../api/types'
import { clockTime } from '../lib/format'
import { editorBridge, useUI } from '../store'

export function DraftStrip({ song }: { song: SongDetail }) {
  const qc = useQueryClient()
  const { draftId, setDraft, previewRevision, set } = useUI()
  const drafts = song.drafts
  const index = drafts.findIndex((d) => d.id === draftId)
  const { data: revisions = [] } = useRevisions(draftId)
  const tabsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Reveal a draft selected with the arrows, including when its tab was off screen.
    const tabs = tabsRef.current
    if (!tabs) return
    const reveal = () => {
      const active = tabs.querySelector<HTMLElement>('[aria-selected="true"]')
      if (!active) return
      tabs.scrollLeft = active.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(tabs)
    return () => observer.disconnect()
  }, [draftId])

  const go = (delta: number) => {
    const next = drafts[index + delta]
    if (next) setDraft(next.id)
  }

  const addDraft = async () => {
    await editorBridge.flush()
    const created = await api.createDraft(song.id, draftId ?? undefined)
    await qc.invalidateQueries({ queryKey: keys.song(song.id) })
    setDraft(created.id)
  }

  const revIndex = previewRevision
    ? revisions.findIndex((r) => r.id === previewRevision.id)
    : revisions.length - 1

  const scrub = (i: number) => {
    const rev = revisions[i]
    set({ previewRevision: !rev || i === revisions.length - 1 ? null : rev })
  }

  return (
    <footer className="draft-strip">
      <button className="nav-btn" onClick={() => go(-1)} disabled={index <= 0} aria-label="Previous draft">
        <ChevronLeft size={18} />
      </button>
      <div className="draft-center">
        <div className="draft-tabs" role="tablist" aria-label="Drafts" ref={tabsRef}>
          {drafts.map((d) => (
            <button
              key={d.id}
              role="tab"
              aria-selected={d.id === draftId}
              className={`draft-tab${d.id === draftId ? ' active' : ''}`}
              onClick={() => setDraft(d.id)}
              title={d.is_scaffold ? 'Scaffold: other drafts are compared against this one' : undefined}
            >
              <span className="draft-name">
                {d.is_scaffold && <Anchor size={11} className="scaffold-icon" />}
                <span className="draft-name-text">{d.name}</span>
              </span>
              <span className="draft-dot" />
            </button>
          ))}
          <button className="draft-tab add" onClick={addDraft} aria-label="New draft from this one">
            <Plus size={15} />
          </button>
        </div>
        <div className="revision-row">
          <input
            type="range"
            className="revision-slider"
            min={0}
            max={Math.max(revisions.length - 1, 0)}
            value={Math.max(revIndex, 0)}
            disabled={revisions.length < 2}
            onChange={(e) => scrub(Number(e.target.value))}
            aria-label="Revision history"
            style={{
              ['--fill' as string]: `${revisions.length > 1 ? (Math.max(revIndex, 0) / (revisions.length - 1)) * 100 : 100}%`,
            }}
          />
          <span className="revision-label">
            {previewRevision
              ? clockTime(previewRevision.created_at)
              : `${revisions.length} revision${revisions.length === 1 ? '' : 's'}`}
          </span>
        </div>
      </div>
      <button
        className="nav-btn"
        onClick={() => go(1)}
        disabled={index < 0 || index >= drafts.length - 1}
        aria-label="Next draft"
      >
        <ChevronRight size={18} />
      </button>
    </footer>
  )
}
