import { gsap } from 'gsap'

/*
 * Layer timings in seconds on one master timeline. Each layer gets a label of the same name, so
 * `tl.seek('compare')` or the demo scrubber jumps straight to it. After `hold`, the analysis
 * fades over `fade` seconds, the card switches back to Draft 1, and the timeline jumps back to
 * `loopFrom`; Draft 1 is only typed once.
 */
export const TIMING = {
  /** Draft 1 (the scaffold) types in. */
  type: { start: 0, end: 4 },
  /** Typing pauses, the loader runs, then "Analyzed 4 lines." */
  analyze: { start: 4, end: 5.4 },
  rhymes: { start: 5.4, end: 14.4 },
  critique: { start: 14.4, end: 24.4 },
  /** Per-word meter-fit underlines draw in reading order. */
  underlines: { start: 24.4, end: 26 },
  /** A simulated hover steps through the lines, an equal share each, with the line inspector. */
  inspect: { start: 26, end: 42 },
  /** The Draft 2 tab opens and its text replaces Draft 1. */
  switch: { start: 42, end: 42.8 },
  /** The working draft opens, the loader runs, then the average fit appears. */
  compare: { start: 42.8, end: 44.2 },
  /** Underlines draw again, shaded by fit to the scaffold, then the rhyme chips. */
  fit: { start: 44.2, end: 45.6 },
  /** The weakest line is hovered and the compare panel shows it next to its scaffold line. */
  pair: { start: 45.6, end: 50 },
  hold: { start: 50, end: 56 },
  fade: 0.5,
  loopFrom: 'analyze',
  /** Keystroke rhythm: random spread per key, and how much longer a new word or line waits. */
  typing: { jitter: 0.45, wordPause: 1.8, linePause: 5, seed: 7 },
}
export type Timing = typeof TIMING
export const LAYERS = ['type', 'analyze', 'rhymes', 'critique', 'underlines', 'inspect', 'switch', 'compare', 'fit', 'pair', 'hold'] as const

/** Layout positions measured by LyricSheet, in px within the lines block. */
export type Geometry = { chars: { left: number; right: number; top: number }[] }

/** Chip opacity at rest and on hover, matching .seg.rhyme-end::after in the editor. */
const CHIP_REST = 0.6
/** Opacity of a running scope button, matching button:disabled in index.css. */
const SWAP = 0.35

// Small seeded PRNG so the "uneven" typing rhythm is the same on every load and scrub.
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const spread = (w: { start: number; end: number }, n: number, dur: number) =>
  ({ dur, each: n > 1 ? Math.max(0, w.end - w.start - dur) / (n - 1) : 0 })

export function buildHeroTimeline(root: HTMLElement, geo: Geometry, timing: Timing = TIMING) {
  const q = gsap.utils.selector(root)
  const [d1 = q, d2] = q('.sheet-draft').map(el => gsap.utils.selector(el))
  const chars = q('.sheet-char') as HTMLElement[]
  const cursor = q('.sheet-cursor')
  const [tab1, tab2] = q('.sheet-tab-on')
  const [analyze, compare] = q('.sheet-action')
  const [analyzed, compared] = q('.sheet-status')
  const inspector = q('.sheet-inspector')
  const panes = q('.inspector-pane')
  const panel = q('.sheet-compare')
  const draft1 = q('.sheet-draft')[0]
  const draft2 = q('.sheet-draft')[1]
  const annotations = (dq: typeof d1) => ({ rests: dq('.sheet-rest'), bands: dq('.sheet-band'), highlights: dq('.sheet-hl'), chips: dq('.sheet-chip') })
  const a1 = annotations(d1)
  const a2 = d2 ? annotations(d2) : { rests: [], bands: [], highlights: [], chips: [] }

  const tl = gsap.timeline({ paused: true })
  for (const layer of LAYERS) tl.addLabel(layer, timing[layer].start)
  tl.addLabel('fade', timing.hold.end)

  // Start states go through gsap.set, not the timeline: a zero-length tween at time 0 would revert
  // to the finished state whenever the playhead returns to 0 (replay, scrubbing).
  gsap.set(chars, { opacity: 0 })
  gsap.set(cursor, { opacity: 1, x: geo.chars[0]?.left ?? 0, y: geo.chars[0]?.top ?? 0 })
  gsap.set([...a1.bands, ...a1.highlights, ...a2.bands, ...a2.highlights, ...panes], { opacity: 0 })
  gsap.set([draft2, tab2, compare, compared, panel].filter(Boolean), { opacity: 0 })
  gsap.set([draft1, tab1, analyze].filter(Boolean), { opacity: 1 })

  // Type-on. Reveal times are weighted keystrokes scaled to fit the layer, leaving a short rest.
  const { jitter, wordPause, linePause, seed } = timing.typing
  const rand = mulberry32(seed)
  const weights = chars.map((c, i) => {
    const pause = i === 0 ? 1 : c.dataset.start === 'line' ? linePause : c.dataset.start === 'word' ? wordPause : 1
    return pause * (1 + jitter * (rand() * 2 - 1))
  })
  const total = weights.reduce((a, b) => a + b, 0) || 1
  const span = Math.max(0.1, timing.type.end - timing.type.start - 0.5)
  let at = timing.type.start
  chars.forEach((c, i) => {
    at += (weights[i] / total) * span
    const g = geo.chars[i]
    // A new line moves the cursor to its start a beat before the first key lands.
    if (i > 0 && c.dataset.start === 'line' && g) tl.set(cursor, { x: g.left, y: g.top }, at - 0.12)
    tl.set(c, { opacity: 1 }, at)
    if (g) tl.set(cursor, { x: g.right, y: g.top }, at)
  })
  tl.to(cursor, { opacity: 0, duration: 0.3 }, timing.type.end - 0.3)

  const feedback = (action: Element | undefined, status: Element | undefined, w: { start: number; end: number }) => {
    if (!action) return
    const aq = gsap.utils.selector(action)
    const done = w.end - 0.35
    tl.fromTo(aq('.sheet-action-label'), { opacity: 1 }, { opacity: 0, duration: 0.1 }, w.start)
    tl.fromTo(aq('.sheet-pulse'), { opacity: 0 }, { opacity: 1, duration: 0.1 }, w.start)
    tl.to(aq('.sheet-pulse'), { opacity: 0, duration: 0.1 }, done)
    tl.to(aq('.sheet-action-label'), { opacity: 1, duration: 0.1 }, done)
    tl.to(action, { opacity: 1, duration: 0.15 }, done)
    if (status) tl.fromTo(status, { opacity: 0, y: 3 }, { opacity: 1, y: 0, duration: 0.3, ease: 'power2.out' }, done)
  }
  const draw = (rests: Element[], w: { start: number; end: number }) => {
    const u = spread(w, rests.length, 0.3)
    tl.fromTo(rests, { scaleX: 0 }, { scaleX: 1, duration: u.dur, stagger: u.each, ease: 'power2.out' }, w.start)
  }
  const pop = (chips: Element[], w: { start: number; end: number }) => {
    const r = spread(w, chips.length, 0.3)
    tl.fromTo(chips, { opacity: 0, scale: 0.6 }, { opacity: CHIP_REST, scale: 1, duration: r.dur, stagger: r.each, ease: 'back.out(2.4)' }, w.start)
  }
  // Hovering a line tints its underlines by band, brightens its chip and highlights the row,
  // like .lyric-line.inspected; `extra` (an inspector pane) shows with it.
  const hover = (line: Element, on: number, off: number | null, extra?: Element) => {
    const lq = gsap.utils.selector(line)
    const lit = [...lq('.sheet-band'), ...lq('.sheet-hl'), extra].filter(Boolean)
    const chip = lq('.sheet-chip')
    tl.to(lit, { opacity: 1, duration: 0.2 }, on)
    if (chip.length) tl.to(chip, { opacity: 1, duration: 0.2 }, on)
    if (off == null) return
    tl.to(lit, { opacity: 0, duration: 0.2 }, off)
    if (chip.length) tl.to(chip, { opacity: CHIP_REST, duration: 0.2 }, off)
  }

  feedback(analyze, analyzed, timing.analyze)
  const lines1 = d1('.sheet-line[data-line]')
  const preview = (selector: string, w: { start: number; end: number }) => {
    const card = q(selector)[0]
    if (!card) return
    tl.fromTo(card, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.3 }, w.start)
    tl.to(card, { opacity: 0, duration: 0.2 }, w.end - 0.2)
  }
  pop(a1.chips, { start: timing.rhymes.start, end: timing.rhymes.start + 1 })
  const endings = d1('.sheet-end-tint')
  if (endings.length) {
    tl.to(endings, { opacity: 1, duration: 0.3, stagger: 0.23 }, timing.rhymes.start)
    tl.to(endings, { opacity: 0, duration: 0.2 }, timing.rhymes.end - 0.2)
  }
  preview('.sheet-rhymes', timing.rhymes)
  preview('.sheet-critique', timing.critique)
  if (q('.sheet-critique').length) {
    const last = a1.highlights.at(-1)
    if (last) {
      tl.to(last, { opacity: 1, duration: 0.2 }, timing.critique.start)
      tl.to(last, { opacity: 0, duration: 0.2 }, timing.critique.end - 0.2)
    }
  }
  draw(a1.rests, timing.underlines)
  const ins = timing.inspect
  const step = (ins.end - ins.start) / Math.max(1, lines1.length)
  tl.fromTo(inspector, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.35, ease: 'power2.out' }, ins.start)
  lines1.forEach((line, i) => hover(line, ins.start + i * step, i < lines1.length - 1 ? ins.start + (i + 1) * step : ins.end - 0.2, panes[i]))

  if (draft2) {
    // Switch to Draft 2, as clicking its tab in the draft strip does.
    const sw = timing.switch.start
    tl.to([draft1, tab1, inspector, analyzed, analyze], { opacity: 0, duration: SWAP }, sw)
    tl.to([draft2, tab2, compare], { opacity: 1, duration: SWAP }, sw + 0.2)

    feedback(compare, compared, timing.compare)
    const f = timing.fit
    const split = f.start + (f.end - f.start) * 0.7
    draw(a2.rests, { start: f.start, end: split })
    pop(a2.chips, { start: split, end: f.end })

    const p = timing.pair
    const focus = d2('.sheet-line.is-focus')[0]
    if (focus) hover(focus, p.start, null)
    tl.fromTo(panel, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.35, ease: 'power2.out' }, p.start + 0.1)
    const fills = q('.sheet-meter-fill')
    tl.fromTo(fills, { scaleX: 0 }, { scaleX: (_: number, el: HTMLElement) => Number(el.dataset.value), duration: 0.5, stagger: 0.15, ease: 'power2.out' }, p.start + 0.4)
    tl.fromTo(q('.sheet-note'), { opacity: 0, y: 3 }, { opacity: 1, y: 0, duration: 0.3, stagger: 0.35 }, p.start + 0.5 + fills.length * 0.15)

    // Fade the analysis, then switch back to Draft 1 with its analysis already hidden, which is
    // exactly the state at `loopFrom`, so the jump back is seamless.
    const fade = timing.hold.end
    tl.to([...a2.rests, ...a2.bands, ...a2.highlights, ...a2.chips, ...panel, compared], { opacity: 0, duration: timing.fade, ease: 'power1.in' }, fade)
    const back = fade + timing.fade
    tl.set(a1.rests, { scaleX: 0 }, back)
    tl.set([...a1.chips, ...a1.bands, ...a1.highlights, ...panes, inspector, analyzed], { opacity: 0 }, back)
    tl.to([draft2, tab2, compare], { opacity: 0, duration: SWAP }, back)
    tl.to([draft1, tab1, analyze], { opacity: 1, duration: SWAP }, back + 0.15)
  } else {
    tl.to([...a1.rests, ...a1.bands, ...a1.highlights, ...a1.chips, ...inspector, analyzed], { opacity: 0, duration: timing.fade, ease: 'power1.in' }, timing.hold.end)
  }

  // Jumping back to `loopFrom` rewinds every layer after it, which restores each one's start state.
  tl.eventCallback('onComplete', () => { tl.play(timing.loopFrom) })
  return tl
}
