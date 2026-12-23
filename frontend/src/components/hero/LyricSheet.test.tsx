// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { LyricSheet } from './LyricSheet'
import { LAYERS, TIMING, type buildHeroTimeline } from './timeline'
import { REWRITE, VERSE } from './verse'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('verse data is consistent with what the inspector would show', () => {
  for (const line of VERSE.lines) {
    expect(line.fits).toHaveLength(line.text.split(' ').length)
    for (const fit of line.fits) {
      expect(fit).toBeGreaterThanOrEqual(0)
      expect(fit).toBeLessThanOrEqual(1)
    }
    expect(line.pattern.split(' ').every(mark => ['/', '\\', 'x'].includes(mark))).toBe(true)
    expect(line.pattern.split(' ')).toHaveLength(line.syllables)
    expect(line.range[0]).toBeLessThanOrEqual(line.syllables)
    expect(line.range[1]).toBeGreaterThanOrEqual(line.syllables)
    if (line.rhyme) expect(VERSE.lines.filter(l => l.rhyme?.group === line.rhyme!.group).length).toBeGreaterThanOrEqual(2)
  }
})

test('the rewrite pairs with the scaffold line by line', () => {
  expect(REWRITE.lines).toHaveLength(VERSE.lines.length)
  for (const line of REWRITE.lines) {
    expect(line.fits).toHaveLength(line.text.split(' ').length)
    expect(line.pattern.split(' ')).toHaveLength(line.syllables)
    expect(line.fit).toBeGreaterThanOrEqual(0)
    expect(line.fit).toBeLessThanOrEqual(1)
  }
  expect(REWRITE.lines[REWRITE.focus.line]).toBeDefined()
})

test('lyrics are real text and the analysis is hidden from assistive tech (markup tests render the static sheet)', () => {
  const { container } = render(<LyricSheet reducedMotion />)
  const texts = (sel: string) => [...container.querySelectorAll(`${sel} .sheet-line[data-line]`)].map(p => p.textContent?.replace(/[A-Z]$/, ''))
  expect(texts('.sheet-draft.is-scaffold')).toEqual(VERSE.lines.map(l => l.text))
  expect(texts('.sheet-draft:not(.is-scaffold)')).toEqual(REWRITE.lines.map(l => l.text))
  expect(screen.getByText(/Example lyric with its analysis/)).toBeTruthy()
  for (const sel of ['.sheet-rest', '.sheet-band', '.sheet-chip', '.sheet-hl', '.sheet-inspector', '.sheet-compare', '.sheet-strip', '.sheet-bar', '.sheet-cursor']) {
    const els = container.querySelectorAll(sel)
    expect(els.length, sel).toBeGreaterThan(0)
    els.forEach(el => expect(el.closest('[aria-hidden="true"]'), sel).not.toBeNull())
  }
})

test('underline bands and rhyme chips follow the data', () => {
  const { container } = render(<LyricSheet reducedMotion />)
  const first = container.querySelector('.sheet-line[data-line="0"]')!
  expect([...first.querySelectorAll('.sheet-band')].map(b => b.className.replace('sheet-band ', ''))).toEqual(
    ['is-good', 'is-poor', 'is-poor', 'is-good', 'is-good'],
  )
  expect([...container.querySelectorAll('.sheet-chip')].map(c => c.textContent)).toEqual(['A', 'A', 'B', 'B', 'A', 'A', 'B', 'B'])
  expect(container.querySelectorAll('.inspector-pane')).toHaveLength(VERSE.lines.length)
  expect(container.querySelector('.inspector-pane.is-last')?.textContent).toContain('syllables (7–8)')
})

test('the compare panel and status come from the rewrite data', () => {
  const { container } = render(<LyricSheet reducedMotion />)
  expect(screen.getByText('Compared 4 lines, average fit 96%.')).toBeTruthy()
  const panel = container.querySelector('.sheet-compare')!
  expect(panel.textContent).toContain('I type and erase your number')
  expect(panel.textContent).toContain('I almost dial your number')
  expect([...panel.querySelectorAll('.sheet-meter-fill')].map(f => f.className)).toEqual(
    ['sheet-meter-fill is-good', 'sheet-meter-fill is-good', 'sheet-meter-fill is-fair', 'sheet-meter-fill is-good', 'sheet-meter-fill is-fair'],
  )
  expect(container.querySelector('.sheet-line.is-focus')?.textContent).toContain('erase')
})

test('without a rewrite there is no draft strip or compare panel', () => {
  const { container } = render(<LyricSheet rewrite={null} reducedMotion />)
  expect(container.querySelector('.sheet-strip')).toBeNull()
  expect(container.querySelector('.sheet-compare')).toBeNull()
  expect(container.querySelectorAll('.sheet-draft')).toHaveLength(1)
})

test('builds one timeline with a label per layer and starts with the text untyped', () => {
  // An observer that never reports, so the timeline is built but does not play in jsdom.
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const onTimeline = vi.fn<(tl: ReturnType<typeof buildHeroTimeline> | null) => void>()
  const { container } = render(<LyricSheet reducedMotion={false} onTimeline={onTimeline} />)
  const tl = onTimeline.mock.calls.at(-1)?.[0]
  expect(tl).toBeTruthy()
  for (const layer of LAYERS) expect(tl!.labels[layer]).toBe(TIMING[layer].start)
  expect(container.querySelector<HTMLElement>('.sheet-char')!.style.opacity).toBe('0')
  // Direct queries: role queries walk every character span and are slow on this tree.
  expect([...container.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Pause animation', 'Replay animation'])
})

test('reduced motion renders the finished sheet with no timeline or controls', () => {
  const onTimeline = vi.fn()
  const { container } = render(<LyricSheet reducedMotion onTimeline={onTimeline} />)
  expect(container.querySelector('.lyric-sheet')?.classList.contains('is-static')).toBe(true)
  expect(onTimeline).not.toHaveBeenCalledWith(expect.anything())
  expect(container.querySelector('button')).toBeNull()
  container.querySelectorAll<HTMLElement>('.sheet-char').forEach(c => expect(c.style.opacity).toBe(''))
})

test('the homepage shows rhymes, critique and scansion in sequence on every loop', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const onTimeline = vi.fn<(tl: ReturnType<typeof buildHeroTimeline> | null) => void>()
  const { container } = render(<LyricSheet reducedMotion={false} onTimeline={onTimeline} />)
  const tl = onTimeline.mock.calls.at(-1)![0]!
  const panels = [...container.querySelectorAll<HTMLElement>('.sheet-panel')]
  for (let loop = 0; loop < 2; loop++) {
    tl.seek('analyze')
    for (const [layer, name] of [['rhymes', 'Rhyme model'], ['critique', 'Critique'], ['inspect', 'Scansion analysis']] as const) {
      tl.seek(tl.labels[layer] + 1.5)
      const endings = container.querySelectorAll<HTMLElement>('.is-scaffold .sheet-end-tint')
      for (const end of endings) expect(end.style.opacity).toBe(layer === 'rhymes' ? '1' : '0')
      const visible = panels.filter(panel => panel.style.opacity === '1')
      expect(visible).toHaveLength(1)
      expect(visible[0].textContent).toContain(name)
    }
    tl.seek('hold')
  }
})

test('leaves time to read each result and shows slant matches from the verse', () => {
  const { container } = render(<LyricSheet reducedMotion />)
  const pairs = [...container.querySelectorAll('.sheet-rhyme-pair')]
  expect(pairs.map(pair => pair.textContent)).toEqual(['Awindow↔limbo', 'Bthunder↔number'])
  const endings = [...container.querySelectorAll('.is-scaffold .sheet-line[data-line] .sheet-seg:last-child')]
  expect(endings.map(end => end.textContent)).toEqual(['windowA', 'limboA', 'thunderB', 'numberB'])
  expect(container.querySelectorAll('.is-scaffold .sheet-end-tint')).toHaveLength(4)
  expect(VERSE.lines.map(line => line.rhyme?.type)).toEqual([null, 'slant', null, 'slant'])
  expect(TIMING.rhymes.end - TIMING.rhymes.start).toBeGreaterThanOrEqual(8)
  expect(TIMING.critique.end - TIMING.critique.start).toBeGreaterThanOrEqual(9)
  expect((TIMING.inspect.end - TIMING.inspect.start) / VERSE.lines.length).toBeGreaterThanOrEqual(4)
  expect(TIMING.hold.end - TIMING.pair.start).toBeGreaterThanOrEqual(10)
})
