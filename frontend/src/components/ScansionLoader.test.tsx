// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { METERS, scansionMarks, type Meter } from '../lib/scansion'
import { ScansionLoader } from './ScansionLoader'

afterEach(cleanup)

test('every meter repeats its foot pattern', () => {
  for (const meter of Object.keys(METERS) as Meter[]) {
    const { marks } = scansionMarks(meter, 3)
    expect(marks.map(m => m.type).join('')).toBe(METERS[meter].repeat(3))
    expect(marks.at(-1)?.foot).toBe(2)
  }
})

test('marks start in order within one cycle, and a stressed beat holds longer', () => {
  const { marks } = scansionMarks('iambic')
  expect(marks).toHaveLength(8)
  const ats = marks.map(m => m.at)
  expect(ats[0]).toBe(0)
  expect(ats.every((at, i) => i === 0 || at > ats[i - 1])).toBe(true)
  expect(ats.at(-1)).toBeLessThan(1)
  // iambic: u at 0, S at 1, u at 2. The gap after DUM is longer than the gap after da.
  expect(ats[2] - ats[1]).toBeGreaterThan(ats[1] - ats[0])
})

test('indeterminate loader is a polite status with a hidden label and aria-hidden marks', () => {
  const { container } = render(<ScansionLoader label="Analyzing rhyme" meter="trochaic" feet={2} />)
  const status = screen.getByRole('status')
  expect(status.getAttribute('aria-live')).toBe('polite')
  expect(status.textContent).toBe('Analyzing rhyme')
  expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(container.querySelectorAll('g')).toHaveLength(4)
  expect(container.querySelectorAll('line')).toHaveLength(1)
})

test('determinate loader fills marks and pulses only the leading one', () => {
  const { container, rerender } = render(<ScansionLoader progress={0.45} label="Importing" />)
  const bar = screen.getByRole('progressbar', { name: 'Importing' })
  expect(bar.getAttribute('aria-valuenow')).toBe('45')
  const groups = [...container.querySelectorAll('g')]
  expect(groups.filter(g => g.classList.contains('on'))).toHaveLength(3)
  expect(groups.findIndex(g => g.classList.contains('lead'))).toBe(3)
  rerender(<ScansionLoader progress={1} label="Importing" />)
  expect(container.querySelectorAll('g.on')).toHaveLength(8)
  expect(container.querySelector('g.lead')).toBeNull()
})
