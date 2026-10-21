import {
  ChevronRight,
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
import { matchLines, scoreSource } from '../lib/lyrics'
import { useAnalysisActions, type Mode, type Scope } from '../lib/useAnalysisActions'
import { useSettings, type Lens } from '../settings'
import { editorBridge, openRhymeEditor, useUI } from '../store'

export type ToolId = 'analyze' | 'compare' | 'rhyme' | 'inspector' | 'settings'

interface Props {
  draft: Draft | undefined
  open: ToolId | null
  setOpen: (id: ToolId | null) => void
}

function Tool(props: {
  id: ToolId
  icon: ReactNode
  title: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section className={`tool${props.open ? ' open' : ''}`}>
      <button className="tool-head" onClick={props.onToggle} aria-expanded={props.open}>
        <span className="tool-icon">{props.icon}</span>
        <span className="tool-title">{props.title}</span>
        <ChevronRight size={16} className="tool-chevron" />
      </button>
      {props.open && <div className="tool-body">{props.children}</div>}
    </section>
  )
}

function ScopeButtons({ mode, disabled }: { mode: Mode; disabled?: boolean }) {
  const { run, pending, error, summary } = useAnalysisActions()
  const selected = useUI((s) => s.selectedLines)
  const busy = (scope: Scope) => pending?.mode === mode && pending.scope === scope
  const btn = (scope: Scope, label: string) => (
    <button
      className="scope-btn"
      disabled={disabled || !!pending || (scope !== 'song' && !selected.length)}
      onClick={() => run(mode, scope)}
    >
      {busy(scope) ? 'Working…' : label}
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

function AnalyzeSongButton({ label = 'Analyze whole song' }: { label?: string }) {
  const { run, pending, error } = useAnalysisActions()
  return (
    <>
      <button className="scope-btn wide" disabled={!!pending} onClick={() => run('analyze', 'song')}>
        {pending ? 'Working…' : label}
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
      <p className="ref-text">“{c.reference_text}”</p>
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
  anyAnalyzed,
  lens,
}: {
  line?: AnalyzedLine
  status: string
  anyAnalyzed: boolean
  lens: Lens
}) {
  if (status === 'stale' || !line?.profile)
    return (
      <>
        <p className="tool-hint">
          {status === 'stale'
            ? 'This line changed since it was analyzed. Analyze it again to refresh.'
            : anyAnalyzed
              ? 'Hover or click an analyzed line to inspect its syllables, stress and rhyme.'
              : 'Nothing is analyzed yet. Analyze the song, then hover any line to inspect it.'}
        </p>
        {(status === 'stale' || !anyAnalyzed) && <AnalyzeSongButton />}
      </>
    )
  const p = line.profile
  const [lo, hi] = p.syllable_range
  const source = scoreSource(line, lens)
  return (
    <div className="inspector">
      <p className="inspect-text">{line.text}</p>
      {source === null && (
        <p className="tool-hint" role="status">
          Not compared to scaffold. Use Compare to scaffold to check matching lines.
        </p>
      )}
      <div className="stat-grid">
        <div>
          <span className="stat-value">{p.syllable_count}</span>
          <span className="stat-label">syllables{lo !== hi ? ` (${lo}–${hi})` : ''}</span>
        </div>
        {source !== null && (
          <div>
            <span className="stat-value cap">{p.meter.name}</span>
            <span className="stat-label">
              {p.meter.feet} feet · {Math.round(p.meter.fit * 100)}% fit
            </span>
          </div>
        )}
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
      {line.comparison && source === 'scaffold' ? (
        <ComparisonView c={line.comparison} />
      ) : source === 'meter' ? (
        <Meter value={p.meter.fit} label="Meter fit" />
      ) : null}
    </div>
  )
}

export function ToolsPanel({ draft, open, setOpen }: Props) {
  const { data: analysis } = useAnalysis(draft?.id ?? null)
  const { inspectedLine, set } = useUI()
  const { lens, showRhymes, set: setSettings } = useSettings()
  const focusLine = inspectedLine
  const text = editorBridge.getText() ?? draft?.content ?? ''
  const match = focusLine != null ? matchLines(text.split('\n'), analysis)[focusLine] : undefined
  const toggle = (id: ToolId) => setOpen(open === id ? null : id)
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

      <Tool id="analyze" icon={<ScanText size={18} />} title="Analyze" open={open === 'analyze'} onToggle={() => toggle('analyze')}>
        <p className="tool-hint">
          Syllables, stress, meter, parts of speech and rhyme. Runs only when you ask.{' '}
          <kbd>⌘</kbd>
          <kbd>↵</kbd> analyzes the current line.
        </p>
        <ScopeButtons mode="analyze" />
      </Tool>

      <Tool id="compare" icon={<GitCompareArrows size={18} />} title="Compare to scaffold" open={open === 'compare'} onToggle={() => toggle('compare')}>
        {isScaffold && draft ? (
          <CompareFromScaffold draft={draft} />
        ) : (
          <>
            <p className="tool-hint">
              Checks syllables, stress and rhyme against the matching lines in the scaffold
              draft (matched by section name and line position).
            </p>
            <ScopeButtons mode="compare" disabled={!analysis?.has_scaffold} />
          </>
        )}
      </Tool>

      <Tool id="rhyme" icon={<Sparkles size={18} />} title="Rhyme scheme" open={open === 'rhyme'} onToggle={() => toggle('rhyme')}>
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

      <Tool id="inspector" icon={<SlidersHorizontal size={18} />} title="Line inspector" open={open === 'inspector'} onToggle={() => toggle('inspector')}>
        <Inspector line={match?.line} status={match?.status ?? 'none'} anyAnalyzed={anyAnalyzed} lens={lens} />
      </Tool>

      <Tool id="settings" icon={<Settings2 size={18} />} title="Display" open={open === 'settings'} onToggle={() => toggle('settings')}>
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
