import { Check, ChevronDown, Folder } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useProjects } from '../api/hooks'
import type { SongDetail } from '../api/types'
import { useProjectActions } from '../lib/useProjectActions'
import { useFloatingPanel } from '../lib/useFloatingPanel'

/** The song's project breadcrumb; opens a menu to move the song to another project. */
export function ProjectPicker({ song, open, setOpen }: { song: SongDetail; open: boolean; setOpen: (open: boolean) => void }) {
  const { data: projects = [] } = useProjects()
  const { moveSong } = useProjectActions()
  const ref = useRef<HTMLDivElement>(null)
  const { ref: menuPanelRef, style: menuStyle } = useFloatingPanel(open, ref)
  const project = projects.find((p) => p.id === song.project_id)

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open, setOpen])

  return (
    <div className="menu-anchor breadcrumb-anchor" ref={ref}>
      <button
        className="breadcrumb"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Move to another project"
      >
        <Folder size={15} fill="currentColor" strokeWidth={0} />
        <span className="breadcrumb-name">{project?.name ?? '—'}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="menu left" role="menu" ref={menuPanelRef} style={menuStyle}>
          <div className="menu-label">Move to project</div>
          {projects.map((p) => (
            <button
              key={p.id}
              role="menuitemradio"
              aria-checked={p.id === song.project_id}
              className="menu-project"
              onClick={async () => {
                setOpen(false)
                if (p.id !== song.project_id) await moveSong(song.id, p.id)
              }}
            >
              <span className="folder-swatch" style={{ background: p.color }} />
              <span>{p.name}</span>
              {p.id === song.project_id && <Check size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
