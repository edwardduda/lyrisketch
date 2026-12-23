import { Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Draft, RhymeKind, RhymeMode, RhymeSuggestion } from '../api/types'
import { lyricPositions } from '../lib/lyrics'
import { findRhymes, lastWord, RhymeNotFound, warmUpRhymes } from '../lib/rhymes'
import { copyLyrics } from '../native/platform'
import { editorBridge, useUI } from '../store'

const KIND_LABELS: Record<RhymeKind, string> = { perfect: 'Perfect', near: 'Near', assonance: 'Same vowel', slant: 'Slant' }

/** Last word of the line the inspector is on (the same line LineFocus shows). */
function focusedWord(draft: Draft, inspectedLine: number | null): string {
  const entries = lyricPositions(editorBridge.getText(draft.id) ?? draft.content)
  const entry = entries.find((e) => e.position.line_number >= (inspectedLine ?? 0)) ?? entries.at(-1)
  return entry ? lastWord(entry.text) : ''
}

type Result = { key: string; results: RhymeSuggestion[] } | { key: string; error: string }

/** Suggestions shown at once; "More ideas" steps through the rest of the ranked list. */
const PAGE = 20
/** How far down the ranking "More ideas" goes. */
const DEPTH = 60

export function RhymeFinder({ draft }: { draft: Draft }) {
  const inspectedLine = useUI((s) => s.inspectedLine)
  const suggested = focusedWord(draft, inspectedLine)
  // What the user typed (an empty box included) stays until they move to another line,
  // which refills the box with that line's last word.
  const [typed, setTyped] = useState<{ value: string; line: number | null } | null>(null)
  const query = typed && typed.line === inspectedLine ? typed.value : suggested
  const [mode, setMode] = useState<Exclude<RhymeMode, 'all'>>('perfect')
  const [result, setResult] = useState<Result | null>(null)
  const [copied, setCopied] = useState<{ word: string; ok: boolean } | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const word = query.trim()
  const key = `${mode}:${word}`
  // which page of suggestions is showing; any new search starts over at the best ones
  const [paging, setPaging] = useState({ key, page: 0 })
  const page = paging.key === key ? paging.page : 0

  useEffect(() => warmUpRhymes(), [])
  useEffect(() => () => clearTimeout(copyTimer.current), [])

  useEffect(() => {
    if (!word) return
    let live = true
    const timer = setTimeout(() => {
      findRhymes(word, mode, DEPTH).then(
        (results) => live && setResult({ key, results }),
        (e: unknown) => live && setResult({
          key,
          error: e instanceof RhymeNotFound ? e.message : 'Rhyme suggestions are unavailable right now.',
        }),
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [word, mode, key])

  const current = word && result?.key === key ? result : null
  const loading = !!word && !current
  const results = current && 'results' in current ? current.results : []
  const pages = Math.ceil(results.length / PAGE)
  const shown = results.slice(page * PAGE, page * PAGE + PAGE)

  const copy = async (word: string) => {
    try {
      await copyLyrics(word)
      setCopied({ word, ok: true })
    } catch {
      setCopied({ word, ok: false })
    }
    clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopied(null), 1500)
  }

  return (
    <div className="rhyme-finder">
      <label className="rhyme-search">
        <Search size={14} aria-hidden />
        <input
          type="search"
          value={query}
          placeholder="Find rhymes for…"
          aria-label="Find rhymes for"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setTyped({ value: e.target.value, line: inspectedLine })}
        />
      </label>
      <div className="segmented" role="group" aria-label="Rhyme type">
        {(['perfect', 'near'] as const).map((m) => (
          <button key={m} className={mode === m ? 'on' : ''} aria-pressed={mode === m} onClick={() => setMode(m)}>
            {m === 'perfect' ? 'Perfect' : 'Near'}
          </button>
        ))}
      </div>
      {loading && <p className="tool-hint small" aria-live="polite">Finding rhymes…</p>}
      {!word && <p className="tool-hint small">Type a word, or move to a line to use its last word.</p>}
      {current && 'error' in current && <p className="tool-hint small" role="status">{current.error}</p>}
      {current && 'results' in current && (current.results.length ? (
        <ul className="rhyme-results" aria-label={`${mode === 'perfect' ? 'Perfect' : 'Near'} rhymes for ${word}`}>
          {shown.map((r) => (
            <li key={r.word}>
              <button
                className={`rhyme-chip kind-${r.kind}`}
                title={`${KIND_LABELS[r.kind]} rhyme. ${copied?.word === r.word && copied.ok ? 'Copied' : 'Copy'}`}
                onClick={() => copy(r.word)}
              >
                {r.word}
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="tool-hint small">No {mode} rhymes found.</p>)}
      {pages > 1 && (
        <button className="text-btn rhyme-more" onClick={() => setPaging({ key, page: (page + 1) % pages })}>
          {page + 1 < pages ? 'More ideas' : 'Back to the best'}
          <span className="rhyme-more-count">{page + 1} of {pages}</span>
        </button>
      )}
      <p className="tool-hint small rhyme-copied" aria-live="polite">{copied ? (copied.ok ? `Copied “${copied.word}”` : `Couldn’t copy “${copied.word}”`) : ''}</p>
    </div>
  )
}
