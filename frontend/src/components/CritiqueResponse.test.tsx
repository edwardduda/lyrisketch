// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { parseCritique } from '../lib/critiqueMarkdown'
import { CritiqueResponse } from './CritiqueResponse'

test('parses headings, lists, quotes and paragraphs', () => {
  const blocks = parseCritique('**What I’m hearing**\nA line\nthat wraps.\n\nWhere we could explore\n- one\n- two\n  continued\n\n> “a lyric”\n> second\n\n---\n## One next move\n1. try it')
  expect(blocks).toEqual([
    { kind: 'heading', text: 'What I’m hearing' },
    { kind: 'para', text: 'A line that wraps.' },
    { kind: 'heading', text: 'Where we could explore' },
    { kind: 'list', ordered: false, items: ['one', 'two continued'] },
    { kind: 'quote', text: '“a lyric”\nsecond' },
    { kind: 'rule' },
    { kind: 'heading', text: 'One next move' },
    { kind: 'list', ordered: true, items: ['try it'] },
  ])
})

test('renders inline formatting as elements and never as raw HTML', () => {
  const { container } = render(<CritiqueResponse text={'Keep **“find your face”** and *this* `x`. <img src=x onerror=alert(1)>'} />)
  expect(container.querySelector('strong q.lyric-quote')?.textContent).toBe('find your face')
  expect(container.querySelector('em')?.textContent).toBe('this')
  expect(container.querySelector('code')?.textContent).toBe('x')
  expect(container.querySelector('img')).toBeNull()
  expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
})

test('plain responses still render as a paragraph', () => {
  const { container } = render(<CritiqueResponse text="The shift in agency works." />)
  expect(container.querySelector('p')?.textContent).toBe('The shift in agency works.')
})
