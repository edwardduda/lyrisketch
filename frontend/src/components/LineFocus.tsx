import { ChevronLeft, ChevronRight, Pin, PinOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAnalysis, useDraft, useSong } from '../api/hooks'
import type { AnalyzedLine, Draft, DraftAnalysis } from '../api/types'
import { currentLine, lyricPositions, matchLines } from '../lib/lyrics'
import { QueryNotice } from './QueryNotice'
import { ScansionLoader } from './ScansionLoader'
import { editorBridge, useUI } from '../store'

function syllables(line: AnalyzedLine | undefined) {
  if (!line?.profile) return '—'
  const [lo, hi] = line.profile.syllable_range
  return lo === hi ? String(lo) : `${lo}–${hi}`
}

/** Shared line navigation; scaffold data and paired metrics belong only to Compare. */
export function LineFocus({ draft, analysis, compare = false, before, children }: {
  draft: Draft
  analysis: DraftAnalysis | undefined
  compare?: boolean
  before?: (line: AnalyzedLine) => ReactNode
  children: (line: AnalyzedLine, status: string) => ReactNode
}) {
  const { inspectedLine, inspectorPinned, previewRevision, set } = useUI()
  const songQuery = useSong(compare ? draft.song_id : null)
  const song = songQuery.data
  const scaffoldId = !draft.is_scaffold ? song?.drafts.find(d => d.is_scaffold)?.id ?? null : null
  const scaffoldQuery = useDraft(scaffoldId)
  const scaffoldAnalysis = useAnalysis(scaffoldId)
  const text = editorBridge.getText() ?? draft.content
  const entries = lyricPositions(text)
  const after = entries.findIndex(e => e.position.line_number >= (inspectedLine ?? 0))
  const index = after < 0 ? entries.length - 1 : after
  const entry = entries[index]
  const matches = matchLines(text.split('\n'), analysis)

  if (previewRevision) return <p className="tool-hint">Return to the current draft to {compare ? 'compare' : 'inspect'} its lines.</p>
  if (!entry) return <p className="tool-hint">Write a lyric line to start inspecting. Section headers and blank lines are skipped.</p>

  const line = currentLine(entry, matches)
  const referenceEntry = scaffoldQuery.data && lyricPositions(scaffoldQuery.data.content)
    .find(e => e.position.align_key === entry.position.align_key)
  const reference = referenceEntry && currentLine(referenceEntry,
    matchLines(scaffoldQuery.data!.content.split('\n'), scaffoldAnalysis.data))
  // A saved score is only valid for this current pair of texts and section positions.
  if (!reference || line.comparison?.reference_text !== reference.text) line.comparison = null
  const status = matches[entry.position.line_number]?.status ?? 'none'
  const move = (next: number) => {
    const number = entries[next].position.line_number
    editorBridge.selectLine(number)
    set({ inspectedLine: number, selectedLines: [number] })
  }
  const paired = !draft.is_scaffold && scaffoldId != null
  const rows = [
    ['Syllables', syllables(line), syllables(reference)],
    ['Stress', line.profile?.pattern || '—', reference?.profile?.pattern || '—'],
    ['Meter', line.profile?.meter.name ?? '—', reference?.profile?.meter.name ?? '—'],
    ['End word', line.profile?.words.at(-1)?.text ?? '—', reference?.profile?.words.at(-1)?.text ?? '—'],
  ]

  return <>
    {before?.(line)}
    <div className="line-navigation">
      <div className="line-location">
        <strong>{entry.position.section} · line {entry.position.line_index + 1}</strong>
        <span>{index + 1} of {entries.length} lyric lines</span>
      </div>
      <button className="icon-btn small" aria-label="Previous lyric line" disabled={index === 0} onClick={() => move(index - 1)}><ChevronLeft size={17} /></button>
      <button className="icon-btn small" aria-label="Next lyric line" disabled={index === entries.length - 1} onClick={() => move(index + 1)}><ChevronRight size={17} /></button>
      <button className={`icon-btn small pin-line${inspectorPinned ? ' active' : ''}`}
        aria-label={inspectorPinned ? 'Unpin inspected line' : 'Pin inspected line'} aria-pressed={inspectorPinned}
        title={inspectorPinned ? 'Follow the cursor and hovered line' : 'Keep this line while moving through the lyrics'}
        onClick={() => set({ inspectorPinned: !inspectorPinned, inspectedLine: entry.position.line_number })}>
        {inspectorPinned ? <PinOff size={16} /> : <Pin size={16} />}
      </button>
    </div>
    <p className="focus-hint">{inspectorPinned
      ? `Pinned. Use the arrows to ${compare ? 'compare' : 'inspect'} another line.`
      : `Follows your cursor or hover. Pin to keep this ${compare ? 'pair' : 'line'} in view.`}</p>
    {compare && <>
      <QueryNotice query={songQuery} label="scaffold selection" />
      <QueryNotice query={scaffoldAnalysis} label="scaffold analysis" enabled={scaffoldId != null} />
      <div className="line-pair">
        <table className={`line-pair-table${paired ? '' : ' single'}`} aria-label="Draft and scaffold line comparison">
          <thead><tr>
            <th scope="col"><span className="pair-label">Selected draft</span><span>{draft.name}</span></th>
            {paired && <th scope="col"><span className="pair-label">Scaffold</span><span>{scaffoldQuery.data?.name}</span></th>}
          </tr></thead>
          <tbody>
            <tr className="pair-text"><td>{line.text}</td>{paired && <td>{reference?.text ?? (scaffoldQuery.isPending ? <ScansionLoader size="sm" feet={2} meter="anapestic" label="Loading scaffold" /> : scaffoldQuery.isError ? 'Could not load scaffold.' : 'No matching line in this section.')}</td>}</tr>
            {rows.map(([label, value, ref]) => <tr key={label} className={label === 'Stress' ? 'pair-stress' : undefined}>
              <td><span className="pair-label">{label}</span><span>{value}</span></td>
              {paired && <td><span className="pair-label">{label}</span><span>{ref}</span></td>}
            </tr>)}
          </tbody>
        </table>
      </div>
      {scaffoldQuery.isError && <p className="tool-error">Scaffold unavailable. <button className="text-btn" onClick={() => scaffoldQuery.refetch()}>Retry</button></p>}
      {!draft.is_scaffold && song && scaffoldId == null && <p className="tool-hint">Choose a scaffold from the draft menu to compare matching lines.</p>}
      {paired && reference && <p className="focus-hint">Matched by section name, occurrence and lyric position.</p>}
    </>}
    {compare && (!song || (scaffoldId != null && (!scaffoldQuery.data || !scaffoldAnalysis.data)))
      ? null : children(line, status)}
  </>
}
