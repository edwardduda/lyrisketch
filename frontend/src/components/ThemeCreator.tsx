import { Check } from 'lucide-react'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  buildThemeTokens,
  extractPalette,
  readImage,
  suggestAccent,
  suggestMode,
  type Swatch,
  type ThemeMode,
  type ThemeTokens,
} from '../lib/palette'
import { CUSTOM_NAME_MAX, useSettings } from '../settings'
import { ScansionLoader } from './ScansionLoader'

/** Theme tokens as inline style, so a subtree renders in that theme. */
function tokenStyle(tokens: ThemeTokens): CSSProperties {
  const { 'color-scheme': colorScheme, ...vars } = tokens
  return { ...vars, colorScheme } as CSSProperties
}

function defaultName(file: File): string {
  const base = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
  return (base || 'My theme').slice(0, CUSTOM_NAME_MAX)
}

/** A miniature of the app (sidebar, canvas, analyzed line, button) in the given theme. */
function ThemeMock({ tokens }: { tokens: ThemeTokens }) {
  return (
    <div className="theme-mock" style={tokenStyle(tokens)} aria-hidden="true">
      <div className="theme-mock-side">
        <i />
        <i className="active" />
        <i />
        <i />
      </div>
      <div className="theme-mock-main">
        <div className="theme-mock-canvas">
          <span className="theme-mock-title">Verse 1</span>
          <p>
            <span style={{ borderColor: 'var(--good)' }}>Still learning </span>
            <span style={{ borderColor: 'var(--fair)' }}>how to </span>
            <span style={{ borderColor: 'var(--poor)' }}>find </span>
            <span style={{ borderColor: 'var(--good)' }}>my feet</span>
          </p>
          <p className="theme-mock-muted">8 syllables · rhymes with “street”</p>
          <span className="theme-mock-btn">Analyze</span>
        </div>
      </div>
    </div>
  )
}

type Extracted = { status: 'loading' } | { status: 'error' } | { status: 'ready'; palette: Swatch[]; preview: string }

/**
 * Builds a custom theme from an image: palette, accent pick, light/dark, name, save.
 * Mount with `key` per file; the image is read once on mount.
 */
export function ThemeCreator({ file, onClose }: { file: File; onClose: () => void }) {
  const addCustomTheme = useSettings((s) => s.addCustomTheme)
  const [extracted, setExtracted] = useState<Extracted>({ status: 'loading' })
  const [mode, setMode] = useState<ThemeMode>('light')
  const [accent, setAccent] = useState(0)
  const [name, setName] = useState(() => defaultName(file))

  useEffect(() => {
    let alive = true
    readImage(file)
      .then(({ pixels, preview }) => {
        const palette = extractPalette(pixels, 6)
        if (!alive) return
        if (palette.length === 0) throw new Error('No opaque pixels')
        setMode(suggestMode(palette))
        setAccent(suggestAccent(palette))
        setExtracted({ status: 'ready', palette, preview })
      })
      .catch(() => alive && setExtracted({ status: 'error' }))
    return () => {
      alive = false
    }
  }, [file])

  const palette = extracted.status === 'ready' ? extracted.palette : null
  const tokens = useMemo(() => palette && buildThemeTokens(palette, mode, accent), [palette, mode, accent])

  const save = () => {
    if (!tokens) return
    addCustomTheme({ name: name.trim() || 'My theme', mode, tokens })
    onClose()
  }

  return (
    <div className="theme-creator" role="group" aria-label="New theme from image">
      {extracted.status === 'error' ? (
        <p className="tool-hint">
          Couldn’t read that image. Try a PNG, JPEG, or WebP file.
        </p>
      ) : (
        <div className="theme-creator-body">
          <div className="theme-creator-source">
            {extracted.status === 'ready' ? (
              <img src={extracted.preview} alt="" className="theme-creator-thumb" />
            ) : (
              <div className="theme-creator-thumb placeholder" />
            )}
            <div className="palette-row" role="radiogroup" aria-label="Accent color">
              {palette
                ? palette.map((s, i) => (
                    <button
                      key={s.hex + i}
                      role="radio"
                      aria-checked={accent === i}
                      aria-label={`Use ${s.hex} as the accent`}
                      title={`${s.hex} · ${Math.round(s.weight * 100)}% of image`}
                      className={`palette-swatch${accent === i ? ' on' : ''}`}
                      style={{ background: s.hex }}
                      onClick={() => setAccent(i)}
                    >
                      {accent === i && <Check size={12} />}
                    </button>
                  ))
                : Array.from({ length: 6 }, (_, i) => <span key={i} className="palette-swatch placeholder" />)}
            </div>
            <span className="preview-caption">Pick the accent color</span>
          </div>

          <div className="theme-creator-controls">
            {tokens ? <ThemeMock tokens={tokens} /> : <div className="theme-mock loading"><ScansionLoader meter="dactylic" label="Reading colors" /></div>}
            <div className="field">
              <span className="field-label">Base</span>
              <div className="segmented boxed">
                {(['light', 'dark'] as const).map((m) => (
                  <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)} disabled={!tokens}>
                    {m === 'light' ? 'Light' : 'Dark'}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="theme-name">
                Name
              </label>
              <input
                id="theme-name"
                className="text-field"
                value={name}
                maxLength={CUSTOM_NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && save()}
              />
            </div>
          </div>
        </div>
      )}
      <div className="theme-creator-actions">
        <button className="text-btn" onClick={onClose}>
          Cancel
        </button>
        <button className="primary-btn" onClick={save} disabled={!tokens}>
          Save theme
        </button>
      </div>
    </div>
  )
}
