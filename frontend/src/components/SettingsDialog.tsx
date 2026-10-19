import { Check, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { gray } from '../lib/format'
import { THEMES, UNDERLINE, useSettings, type Lens } from '../settings'

const LENSES: [Lens, string][] = [
  ['auto', 'Best available'],
  ['scaffold', 'Scaffold fit'],
  ['meter', 'Meter fit'],
]

// A sample analyzed line for the live preview: [text, score].
const SAMPLE: [string, number][] = [
  ['Still ', 0.95],
  ['learning ', 0.9],
  ['how ', 0.62],
  ['to ', 0.85],
  ['find ', 0.4],
  ['my ', 0.9],
  ['feet', 0.97],
]

function PreviewLine({ colored }: { colored: boolean }) {
  return (
    <p className={`lyric-line analyzed preview-line${colored ? ' colored' : ''}`}>
      {SAMPLE.map(([text, score], i) => (
        <span
          key={i}
          className={`seg band-${score >= 0.8 ? 'good' : score >= 0.55 ? 'fair' : 'poor'}`}
          style={{ ['--seg-rest' as string]: gray(score) }}
        >
          {text}
        </span>
      ))}
    </p>
  )
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { theme, underlineWidth, lens, showRhymes, set } = useSettings()
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialogRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [onClose])

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="dialog-head">
          <h2 id="settings-title">Settings</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={18} />
          </button>
        </header>

        <section className="dialog-section">
          <h3>Appearance</h3>
          <div className="theme-grid" role="radiogroup" aria-label="Display theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={theme === t.id}
                className={`theme-card${theme === t.id ? ' on' : ''}`}
                onClick={() => set({ theme: t.id })}
              >
                <span className="theme-preview" style={{ background: t.swatch[0] }}>
                  <span className="theme-preview-side" style={{ background: t.swatch[1] }} />
                  <span className="theme-preview-lines">
                    <i style={{ background: t.swatch[2] }} />
                    <i style={{ background: t.swatch[2] }} />
                    <i style={{ background: t.swatch[2] }} />
                  </span>
                  {t.id === 'system' && <span className="theme-preview-split" style={{ background: t.swatch[1] }} />}
                </span>
                <span className="theme-name">
                  {t.label}
                  {theme === t.id && <Check size={14} />}
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="dialog-section">
          <h3>Analysis underlines</h3>
          <div className="field">
            <label className="field-label" htmlFor="underline-width">
              Line thickness <span className="field-value">{underlineWidth}px</span>
            </label>
            <input
              id="underline-width"
              type="range"
              className="range"
              min={UNDERLINE.min}
              max={UNDERLINE.max}
              step={UNDERLINE.step}
              value={underlineWidth}
              onChange={(e) => set({ underlineWidth: Number(e.target.value) })}
            />
          </div>
          <div className="underline-preview" aria-hidden="true">
            <div>
              <span className="preview-caption">At rest</span>
              <PreviewLine colored={false} />
            </div>
            <div>
              <span className="preview-caption">On hover</span>
              <PreviewLine colored />
            </div>
          </div>

          <div className="field">
            <span className="field-label">Underline shows</span>
            <div className="segmented">
              {LENSES.map(([value, label]) => (
                <button key={value} className={lens === value ? 'on' : ''} onClick={() => set({ lens: value })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={showRhymes} onChange={(e) => set({ showRhymes: e.target.checked })} />
            Show rhyme markers at the end of each line
          </label>
        </section>

        <footer className="dialog-foot">
          <span>Saved on this device.</span>
          <button
            className="text-btn"
            onClick={() =>
              set({ theme: 'system', underlineWidth: UNDERLINE.default, lens: 'auto', showRhymes: true })
            }
          >
            Reset to defaults
          </button>
        </footer>
      </div>
    </div>
  )
}
