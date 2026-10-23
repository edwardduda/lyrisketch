import { CritiquePanel } from './CritiquePanel'
import {
  GitCompareArrows,
  ScanText,
  SlidersHorizontal,
  Sparkles,
  Settings2,
  X,
} from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { api } from '../api/client'
import { keys, useAnalysis, useSong } from '../api/hooks'
import type { AnalyzedLine, Draft, LineComparison } from '../api/types'
import { band, groupHue, RHYME_LABELS, stressedWord } from '../lib/format'
import { useAnalysisActions, type Mode, type Scope } from '../lib/useAnalysisActions'
import { useSettings, type Lens } from '../settings'
import { editorBridge, openRhymeEditor, useUI } from '../store'
import { LineFocus } from './LineFocus'
import { ScansionLoader } from './ScansionLoader'

export type ToolId = 'critique' | 'analyze' | 'compare' | 'rhyme' | 'inspector' | 'settings'

interface Props {
  draft: Draft | undefined
  open: ToolId
  setOpen: (id: ToolId) => void
}

function Tool(props: {
  id: ToolId
  icon: ReactNode
  title: string
  open: boolean
  children: ReactNode
}) {
  if (!props.open) return null
  return (
    <section className="tool open" aria-labelledby={`tool-title-${props.id}`}>
      <div className="tool-head">
        <span className="tool-icon">{props.icon}</span>
        <h2 className="tool-title" id={`tool-title-${props.id}`}>{props.title}</h2>
      </div>
      <div className="tool-body">{props.children}</div>
    </section>
  )
}

function ScopeButtons({ mode, disabled, lineNumber }: { mode: Mode; disabled?: boolean; lineNumber?: number }) {
  const { run, pending, error, summary } = useAnalysisActions()
  const selection = useUI((s) => s.selectedLines)
  const selected = lineNumber == null ? selection : [lineNumber]
  const busy = (scope: Scope) => pending?.mode === mode && pending.scope === scope
  const btn = (scope: Scope, label: string) => (
    <button
      className="scope-btn"
      disabled={disabled || !!pending || (scope !== 'song' && !selected.length)}
      onClick={() => run(mode, scope, selected)}
    >
      {busy(scope) ? <ScansionLoader size="sm" feet={2} meter={mode === 'compare' ? 'trochaic' : 'iambic'} label="Working" /> : label}
    </button>
  )
  return (
    <>
      <div className="scope-row">
        {btn('selection', selected.length > 1 ? `${selected.length} lines` : 'This line')}
        {btn('section', 'Section')}
        {btn('song', 'Whole song')}
      </div>
      {!disabled && !selected.length && (
        <p className="tool-hint small">Click into a lyric line to enable “This line” and “Section”.</p>
      )}
      {error ? (
        <p className="tool-error">{error.message}</p>
      ) : (
        summary && <p className="tool-success">{summary}</p>
      )}
    </>
  )
}

function AnalyzeSongButton({ label = 'Analyze whole song', lineNumber }: { label?: string; lineNumber?: number }) {
  const { run, pending, error } = useAnalysisActions()
  return (
    <>
      <button className="scope-btn wide" disabled={!!pending} onClick={() => run('analyze', lineNumber == null ? 'song' : 'selection', lineNumber == null ? undefined : [lineNumber])}>
        {pending ? <ScansionLoader size="sm" feet={2} label="Working" /> : label}
      </button>
      {error && <p className="tool-error">{error.message}</p>}
    </>
  )
}

function CompareFromScaffold({ draft }: { draft: Draft }) {
  const qc = useQueryClient()
  const { data: song } = useSong(draft.song_id)
  const setDraft = useUI((s) => s.setDraft)
  const other = song?.drafts.find((d) => !d.is_scaffold)
  const newDraft = async () => {
    await editorBridge.flush()
    const created = await api.createDraft(draft.song_id, draft.id)
    await qc.invalidateQueries({ queryKey: keys.song(draft.song_id) })
    setDraft(created.id)
  }
  return (
    <>
      <p className="tool-hint">
        This draft is the scaffold, the structure other drafts are measured against. Write
        your new lyrics in another draft, then compare from there.
      </p>
      {other ? (
        <button className="scope-btn wide" onClick={() => setDraft(other.id)}>
          Switch to {other.name}
        </button>
      ) : (
        <button className="scope-btn wide" onClick={newDraft}>
          New draft from this scaffold
        </button>
      )}
    </>
  )
}

function Meter({ value, label }: { value: number; label: string }) {
  return (
    <div className="meter-row">
      <span className="meter-label">{label}</span>
      <span className="meter-track">
        <span className={`meter-fill band-${band(value)}`} style={{ width: `${value * 100}%` }} />
      </span>
      <span className="meter-value">{Math.round(value * 100)}</span>
    </div>
  )
}

function ComparisonView({ c }: { c: LineComparison }) {
  return (
    <div className="inspector-block">
      <div className="block-label">Fit to scaffold</div>
      <Meter value={c.line_score} label="Overall" />
      {Object.entries(c.components).map(([k, v]) => (
        <Meter key={k} value={v} label={k === 'pos' ? 'Grammar' : k[0].toUpperCase() + k.slice(1)} />
      ))}
      <ul className="explanations">
        {c.explanations.map((e, i) => (
          <li key={i} className={`sev-${e.severity}`}>
            {e.message}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function Inspector({
  line,
  status,
}: {
  line?: AnalyzedLine
  status: string
}) {
  if (status === 'stale' || !line?.profile)
    return (
      <>
        {line && <div className="inspector"><p className="inspect-text">{line.text}</p></div>}
        <p className="tool-hint">
          {status === 'stale'
            ? 'This line changed since it was analyzed. Analyze it again to refresh.'
            : 'Analyze this line to see its syllables, stress and rhyme.'}
        </p>
        <AnalyzeSongButton label={line ? 'Analyze this line' : 'Analyze whole song'} lineNumber={line?.position.line_number} />
      </>
    )
  const p = line.profile
  const [lo, hi] = p.syllable_range
  return (
    <div className="inspector">
      <p className="inspect-text">{line.text}</p>
      <div className="stat-grid">
        <div>
          <span className="stat-value">{p.syllable_count}</span>
          <span className="stat-label">syllables{lo !== hi ? ` (${lo}–${hi})` : ''}</span>
        </div>
        <div>
          <span className="stat-value cap">{p.meter.name}</span>
          <span className="stat-label">
            {p.meter.feet} feet · {Math.round(p.meter.fit * 100)}% fit
          </span>
        </div>
        {line.rhyme?.group && (
          <div>
            <span className="stat-value rhyme-stat">
              <span className="scheme-letter" style={{ ['--hue' as string]: groupHue(line.rhyme.group) }}>
                {line.rhyme.group}
              </span>
              <button
                className="text-btn small"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  const { group, type } = line.rhyme!
                  openRhymeEditor(line.position.align_key, group, type, { x: r.right, y: r.bottom })
                }}
              >
                Edit
              </button>
            </span>
            <span className="stat-label">
              {line.rhyme.type ? RHYME_LABELS[line.rhyme.type] : 'Anchor'} rhyme
            </span>
          </div>
        )}
      </div>
      <code className="pattern">{p.pattern}</code>
      <details className="word-details" open>
      <summary>Word breakdown <span>{p.words.length} words</span></summary>
      <table className="word-table">
        <tbody>
          {p.words.map((w, i) => (
            <tr key={i} className={w.source === 'heuristic' ? 'uncertain' : undefined}>
              <td className="w-text">{stressedWord(w.text, w.start, w.syllables)}</td>
              <td className="w-pos">{w.pos}</td>
              <td className="w-phones" title={w.variants.map((v) => v.join(' ')).join('\n')}>
                {w.phonemes.length ? w.phonemes.join(' ') : 'estimated'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </details>
      <Meter value={p.meter.fit} label="Meter fit" />
    </div>
  )
}

export function ToolsPanel({ draft, open, setOpen }: Props) {
  const { data: analysis } = useAnalysis(draft?.id ?? null)
  const { set } = useUI()
  const { lens, showRhymes, set: setSettings } = useSettings()
  const isScaffold = !!draft?.is_scaffold
  const anyAnalyzed = !!analysis?.lines.some((l) => l.profile)

  return (
    <aside className="tools" id="song-tools" aria-label="Song tools">
      <div className="tools-head">
        <Sparkles size={22} strokeWidth={1.5} />
        <span>Tools</span>
        <button className="icon-btn small close-tools" onClick={() => set({ toolsOpen: false })} aria-label="Hide tools">
          <X size={16} />
        </button>
      </div>

      <nav className="tool-switcher" aria-label="Choose a tool">
        {([
          ['analyze', ScanText, 'Analyze'],
          ['critique', Sparkles, 'Critique'],
          ['compare', GitCompareArrows, 'Compare'],
          ['inspector', SlidersHorizontal, 'Inspect'],
          ['rhyme', Sparkles, 'Rhymes'],
          ['settings', Settings2, 'Display'],
        ] as const).map(([id, Icon, label]) => <button key={id} className={open === id ? 'active' : ''}
          aria-pressed={open === id} aria-label={id === 'inspector' ? 'Line inspector' : id === 'compare' ? 'Compare to scaffold' : label}
          onClick={() => setOpen(id)}><Icon size={18} /><span>{label}</span></button>)}
      </nav>

      <Tool id="analyze" icon={<ScanText size={18} />} title="Analyze" open={open === 'analyze'}>
        <ScopeButtons mode="analyze" />
        <p className="tool-hint">
          Syllables, stress, meter, parts of speech and rhyme. Runs only when you ask.{' '}
          <kbd>⌘</kbd>
          <kbd>↵</kbd> analyzes the current line.
        </p>
      </Tool>

      <Tool id="critique" icon={<Sparkles size={18} />} title="Critique" open={open === 'critique'}>
        {draft ? <CritiquePanel key={draft.id} draft={draft} /> : <p className="tool-hint">Open a draft to request a critique.</p>}
      </Tool>

      <Tool id="compare" icon={<GitCompareArrows size={18} />} title="Compare to scaffold" open={open === 'compare'}>
        {isScaffold && draft ? (
          <CompareFromScaffold draft={draft} />
        ) : (
          <>
            {draft && <LineFocus draft={draft} analysis={analysis} compare before={(line) => <>
              <ScopeButtons mode="compare" lineNumber={line.position.line_number} disabled={!analysis?.has_scaffold} />
              <p className="tool-hint">Check how your lyrics fit the scaffold, one matching line at a time.</p>
            </>}>{(line) => <>
              {line.comparison ? <ComparisonView c={line.comparison} />
                : <p className="tool-hint">Run a comparison to see fit scores for the current lyrics.</p>}
            </>}</LineFocus>}
          </>
        )}
      </Tool>

      <Tool id="rhyme" icon={<Sparkles size={18} />} title="Rhyme scheme" open={open === 'rhyme'}>
        {analysis?.sections.length ? (
          <ul className="scheme-list">
            {analysis.sections.map((s) => (
              <li key={s.section_index}>
                <span className="scheme-label">{s.label}</span>
                <span className="scheme-letters">
                  {[...s.scheme].map((ch, i) => (
                    <span
                      key={i}
                      className={`scheme-letter${ch === '-' ? ' empty' : ''}`}
                      style={ch === '-' ? undefined : { ['--hue' as string]: groupHue(ch) }}
                    >
                      {ch === '-' ? '·' : ch}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="tool-hint">Add a [Section] header and some lines to see the scheme.</p>
        )}
        {anyAnalyzed ? (
          <p className="tool-hint small">
            Click a letter at the end of a line to change its group or rhyme type.
          </p>
        ) : (
          <>
            <p className="tool-hint small">Rhymes appear after the lines are analyzed.</p>
            <AnalyzeSongButton />
          </>
        )}
      </Tool>

      <Tool id="inspector" icon={<SlidersHorizontal size={18} />} title="Line inspector" open={open === 'inspector'}>
        <p className="tool-hint">Explore this line’s syllables, stress, meter, pronunciation and rhyme.</p>
        {draft ? <LineFocus draft={draft} analysis={analysis}>{(line, status) =>
          <Inspector line={line} status={status} />
        }</LineFocus> : <p className="tool-hint">Open a draft to inspect its lines.</p>}
      </Tool>

      <Tool id="settings" icon={<Settings2 size={18} />} title="Display" open={open === 'settings'}>
        <div className="field">
          <span className="field-label">Underline shows</span>
          <div className="segmented">
            {(
              [
                ['auto', 'Best available'],
                ['scaffold', 'Scaffold fit'],
                ['meter', 'Meter fit'],
              ] as [Lens, string][]
            ).map(([value, label]) => (
              <button key={value} className={lens === value ? 'on' : ''} onClick={() => setSettings({ lens: value })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="toggle">
          <input type="checkbox" checked={showRhymes} onChange={(e) => setSettings({ showRhymes: e.target.checked })} />
          Show rhyme markers
        </label>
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
      </Tool>
    </aside>
  )
}
