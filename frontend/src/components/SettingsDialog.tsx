import { useContext } from 'react'
import { AuthContext } from '../auth/AuthContext'
import { Check, ImagePlus, Pencil, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { gray } from '../lib/format'
import { themeSwatch } from '../lib/palette'
import { CUSTOM_NAME_MAX, THEMES, UNDERLINE, useSettings, type CustomTheme, type Lens } from '../settings'
import { ThemeCreator } from './ThemeCreator'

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

function ThemePreview({ swatch, split }: { swatch: [string, string, string]; split?: boolean }) {
  return (
    <span className="theme-preview" style={{ background: swatch[0] }}>
      <span className="theme-preview-side" style={{ background: swatch[1] }} />
      <span className="theme-preview-lines">
        <i style={{ background: swatch[2] }} />
        <i style={{ background: swatch[2] }} />
        <i style={{ background: swatch[2] }} />
      </span>
      {split && <span className="theme-preview-split" style={{ background: swatch[1] }} />}
    </span>
  )
}

function CustomThemeCard({ theme, selected }: { theme: CustomTheme; selected: boolean }) {
  const { set, renameCustomTheme, deleteCustomTheme } = useSettings()
  const [renaming, setRenaming] = useState(false)

  return (
    <div className="theme-slot">
      <button
        role="radio"
        aria-checked={selected}
        className={`theme-card${selected ? ' on' : ''}`}
        onClick={() => set({ theme: theme.id })}
        onDoubleClick={() => setRenaming(true)}
        title="Double-click to rename"
      >
        <ThemePreview swatch={themeSwatch(theme.tokens)} />
        <span className="theme-name">
          <span className="theme-name-text">{theme.name}</span>
          {selected && <Check size={14} />}
        </span>
      </button>
      {renaming ? (
        <input
          className="text-field theme-rename"
          autoFocus
          aria-label={`Rename theme ${theme.name}`}
          defaultValue={theme.name}
          maxLength={CUSTOM_NAME_MAX}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            setRenaming(false)
            renameCustomTheme(theme.id, e.currentTarget.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              // Cancel the rename without closing the dialog.
              e.stopPropagation()
              e.currentTarget.value = theme.name
              e.currentTarget.blur()
            }
          }}
        />
      ) : (
        <span className="theme-actions">
          <button
            className="row-icon"
            onClick={() => setRenaming(true)}
            aria-label={`Rename theme ${theme.name}`}
            title="Rename theme"
          >
            <Pencil size={13} />
          </button>
          <button
            className="row-icon danger"
            onClick={() => {
              if (window.confirm(`Delete the theme "${theme.name}"?`)) deleteCustomTheme(theme.id)
            }}
            aria-label={`Delete theme ${theme.name}`}
            title="Delete theme"
          >
            <Trash2 size={13} />
          </button>
        </span>
      )}
    </div>
  )
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const account = useContext(AuthContext)
  const [deleting, setDeleting] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  async function confirmDeletion() {
    if (!deletePassword || !account?.deleteAccount || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError('')
    try { await account.deleteAccount(deletePassword) }
    catch (error) { setDeleteError(error instanceof Error ? error.message : 'Unable to delete your account.') }
    finally { setDeletePassword(''); setDeleteBusy(false) }
  }
  const { theme, underlineWidth, lens, showRhymes, showSyllables, showUnderlines, customThemes, set } = useSettings()
  const dialogRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  // Escape backs out of the theme creator before it closes the dialog.
  const creatingRef = useRef(false)
  useEffect(() => {
    creatingRef.current = imageFile != null
  }, [imageFile])

  const pickFile = (file: File | undefined) => {
    if (file && file.type.startsWith('image/')) setImageFile(file)
  }

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialogRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (creatingRef.current) setImageFile(null)
      else onClose()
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
                <ThemePreview swatch={t.swatch} split={t.id === 'system'} />
                <span className="theme-name">
                  {t.label}
                  {theme === t.id && <Check size={14} />}
                </span>
              </button>
            ))}
          </div>

          <h4 className="dialog-subhead">From your images</h4>
          <div className="theme-grid" role="radiogroup" aria-label="Custom themes">
            {customThemes.map((t) => (
              <CustomThemeCard key={t.id} theme={t} selected={theme === t.id} />
            ))}
            <button
              className={`theme-card theme-add${dragging ? ' dragging' : ''}`}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                pickFile(e.dataTransfer.files[0])
              }}
              title="Choose or drop an image to build a theme from its colors"
            >
              <span className="theme-add-icon">
                <ImagePlus size={20} />
              </span>
              <span className="theme-name">From image…</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                pickFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
          {imageFile && <ThemeCreator key={`${imageFile.name}-${imageFile.lastModified}`} file={imageFile} onClose={() => setImageFile(null)} />}
          {!imageFile && customThemes.length === 0 && (
            <p className="tool-hint small">
              Choose a photo or artwork and LyriSketch pulls its colors into a theme, like a palette from an image.
            </p>
          )}
        </section>

        <section className="dialog-section">
          <h3>Writing feedback</h3>
          <label className="toggle">
            <input type="checkbox" checked={showSyllables} onChange={e => set({ showSyllables: e.target.checked })} />
            Show syllable counts
          </label>
          <label className="toggle">
            <input type="checkbox" checked={showUnderlines} onChange={e => set({ showUnderlines: e.target.checked })} />
            Show analysis underlines
          </label>
          {showUnderlines && <>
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

            <div className="legend">
              <span>
                <i className="swatch rest" /> Stronger underline contrast = weaker fit
              </span>
              <span>
                <i className="swatch good" /> Fits
              </span>
              <span>
                <i className="swatch fair" /> Close
              </span>
              <span>
                <i className="swatch poor" /> Breaks structure
              </span>
              <span>
                <i className="swatch dotted" /> Not in dictionary (estimated)
              </span>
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
          </>}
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
              set({ theme: 'system', underlineWidth: UNDERLINE.default, lens: 'auto', showRhymes: true, showUnderlines: true, showSyllables: true })
            }
          >
            Reset to defaults
          </button>
        </footer>
        {account?.deleteAccount && <section className="dialog-section">
          <h3>Account</h3>
          {!deleting
            ? <button className="text-btn" onClick={() => setDeleting(true)}>Delete account</button>
            : <form onSubmit={event => { event.preventDefault(); void confirmDeletion() }}>
              <p>Permanently delete your account, lyrics, drafts, and Critique history on every device. Export anything you want to keep first.</p>
              <label>Current password <input type="password" autoComplete="current-password" value={deletePassword} onChange={event => setDeletePassword(event.target.value)} required /></label>
              {deleteError && <p role="alert">{deleteError}</p>}
              <div>
                <button className="text-btn" type="button" disabled={deleteBusy}
                  onClick={() => { setDeleting(false); setDeletePassword(''); setDeleteError('') }}>Cancel</button>
                <button className="primary-btn" type="submit" disabled={deleteBusy || !deletePassword}>Permanently delete account</button>
              </div>
            </form>}
        </section>}
      </div>
    </div>
  )
}
