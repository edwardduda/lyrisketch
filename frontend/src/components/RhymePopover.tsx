import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { RhymeType } from '../api/types'
import { groupHue, RHYME_LABELS } from '../lib/format'
import { useUI } from '../store'
import { useFloatingPanel } from '../lib/useFloatingPanel'

const GROUPS = 'ABCDEFGH'.split('')
const TYPES: RhymeType[] = ['perfect', 'slant', 'assonance', 'consonance', 'identical', 'weak', 'none']

export function RhymePopover() {
  const qc = useQueryClient()
  const target = useUI((s) => s.rhymeEdit)
  const draftId = useUI((s) => s.draftId)
  const set = useUI((s) => s.set)
  const { ref, style } = useFloatingPanel(!!target, target ?? { x: 0, y: 0 })
  const [error, setError] = useState(false)
  const [group, setGroup] = useState<string | null>(null)
  const [type, setType] = useState<RhymeType | null>(null)

  useEffect(() => {
    setError(false)
    setGroup(target?.group ?? null)
    setType(target?.type ?? null)
  }, [target])

  useEffect(() => {
    if (!target) return
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) set({ rhymeEdit: null })
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && set({ rhymeEdit: null })
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [target, set, ref])

  if (!target || draftId == null) return null

  const save = async (g: string | null, t: RhymeType | null) => {
    const key = keys.overrides(draftId)
    try {
      await api.editRhyme(draftId, target.alignKey, g, t)
      await qc.cancelQueries({ queryKey: key })
      qc.setQueryData<Awaited<ReturnType<typeof api.overrides>>>(key, old => {
        const next = (old ?? []).filter(row => row.align_key !== target.alignKey)
        if (g || t) next.push({ align_key: target.alignKey, group_label: g, rhyme_type: t })
        return next
      })
      void qc.invalidateQueries({ queryKey: key })
      if (useUI.getState().rhymeEdit === target) set({ rhymeEdit: null })
    } catch {
      if (useUI.getState().rhymeEdit === target) setError(true)
    }
  }

  return (
    <div ref={ref} className="popover" style={style} role="dialog" aria-label="Edit rhyme">
      <div className="popover-label">Rhyme group</div>
      <div className="group-picker">
        {GROUPS.map((g) => (
          <button
            key={g}
            className={`group-opt${g === group ? ' on' : ''}`}
            style={{ ['--hue' as string]: groupHue(g) }}
            onClick={() => setGroup(g)}
          >
            {g}
          </button>
        ))}
      </div>
      <div className="popover-label">Rhyme type</div>
      <select aria-label="Rhyme type" value={type ?? ''} onChange={(e) => setType((e.target.value || null) as RhymeType | null)}>
        <option value="">Detected</option>
        {TYPES.map((t) => (
          <option key={t} value={t}>
            {RHYME_LABELS[t]}
          </option>
        ))}
      </select>
      {error && <p role="alert">Could not save the correction. Try again.</p>}
      <div className="popover-actions">
        <button className="text-btn" onClick={() => save(null, null)}>
          Reset to detected
        </button>
        <button className="primary-btn" onClick={() => save(group, type)}>
          Apply
        </button>
      </div>
    </div>
  )
}
