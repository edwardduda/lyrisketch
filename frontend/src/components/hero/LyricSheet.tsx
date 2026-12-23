import { gsap } from 'gsap'
import { Anchor, AudioLines, GitCompareArrows, MessageSquareText, Pause, Play, RotateCcw, ScanText, SlidersHorizontal } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { band, gray, groupHue, RHYME_LABELS } from '../../lib/format'
import { ScansionLoader } from '../ScansionLoader'
import { buildHeroTimeline, TIMING, type Geometry, type Timing } from './timeline'
import { REWRITE, VERSE, type Rewrite, type RewriteLine, type Verse } from './verse'

// Use the same line endings and group labels as the verse above the results.
const SLANT_RHYMES = ['A', 'B'].map(group => ({
  group,
  words: VERSE.lines.filter(line => line.rhyme?.group === group).map(line => line.text.split(' ').at(-1)),
}))

type Props = {
  /** Draft 1, the scaffold. */
  verse?: Verse
  /** Draft 2, compared to the scaffold; null leaves out the compare beats. */
  rewrite?: Rewrite | null
  timing?: Timing
  /** Replaces the Analyze and Compare labels while they run. Only its wrapper is animated. */
  loader?: ReactNode
  /** Overrides prefers-reduced-motion (the demo uses this to preview the static state). */
  reducedMotion?: boolean
  onTimeline?: (tl: gsap.core.Timeline | null) => void
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduced(mq.matches)
    mq.addEventListener('change', change)
    return () => mq.removeEventListener('change', change)
  }, [])
  return reduced
}

// Layout offsets ignore CSS transforms, so measuring is unaffected by any transform on the card.
function offsetWithin(el: HTMLElement, ancestor: HTMLElement) {
  let x = 0
  let y = 0
  let node: HTMLElement | null = el
  while (node && node !== ancestor) {
    x += node.offsetLeft
    y += node.offsetTop
    node = node.offsetParent as HTMLElement | null
  }
  return { x, y }
}

function measure(block: HTMLElement): Geometry {
  const chars = [...block.querySelectorAll<HTMLElement>('.sheet-char')].map(el => {
    const { x, y } = offsetWithin(el, block)
    return { left: x, right: x + el.offsetWidth, top: y }
  })
  return { chars }
}

/** Per-character spans for the type-on; `first` marks where a new line or word begins. */
function Text({ text, first, typed }: { text: string; first: 'line' | 'word'; typed: boolean }) {
  if (!typed) return text
  return [...text].map((ch, i) => <span key={i} className="sheet-char" data-start={i === 0 ? first : undefined}>{ch}</span>)
}

/** One lyric line as the editor draws it: per-word underlines and a rhyme chip on the last word. */
function Line({ line, index, typed, lit, focus }: { line: Pick<RewriteLine, 'text' | 'fits' | 'rhyme'>; index: number; typed: boolean; lit: boolean; focus?: boolean }) {
  const words = line.text.split(' ')
  return (
    <p className={`sheet-line${lit ? ' is-lit' : ''}${focus ? ' is-focus' : ''}`} data-line={index}>
      <span className="sheet-hl" aria-hidden="true" />
      {words.map((word, wi) => {
        const fit = line.fits[wi] ?? 1
        const last = wi === words.length - 1
        return (
          <span key={wi} className="sheet-seg" style={{ '--seg-rest': gray(fit) } as CSSProperties}>
            {last && line.rhyme && (
              <span className="sheet-end-tint" style={{ '--hue': groupHue(line.rhyme.group) } as CSSProperties} aria-hidden="true" />
            )}
            <Text text={word} first={wi === 0 ? 'line' : 'word'} typed={typed} />
            {!last && ' '}
            <span className="sheet-rest" aria-hidden="true" />
            <span className={`sheet-band is-${band(fit)}`} aria-hidden="true" />
            {last && line.rhyme && (
              <span className="sheet-chip" style={{ '--hue': groupHue(line.rhyme.group) } as CSSProperties} aria-hidden="true">
                {line.rhyme.group}
              </span>
            )}
          </span>
        )
      })}
    </p>
  )
}

/** Automatic feedback status; the loader stands in for the label while it runs. */
function Action({ icon, label, loader }: { icon: ReactNode; label: string; loader: ReactNode }) {
  return (
    <span className="sheet-action">
      <span className="sheet-action-label">{icon}{label}</span>
      <span className="sheet-pulse">{loader}</span>
    </span>
  )
}

// Memoized: the sign-in page re-renders on every keystroke, and the sheet is a few hundred nodes.
export const LyricSheet = memo(function LyricSheet({ verse = VERSE, rewrite = REWRITE, timing = TIMING, loader, reducedMotion, onTimeline }: Props) {
  const prefersReduced = useReducedMotion()
  const isStatic = reducedMotion ?? prefersReduced

  const rootRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const blockRef = useRef<HTMLDivElement>(null)
  const tlRef = useRef<gsap.core.Timeline | null>(null)
  const resumeAt = useRef(0)
  const holds = useRef({ started: false, inView: false, hover: false, focus: false, user: false })
  const [geo, setGeo] = useState<Geometry | null>(null)
  const [userPaused, setUserPaused] = useState(false)

  const sync = useCallback(() => {
    const h = holds.current
    tlRef.current?.paused(!(h.started && h.inView && !h.user && !h.hover && !h.focus))
  }, [])
  const hold = (key: 'hover' | 'focus', on: boolean) => { holds.current[key] = on; sync() }

  useLayoutEffect(() => {
    const block = blockRef.current
    if (!block) return
    let key = ''
    const update = () => {
      const next = measure(block)
      const nextKey = JSON.stringify(next)
      if (nextKey !== key) { key = nextKey; setGeo(next) }
    }
    update()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    ro?.observe(block)
    block.querySelectorAll('.sheet-line').forEach(p => ro?.observe(p))
    let live = true
    document.fonts?.ready.then(() => { if (live) update() })
    return () => { live = false; ro?.disconnect() }
  }, [verse, rewrite])

  useLayoutEffect(() => {
    const root = rootRef.current
    if (isStatic || !geo || !root) return
    let tl: gsap.core.Timeline | undefined
    const ctx = gsap.context(() => { tl = buildHeroTimeline(root, geo, timing) }, root)
    if (!tl) return () => ctx.revert()
    // A rebuild (resize, font swap) continues from where the old timeline was.
    tl.time(resumeAt.current, true)
    tlRef.current = tl
    onTimeline?.(tl)
    sync()
    return () => {
      resumeAt.current = tl!.time()
      tlRef.current = null
      onTimeline?.(null)
      ctx.revert()
    }
  }, [geo, isStatic, timing, onTimeline, sync])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (typeof IntersectionObserver !== 'function') {
      holds.current.started = holds.current.inView = true
      sync()
      return
    }
    const io = new IntersectionObserver(([entry]) => {
      holds.current.inView = entry.isIntersecting
      if (entry.isIntersecting) holds.current.started = true
      sync()
    }, { threshold: 0.35 })
    io.observe(root)
    return () => io.disconnect()
  }, [sync])

  const togglePause = () => {
    const next = !userPaused
    holds.current.user = next
    setUserPaused(next)
    sync()
  }
  const replay = () => {
    holds.current.user = false
    holds.current.started = true
    setUserPaused(false)
    tlRef.current?.restart()
    sync()
  }

  const count = verse.lines.length
  const focus = rewrite?.focus
  const pair = rewrite && focus && rewrite.lines[focus.line] && verse.lines[focus.line]
    ? [{ role: 'Selected draft', name: rewrite.draft, line: rewrite.lines[focus.line] }, { role: 'Scaffold', name: verse.draft, line: verse.lines[focus.line] }]
    : null
  const average = rewrite ? Math.round((rewrite.lines.reduce((sum, l) => sum + l.fit, 0) / rewrite.lines.length) * 100) : 0
  return (
    <figure ref={rootRef} className={`lyric-sheet${isStatic ? ' is-static' : ''}${rewrite ? ' has-rewrite' : ''}`}>
      <figcaption className="sheet-sr">
        Example lyric with its analysis. Rhyme letters mark matching sounds.
        {verse === VERSE && <> Slant rhymes include {SLANT_RHYMES.map(({ words }) => words.join(' and ')).join(', ')}. A critique suggests making the final line more concrete.</>}
        {' '}Scansion shows stress patterns and meter fit
        {rewrite ? ', then a second draft compared line by line to the first.' : '.'}
      </figcaption>
      <div className="sheet-card">
        <div
          ref={bodyRef}
          className="sheet-body"
          tabIndex={isStatic ? undefined : 0}
          onMouseEnter={() => hold('hover', true)}
          onMouseLeave={() => hold('hover', false)}
          onFocus={e => { if (e.target === bodyRef.current) hold('focus', true) }}
          onBlur={e => { if (e.target === bodyRef.current) hold('focus', false) }}
        >
          <div className="sheet-bar" aria-hidden="true">
            <span className="sheet-actions">
              <Action icon={<ScanText size={14} />} label="Live feedback" loader={loader ?? <ScansionLoader size="sm" feet={2} label="Working" />} />
              {rewrite && <Action icon={<GitCompareArrows size={14} />} label="Scaffold fit" loader={loader ?? <ScansionLoader size="sm" feet={2} meter="trochaic" label="Working" />} />}
            </span>
          </div>
          <div className="sheet-statuses" aria-hidden="true">
            <span className="sheet-status">Analyzed {count} lines.</span>
            {rewrite && <span className="sheet-status">Compared {rewrite.lines.length} lines, average fit {average}%.</span>}
          </div>
          <div ref={blockRef} className="sheet-lines">
            <div className="sheet-drafts">
              <section className="sheet-draft is-scaffold" aria-label={`${verse.draft}, the scaffold`}>
                <p className="sheet-line section-header"><Text text={`[${verse.section}]`} first="line" typed /></p>
                {verse.lines.map((line, li) => <Line key={li} line={line} index={li} typed lit={!rewrite && li === count - 1} />)}
              </section>
              {rewrite && (
                <section className="sheet-draft" aria-label={rewrite.draft}>
                  <p className="sheet-line section-header">[{verse.section}]</p>
                  {rewrite.lines.map((line, li) => <Line key={li} line={line} index={li} typed={false} lit={li === focus?.line} focus={li === focus?.line} />)}
                </section>
              )}
            </div>
            <span className="sheet-cursor" aria-hidden="true"><span /></span>
          </div>
          {rewrite && (
            <div className="sheet-strip" aria-hidden="true">
              {[verse.draft, rewrite.draft].map((name, i) => (
                <span key={name} className="sheet-tab">
                  <span className="sheet-tab-on" />
                  <span className="sheet-tab-name">{i === 0 && <Anchor size={11} />}{name}</span>
                  <span className="sheet-tab-dot" />
                </span>
              ))}
            </div>
          )}
        </div>
        {!isStatic && (
          <div className="sheet-controls">
            <button type="button" className="sheet-btn" aria-pressed={userPaused} aria-label="Pause animation" title={userPaused ? 'Resume' : 'Pause'} onClick={togglePause}>
              {userPaused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            </button>
            <button type="button" className="sheet-btn" aria-label="Replay animation" title="Replay" onClick={replay}>
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      <div className="sheet-panels" aria-hidden="true">
        {verse === VERSE && <>
          <aside className="sheet-panel sheet-rhymes">
            <div className="ins-head"><AudioLines size={16} />Rhyme model</div>
            <div className="ins-loc"><strong>Slant rhymes at the ends of lines</strong></div>
            {SLANT_RHYMES.map(({ group, words }) => (
              <div className="sheet-rhyme-pair" key={group}>
                <span className="ins-letter" style={{ '--hue': groupHue(group) } as CSSProperties}>{group}</span>
                <strong>{words[0]}</strong><span>↔</span><strong>{words[1]}</strong>
              </div>
            ))}
          </aside>
          <aside className="sheet-panel sheet-critique">
            <div className="ins-head"><MessageSquareText size={16} />Critique · line 4</div>
            <p className="ins-text">“{verse.lines[3].text}”</p>
            “Almost” leaves us hanging. Show the hesitation by letting us see what your thumb does on the screen.
          </aside>
        </>}
        <aside className="sheet-panel sheet-inspector">
          <div className="ins-head"><SlidersHorizontal size={16} />Scansion analysis</div>
          <div className="ins-panes">
            {verse.lines.map((line, li) => {
              const [lo, hi] = line.range
              return (
                <div key={li} className={`inspector-pane${li === count - 1 ? ' is-last' : ''}`}>
                  <div className="ins-loc">
                    <strong>{verse.section} · line {li + 1}</strong>
                    <span>{li + 1} of {count} lyric lines</span>
                  </div>
                  <p className="ins-text">{line.text}</p>
                  <div className="ins-stats">
                    <div>
                      <span className="ins-value">{line.syllables}</span>
                      <span className="ins-label">syllables{lo !== hi ? ` (${lo}–${hi})` : ''}</span>
                    </div>
                    <div>
                      <span className="ins-value cap">{line.meter.name}</span>
                      <span className="ins-label">{line.meter.feet} feet · {Math.round(line.meter.fit * 100)}% fit</span>
                    </div>
                    {line.rhyme && (
                      <div>
                        <span className="ins-value">
                          <span className="ins-letter" style={{ '--hue': groupHue(line.rhyme.group) } as CSSProperties}>{line.rhyme.group}</span>
                        </span>
                        <span className="ins-label">{line.rhyme.type ? RHYME_LABELS[line.rhyme.type] : 'Anchor'} rhyme</span>
                      </div>
                    )}
                  </div>
                  <code className="ins-pattern">{line.pattern}</code>
                </div>
              )
            })}
          </div>
        </aside>
        {focus && pair && (
          <aside className="sheet-panel sheet-compare">
            <div className="ins-head"><GitCompareArrows size={16} />Scaffold comparison</div>
            <div className="ins-loc">
              <strong>{verse.section} · line {focus.line + 1}</strong>
              <span>{focus.line + 1} of {count} lyric lines</span>
            </div>
            <div className="cmp-pair">
              {pair.map(col => (
                <div key={col.role} className="cmp-col">
                  <div className="cmp-head"><span className="cmp-label">{col.role}</span>{col.name}</div>
                  <p className="cmp-text">{col.line.text}</p>
                  <div className="cmp-row"><span className="cmp-label">Syllables</span>{col.line.syllables}</div>
                </div>
              ))}
            </div>
            <div className="cmp-block">Fit to scaffold</div>
            {focus.scores.map(s => (
              <div key={s.label} className="cmp-meter">
                <span className="cmp-meter-label">{s.label}</span>
                <span className="cmp-track">
                  <span className={`sheet-meter-fill is-${band(s.value)}`} data-value={s.value} style={{ transform: `scaleX(${s.value})` }} />
                </span>
                <span className="cmp-meter-value">{Math.round(s.value * 100)}</span>
              </div>
            ))}
            <ul className="cmp-notes">
              {focus.notes.map(n => <li key={n.text} className={`sheet-note is-${n.severity}`}>{n.text}</li>)}
            </ul>
          </aside>
        )}
      </div>
    </figure>
  )
})
