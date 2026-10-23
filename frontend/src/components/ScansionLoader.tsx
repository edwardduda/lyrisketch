import type { CSSProperties } from 'react'
import { GAP, scansionMarks, STEP, type Meter } from '../lib/scansion'
import './scansion.css'

type Props = {
  size?: 'sm' | 'md' | 'lg'
  meter?: Meter
  feet?: number
  label?: string
  /** 0–1. Fills marks left to right and pulses only the leading one. */
  progress?: number
  className?: string
}

export function ScansionLoader({ size = 'md', meter = 'iambic', feet = 4, label = 'Loading', progress, className }: Props) {
  const { marks, width } = scansionMarks(meter, feet)
  const det = progress != null
  const p = det ? Math.min(Math.max(progress, 0), 1) : 0
  const filled = Math.floor(p * marks.length)
  const a11y = det
    ? { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(p * 100) }
    : { role: 'status', 'aria-live': 'polite' as const }
  return (
    <span className={['scansion', `scansion-${size}`, det && 'scansion-det', className].filter(Boolean).join(' ')} {...a11y}>
      <svg viewBox={`0 0 ${width} 24`} aria-hidden="true" focusable="false">
        {marks.map((m, i) => {
          const h = m.type === 'S' ? 12 : 4
          const rect = { x: m.x - 2, y: 12 - h / 2, width: 4, height: h, rx: 2 }
          const state = i < filled ? 'on' : det && i === filled ? 'lead' : ''
          return (
            <g key={i} className={`${m.type} ${state}`} style={{ '--at': m.at } as CSSProperties}>
              {i > 0 && m.foot !== marks[i - 1].foot && <line x1={m.x - (STEP + GAP) / 2} x2={m.x - (STEP + GAP) / 2} y1={4} y2={20} />}
              <rect {...rect} />
              <rect {...rect} className="lit" />
            </g>
          )
        })}
      </svg>
      <span className="scansion-label">{label}</span>
    </span>
  )
}
