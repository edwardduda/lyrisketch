import { CritiquePanel } from './CritiquePanel'
import {
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import { createWorkingDraft } from '../lib/createWorkingDraft'
import { useAnalysis, useOverrides, useSong } from '../api/hooks'
import type { AnalyzedLine, Draft, LineComparison } from '../api/types'
import { band, groupHue, RHYME_LABELS, stressedWord } from '../lib/format'
import { openRhymeEditor, useUI, type ToolId } from '../store'
import { LineFocus } from './LineFocus'
import { RhymeFinder } from './RhymeFinder'
import { isTouch } from '../lib/phone'
import { ScansionLoader } from './ScansionLoader'

export type { ToolId } from '../store'

interface Props {
  draft: Draft | undefined
  loading?: boolean
  unavailable?: string
  open: ToolId
  setOpen: (id: ToolId) => void
}

const ToolAvailability = createContext<{ loading?: boolean; unavailable?: string }>({})

function Tool(props: {
  id: ToolId
  icon: ReactNode
  title: string
  open: boolean
  children: ReactNode
}) {
  const availability = useContext(ToolAvailability)
  const waiting = availability.loading
  const unavailable = availability.unavailable
  if (!props.open) return null
  return (
    <section className="tool open" aria-labelledby={`tool-title-${props.id}`}>
      <div className="tool-head">
        <span className="tool-icon">{props.icon}</span>
        <h2 className="tool-title" id={`tool-title-${props.id}`}>{props.title}</h2>
      </div>
      <div className="tool-body" aria-busy={!!waiting}>{waiting ? <ScansionLoader size="sm" label="Loading tool" /> : unavailable ? <p className="tool-hint">{unavailable}</p> : props.children}</div>
    </section>
  )
}

function CompareFromScaffold({ draft }: { draft: Draft }) {
  const qc = useQueryClient()
  const { data: song } = useSong(draft.song_id)
  const setDraft = useUI((s) => s.setDraft)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const other = song?.drafts.find((d) => !d.is_scaffold)
  const newDraft = async () => {
    if (creating) return
    setCreating(true); setCreateError('')
    try {
      const created = await createWorkingDraft(qc, draft.song_id, draft.id)
      if (useUI.getState().draftId === draft.id) setDraft(created.id)
    } catch { setCreateError('Could not create a draft. Please try again.') }
    finally { setCreating(false) }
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
        <button className="scope-btn wide" disabled={creating} onClick={newDraft}>
          {creating ? <ScansionLoader size="sm" label="Creating draft" /> : 'New draft from this scaffold'}
        </button>
      )}
      {createError && <p className="tool-error" role="alert">{createError}</p>}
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
    return <p className="tool-hint">Line details will appear after analysis.</p>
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
            {p.meter.feet} {p.meter.feet === 1 ? 'foot' : 'feet'} · {Math.round(p.meter.fit * 100)}% fit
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
      <details className="word-details">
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

    </div>
  )
}

/** Phone sheet grabber: tap toggles half/full; swipe up expands, swipe down shrinks or closes. */
function SheetHandle() {
  const sheet = useUI((s) => s.toolsSheet)
  const set = useUI((s) => s.set)
  const start = useRef<number | null>(null)
  const swiped = useRef(false)
  const full = sheet === 'full'
  return (
    <button
      className="sheet-handle"
      aria-label={full ? 'Shrink tools to show more lyrics' : 'Expand tools'}
      aria-expanded={full}
      onPointerDown={(e) => { start.current = e.clientY; swiped.current = false }}
      onPointerUp={(e) => {
        if (start.current == null) return
        const dy = e.clientY - start.current
        start.current = null
        if (Math.abs(dy) < 24) return
        swiped.current = true
        if (dy < 0) set({ toolsSheet: 'full' })
        else if (full) set({ toolsSheet: 'half' })
        else set({ toolsOpen: false })
      }}
      onPointerCancel={() => { start.current = null }}
      onClick={() => {
        if (swiped.current) { swiped.current = false; return }
        set({ toolsSheet: full ? 'half' : 'full' })
      }}
    >
      <span aria-hidden="true" />
    </button>
  )
}

export function ToolsPanel({ draft, open, setOpen, loading, unavailable }: Props) {
  const analysisQuery = useAnalysis(draft?.id ?? null)
  const analysis = analysisQuery.data
  const corrections = useOverrides(draft?.id ?? null)
  const issue = useUI(s => s.analysisIssue)
  const preview = useUI(s => s.previewRevision)
  const set = useUI((s) => s.set)
  return (
    <ToolAvailability.Provider value={{ loading, unavailable: unavailable ?? (!draft ? 'Open a draft to use this tool.' : preview ? 'Return to the current draft to use tools.' : undefined) }}>
    <aside className="tools" id="song-tools" aria-label="Song tools">
      <SheetHandle />
      <div className="tools-head">
        <Sparkles size={22} strokeWidth={1.5} />
        <span>Tools</span>
        <button className="icon-btn small close-tools" onClick={() => set({ toolsOpen: false })} aria-label="Hide tools">
          <X size={16} />
        </button>
      </div>

      <nav className="tool-switcher" aria-label="Choose a tool">
        {([
          ['inspector', SlidersHorizontal, 'Inspect'],
          ['rhyme', Search, 'Rhymes'],
          ['critique', Sparkles, 'Critique'],
        ] as const).map(([id, Icon, label]) => <button key={id} className={open === id ? 'active' : ''}
          aria-pressed={open === id} aria-label={id === 'inspector' ? 'Line inspector' : label}
          onClick={() => setOpen(id)}><Icon size={18} /><span>{label}</span></button>)}
      </nav>

      <Tool id="critique" icon={<Sparkles size={18} />} title="Critique" open={open === 'critique'}>
        {draft ? <CritiquePanel key={draft.id} draft={draft} /> : <p className="tool-hint">Open a draft to request a critique.</p>}
      </Tool>

      <Tool id="rhyme" icon={<Search size={18} />} title="Rhymes" open={open === 'rhyme'}>
        {draft && <RhymeFinder key={draft.id} draft={draft} />}
        <h3 className="tool-subhead">Rhyme scheme</h3>
        {issue ? <p className="tool-hint">Open Inspect for analysis details.</p> : !analysis ? <p className="tool-hint">Checking rhymes…</p> : analysis.sections.length ? (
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
        {analysis?.sections.length ? <p className="tool-hint small">
          {isTouch() ? 'Tap' : 'Click'} a rhyme letter to change its group or type. You can also edit it in Inspect.
        </p> : null}
      </Tool>

      <Tool id="inspector" icon={<SlidersHorizontal size={18} />} title="Line inspector" open={open === 'inspector'}>
        {corrections.isError && <p className="tool-error" role="alert">Could not load saved rhyme corrections.{' '}
          <button className="text-btn" onClick={() => void corrections.refetch()}>Retry</button></p>}
        {issue && <p className="tool-error" role="alert">{issue.message} {issue.retry &&
          <button className="text-btn" onClick={issue.retry}>Retry</button>}</p>}
        {draft && <>
          <LineFocus draft={draft} analysis={analysis} compare={!draft.is_scaffold}>{(line, status) => <>
            {line.comparison && <ComparisonView c={line.comparison} />}
            <Inspector line={line} status={status} />
          </>}</LineFocus>
          {draft.is_scaffold && <CompareFromScaffold draft={draft} />}
        </>}
      </Tool>
    </aside>
    </ToolAvailability.Provider>
  )
}
