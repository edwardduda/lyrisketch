// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Draft } from '../api/types'
import { editorBridge, resetWorkspace, useUI } from '../store'

const mocks = vi.hoisted(() => ({
  findRhymes: vi.fn(),
  copyLyrics: vi.fn(() => Promise.resolve()),
}))
vi.mock('../lib/rhymes', async (original) => ({
  ...(await original<typeof import('../lib/rhymes')>()),
  findRhymes: mocks.findRhymes,
  warmUpRhymes: vi.fn(),
}))
vi.mock('../native/platform', async (original) => ({
  ...(await original<typeof import('../native/platform')>()),
  copyLyrics: mocks.copyLyrics,
}))

import { RhymeNotFound } from '../lib/rhymes'
import { RhymeFinder } from './RhymeFinder'

const draft: Draft = { id: 2, song_id: 1, name: 'Rewrite', ordinal: 1, is_scaffold: false, content: '[Verse]\nDancing through the night,\nHolding on to love', updated_at: '' }

beforeEach(() => {
  resetWorkspace()
  editorBridge.getText = () => draft.content
  mocks.findRhymes.mockImplementation(async (word: string, mode: string) =>
    mode === 'perfect' ? [{ word: word === 'love' ? 'shove' : 'light', kind: 'perfect' }] : [{ word: 'mike', kind: 'near' }])
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  resetWorkspace()
})

test('prefills the focused line’s last word and follows the line', async () => {
  useUI.setState({ inspectedLine: 1 })
  render(<RhymeFinder draft={draft} />)
  expect(screen.getByRole('searchbox', { name: 'Find rhymes for' })).toHaveProperty('value', 'night')
  expect(await screen.findByRole('button', { name: 'light' })).toBeTruthy()
  expect(mocks.findRhymes).toHaveBeenLastCalledWith('night', 'perfect', 60)

  useUI.setState({ inspectedLine: 2 })
  await waitFor(() => expect(screen.getByRole('searchbox')).toHaveProperty('value', 'love'))
  expect(await screen.findByRole('button', { name: 'shove' })).toBeTruthy()
})

test('switches to near rhymes for a typed word', async () => {
  useUI.setState({ inspectedLine: 1 })
  render(<RhymeFinder draft={draft} />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'time' } })
  fireEvent.click(screen.getByRole('button', { name: 'Near' }))
  expect(await screen.findByRole('button', { name: 'mike' })).toBeTruthy()
  expect(mocks.findRhymes).toHaveBeenLastCalledWith('time', 'near', 60)

  // moving to another line refills the box with that line's word
  useUI.setState({ inspectedLine: 2 })
  await waitFor(() => expect(screen.getByRole('searchbox')).toHaveProperty('value', 'love'))
})

test('the box can be cleared', async () => {
  useUI.setState({ inspectedLine: 1 })
  render(<RhymeFinder draft={draft} />)
  await screen.findByRole('button', { name: 'light' })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
  expect(screen.getByRole('searchbox')).toHaveProperty('value', '')
  expect(screen.queryByRole('button', { name: 'light' })).toBeNull()
  expect(screen.getByText('Type a word, or move to a line to use its last word.')).toBeTruthy()
})

test('copies a suggestion', async () => {
  useUI.setState({ inspectedLine: 1 })
  render(<RhymeFinder draft={draft} />)
  fireEvent.click(await screen.findByRole('button', { name: 'light' }))
  expect(mocks.copyLyrics).toHaveBeenCalledWith('light')
  expect(await screen.findByText('Copied “light”')).toBeTruthy()
})

test('explains words outside the dictionary', async () => {
  mocks.findRhymes.mockRejectedValue(new RhymeNotFound('blorp'))
  render(<RhymeFinder draft={draft} />)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'blorp' } })
  expect(await screen.findByText('“blorp” isn’t in the rhyme dictionary.')).toBeTruthy()
})

test('More ideas steps through the ranked list and starts over for a new search', async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ word: `word${i}`, kind: 'perfect' as const }))
  mocks.findRhymes.mockResolvedValue(many)
  useUI.setState({ inspectedLine: 1 })
  render(<RhymeFinder draft={draft} />)
  expect(await screen.findByRole('button', { name: 'word0' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'word20' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /More ideas/ }))
  expect(screen.getByRole('button', { name: 'word20' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'word0' })).toBeNull()
  expect(screen.getByText('2 of 3')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: /More ideas/ }))
  expect(screen.getByRole('button', { name: 'word44' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Back to the best/ }))
  expect(screen.getByRole('button', { name: 'word0' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: /More ideas/ }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'time' } })
  expect(await screen.findByRole('button', { name: 'word0' })).toBeTruthy()
  expect(screen.getByText('1 of 3')).toBeTruthy()
})

test('no More ideas button when everything fits', async () => {
  useUI.setState({ inspectedLine: 1 })
  render(<RhymeFinder draft={draft} />)
  await screen.findByRole('button', { name: 'light' })
  expect(screen.queryByRole('button', { name: /More ideas/ })).toBeNull()
})
