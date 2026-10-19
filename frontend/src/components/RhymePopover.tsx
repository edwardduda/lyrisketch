import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { RhymeType } from '../api/types'
import { groupHue, RHYME_LABELS } from '../lib/format'
import { useUI } from '../store'

const GROUPS = 'ABCDEFGH'.split('')
const TYPES: RhymeType[] = ['perfect', 'slant', 'assonance', 'consonance', 'identical', 'weak', 'none']

export function RhymePopover() {
  const qc = useQueryClient()
  const target = useUI((s) => s.rhymeEdit)
  const draftId = useUI((s) => s.draftId)
  const set = useUI((s) => s.set)
  const ref = useRef<HTMLDivElement>(null)
  const [group, setGroup] = useState<string | null>(null)
  const [type, setType] = useState<RhymeType | null>(null)

  useEffect(() => {
    setGroup(target?.group ?? null)
    setType(target?.type ?? null)
  }, [target])

  useEffect(() => {
    if (!target) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) set({ rhymeEdit: null })
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && set({ rhymeEdit: null })
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [target, set])

  if (!target || draftId == null) return null

  const save = async (g: string | null, t: RhymeType | null) => {
    const data = await api.editRhyme(draftId, target.alignKey, g, t)
    qc.setQueryData(keys.analysis(draftId), data)
    set({ rhymeEdit: null })
  }

  const left = Math.min(target.x - 220, window.innerWidth - 260)
  return (
    <div ref={ref} className="popover" style={{ left: Math.max(12, left), top: target.y + 8 }}>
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
      <select value={type ?? ''} onChange={(e) => setType((e.target.value || null) as RhymeType | null)}>
        <option value="">Detected</option>
        {TYPES.map((t) => (
          <option key={t} value={t}>
            {RHYME_LABELS[t]}
          </option>
        ))}
      </select>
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
