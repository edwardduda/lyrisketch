import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { focuses, reasons } from '../../shared/critique'
import type { Critique, CritiqueInput, FeedbackInput, Focus } from '../../shared/critique'
import { api } from '../api/client'
import type { Draft } from '../api/types'
import { sessionEpoch } from '../auth/session'
import { scopeText, type CritiqueScope } from '../lib/lyrics'
import { isTouch } from '../lib/phone'
import { editorBridge, useUI } from '../store'
import { CritiqueResponse } from './CritiqueResponse'
import { QueryNotice } from './QueryNotice'
import { ScansionLoader } from './ScansionLoader'
import './critique.css'

const message = (e: unknown) => e instanceof Error ? e.message : 'The request could not be completed.'
const historyKey = (id: number) => ['critiques', id]

function FeedbackForm({ critique, onSaved }: { critique: Critique; onSaved: (c: Critique) => void }) {
  const [rating, setRating] = useState<'like' | 'dislike' | null>(critique.feedback?.rating ?? null)
  const [category, setCategory] = useState<FeedbackInput['category']>(critique.feedback?.category ?? null)
  const [explanation, setExplanation] = useState(critique.feedback?.explanation ?? '')
  const [correction, setCorrection] = useState(critique.feedback?.correction ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(Boolean(critique.feedback))
  const event = useRef<{ signature: string; id: string } | null>(null)
  async function submit(next = rating) {
    if (!next || busy || (next === 'dislike' && (!category || !explanation.trim()))) return
    const epoch = sessionEpoch()
    const values = { rating: next, category: next === 'dislike' ? category : null, explanation: next === 'dislike' ? explanation : '', correction: next === 'dislike' ? correction : '' }
    const signature = JSON.stringify(values)
    if (event.current?.signature !== signature) event.current = { signature, id: crypto.randomUUID() }
    setBusy(true); setError(''); setSaved(false)
    try {
      const result = await api.critiqueFeedback(critique.id, { ...values, event_id: event.current.id })
      if (sessionEpoch() !== epoch) return
      onSaved(result); setSaved(true)
    } catch (e) { if (sessionEpoch() === epoch) setError(message(e)) }
    finally { if (sessionEpoch() === epoch) setBusy(false) }
  }
  return <div className="critique-feedback">
    <p className="field-label">Was this helpful?</p>
    <div className="scope-row">
      <button className="scope-btn" disabled={busy} aria-pressed={rating === 'like'} onClick={() => { setRating('like'); void submit('like') }}>Like</button>
      <button className="scope-btn" disabled={busy} aria-pressed={rating === 'dislike'} onClick={() => { setRating('dislike'); setSaved(false) }}>Dislike</button>
    </div>
    {rating === 'dislike' && <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <label>Reason<select required value={category ?? ''} disabled={busy} onChange={e => { setCategory(e.target.value as FeedbackInput['category']); setSaved(false) }}>
        <option value="">Choose a reason</option>{Object.entries(reasons).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>What was unhelpful?<textarea required maxLength={4000} value={explanation} disabled={busy} onChange={e => { setExplanation(e.target.value); setSaved(false) }} /></label>
      <label>A better answer (optional)<textarea maxLength={10000} value={correction} disabled={busy} onChange={e => { setCorrection(e.target.value); setSaved(false) }} /></label>
      <button className="scope-btn wide" disabled={busy || !category || !explanation.trim()}>{busy ? <ScansionLoader size="sm" feet={2} label="Saving" /> : 'Save feedback'}</button>
    </form>}
    {error && <p className="tool-error" role="alert">{error}</p>}
    {saved && <p className="tool-success" role="status">Feedback saved.</p>}
  </div>
}

export function CritiquePanel({ draft }: { draft: Draft }) {
  const qc = useQueryClient()
  const selection = useUI(s => s.critiqueSelection)
  const revision = useUI(s => s.previewRevision)
  const selectedLines = useUI(s => s.selectedLines)
  const [scope, setScope] = useState<CritiqueScope | null>(null)
  const highlighted = selection?.draftId === draft.id ? selection.text : ''
  // Highlighted text wins; otherwise the chosen scope reads the live draft.
  const text = highlighted || (scope ? scopeText(editorBridge.getText(draft.id) ?? draft.content, scope, selectedLines) : '')
  const [focus, setFocus] = useState<Focus>('overall')
  const [question, setQuestion] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [started, setStarted] = useState<number | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState('')
  const [consentBusy, setConsentBusy] = useState(false)
  const [olderBusy, setOlderBusy] = useState(false)
  const olderInFlight = useRef(false)
  const [olderError, setOlderError] = useState('')
  const [older, setOlder] = useState<Critique[]>([])
  const [more, setMore] = useState(true)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const config = useQuery({ queryKey: ['critique-config'], queryFn: api.critiqueConfig, retry: false })
  const history = useQuery({ queryKey: historyKey(draft.id), queryFn: () => api.critiques(draft.id), retry: false,
    refetchInterval: q => q.state.data?.some(c => c.status === 'pending') ? 15000 : false })
  const detail = useQuery({ queryKey: ['critique', selected], queryFn: () => api.critique(selected!), enabled: Boolean(selected), retry: false,
    refetchInterval: q => q.state.data?.status === 'pending' ? 15000 : false })
  const current = detail.data
  const entries = [...(history.data ?? []), ...older].filter((c, i, a) => a.findIndex(v => v.id === c.id) === i)
  const running = started !== null || history.data?.some(c => c.status === 'pending' && c.delivery !== 'batch')
  const queued = entries.filter(c => c.status === 'pending' && c.delivery === 'batch').length
  useEffect(() => {
    if (started === null) return
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [started])
  async function generate(previous?: Critique) {
    if (running || revision) return
    const epoch = sessionEpoch()
    const input: CritiqueInput = { request_id: crypto.randomUUID(), draft_id: draft.id,
      text: previous?.input.text ?? text, focus: previous?.input.focus ?? focus,
      question: previous?.input.question ?? question, parent_id: previous?.id ?? null }
    setStarted(Date.now()); setElapsed(0); setError('')
    try {
      const result = await api.createCritique(input)
      if (sessionEpoch() !== epoch || !mounted.current) return
      qc.setQueryData(['critique', result.id], result); setSelected(result.id)
    } catch (e) {
      if (sessionEpoch() === epoch && mounted.current) { setError(message(e)); setSelected(input.request_id) }
    } finally {
      if (sessionEpoch() === epoch) {
        void qc.invalidateQueries({ queryKey: historyKey(draft.id) })
        if (mounted.current) setStarted(null)
      }
    }
  }
  async function consent(enabled: boolean) {
    const epoch = sessionEpoch(); setConsentBusy(true); setError('')
    try { await api.critiqueConsent(enabled); if (sessionEpoch() === epoch) await config.refetch() }
    catch (e) { if (sessionEpoch() === epoch && mounted.current) setError(message(e)) }
    finally { if (sessionEpoch() === epoch && mounted.current) setConsentBusy(false) }
  }
  async function loadOlder() {
    if (olderInFlight.current) return
    olderInFlight.current = true; setOlderBusy(true); setOlderError('')
    try {
      const page = await api.critiques(draft.id, entries[entries.length - 1]?.created_at)
      if (mounted.current) { setOlder(v => [...v, ...page]); setMore(page.length === 50) }
    } catch (e) { if (mounted.current) setOlderError(message(e)) }
    finally { olderInFlight.current = false; if (mounted.current) setOlderBusy(false) }
  }
  return <div className="critique-panel">
    <label>Critique focus<select value={focus} onChange={e => setFocus(e.target.value as Focus)}>{Object.entries(focuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    {!highlighted && <div className="scope-row" role="group" aria-label="Lyrics to critique">
      {([['line', selectedLines.length > 1 ? `${selectedLines.length} lines` : 'This line'], ['section', 'Section'], ['song', 'Whole song']] as const).map(([id, label]) =>
        <button key={id} className={`scope-btn${scope === id ? ' active' : ''}`} aria-pressed={scope === id}
          disabled={id !== 'song' && !selectedLines.length} onClick={() => setScope(scope === id ? null : id)}>{label}</button>)}
    </div>}
    <label>Selected lyrics<textarea className="critique-preview" readOnly value={revision ? '' : text} placeholder={`Highlight lyrics, or ${isTouch() ? 'tap' : 'click into'} a line and choose This line or Section. Whole song sends the draft.`} /></label>
    {isTouch() && <p className="tool-hint small">Editing is paused while Critique is open. Long-press a word and drag the handles to select several lines.</p>}
    <label>Intent or question (optional)<textarea maxLength={2000} value={question} onChange={e => setQuestion(e.target.value)} /></label>
    <p className="tool-hint small">Your selected lyrics and question will be sent to an AI service and saved in your private critique history.</p>
    {config.isPending && <QueryNotice query={config} label="critique settings" />}
    {config.data && <label className="critique-consent"><input type="checkbox" checked={config.data.consent} disabled={consentBusy} onChange={e => void consent(e.target.checked)} />Contribute new critiques and feedback to model training</label>}
    <p className="tool-hint small">Optional. Contributions include lyrics, questions, AI responses and ratings. Turning this off excludes your contributions from future training datasets.</p>
    {config.data?.message && <p className="tool-hint">{config.data.message}</p>}
    {config.error && <p className="tool-error" role="alert">{message(config.error)} <button className="text-btn" onClick={() => void config.refetch()}>Retry setup check</button></p>}
    {revision && <p className="tool-hint">Return to the current draft to request a critique.</p>}
    {config.data?.batch_enabled && <p className="tool-hint">Some critiques use a queue and can take up to 24 hours. You can close the app and return to history later.</p>}
    <button className="scope-btn wide" disabled={!config.data?.available || !text.trim() || text.length > 20000 || running || !!revision || consentBusy} onClick={() => void generate()}>Get critique</button>
    {text.length > 20000 && <p className="tool-error">Select at most 20,000 characters.</p>}
    {running && <p role="status"><span aria-hidden="true"><ScansionLoader size="sm" feet={2} meter="dactylic" label="" /></span> {started ? `Submitting critique… ${elapsed}s` : 'A critique is running. History updates automatically.'}</p>}
    {queued > 0 && <p role="status">{queued} queued critique{queued === 1 ? '' : 's'}. History updates automatically; you can return later.</p>}
    {error && <p className="tool-error" role="alert">{error}</p>}
    <div className="critique-history" aria-busy={history.isPending || olderBusy}>
      <QueryNotice query={history} label="critique history" />
      <label>Critique history<select disabled={!history.data} value={selected ?? ''} onChange={e => setSelected(e.target.value || null)}><option value="">Choose a saved critique</option>{entries.map(c => <option key={c.id} value={c.id}>{new Date(c.created_at).toLocaleString()} · {focuses[c.input.focus]} · {c.status === 'pending' && c.delivery === 'batch' ? 'queued' : c.status}</option>)}</select></label>
      <button className="text-btn" onClick={() => { void history.refetch(); if (selected) void detail.refetch() }}>Refresh history</button>
      {more && entries.length >= 50 && <button className="text-btn" disabled={olderBusy} onClick={() => void loadOlder()}>{olderBusy ? <ScansionLoader size="sm" feet={2} label="Loading older critiques" /> : 'Load older critiques'}</button>}
      {olderError && <p className="tool-error" role="alert">{olderError} <button className="text-btn" disabled={olderBusy} onClick={() => void loadOlder()}>Retry older critiques</button></p>}
      <QueryNotice query={detail} label="saved critique" enabled={!!selected} />
    </div>
    {current && <article className="critique-result" aria-busy={detail.isFetching}>
      <details><summary>Submitted input · {focuses[current.input.focus]}</summary><pre>{current.input.text}</pre>{current.input.question && <p>{current.input.question}</p>}</details>
      <p className="field-label">{current.status === 'completed' ? 'Critique' : current.status === 'pending' && current.delivery === 'batch' ? 'Queued · results can take up to 24 hours' : current.status}</p>
      {current.response && <CritiqueResponse text={current.response} />}
      {current.error && <p className="tool-error">{current.error}</p>}
      {current.status === 'interrupted' && <p className="tool-hint">This request did not finish saving. It has not been regenerated.</p>}
      {current.response && ['completed', 'truncated'].includes(current.status) && <FeedbackForm key={current.id} critique={current} onSaved={c => { qc.setQueryData(['critique', c.id], c); void history.refetch() }} />}
      <button className="scope-btn wide" disabled={!config.data?.available || running || !!revision || consentBusy} onClick={() => void generate(current)}>Request another critique</button>
    </article>}
  </div>
}
