// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api/client'
import { beginRequest, sessionEpoch, setApiSession } from './session'

const session = (id: string, token = id): Session => ({ access_token: token, user: { id } }) as Session
afterEach(() => { setApiSession(null); vi.unstubAllGlobals() })

test('token refresh keeps current requests; account change aborts and invalidates them', () => {
  setApiSession(session('alice'))
  const before = sessionEpoch()
  const request = beginRequest()
  setApiSession(session('alice', 'refreshed'))
  expect(sessionEpoch()).toBe(before)
  expect(request.signal.aborted).toBe(false)
  expect(beginRequest().token).toBe('refreshed')
  setApiSession(session('bob'))
  expect(request.signal.aborted).toBe(true)
  expect(request.current()).toBe(false)
  expect(beginRequest().token).toBe('bob')
})

test('late responses cannot return another account’s data even when fetch ignores abort', async () => {
  let resolve!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn((_url, init) => {
    expect(init.headers.Authorization).toBe('Bearer alice')
    return new Promise<Response>(done => { resolve = done })
  }))
  setApiSession(session('alice'))
  const pending = api.projects()
  setApiSession(session('bob'))
  resolve(Response.json([{ id: 1, name: 'Private to Alice' }]))
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
})

test('session changes during response parsing also invalidate the result', async () => {
  let resolve!: (value: unknown) => void
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: () => new Promise(done => { resolve = done }) })))
  setApiSession(session('alice'))
  const pending = api.projects()
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
  setApiSession(null)
  resolve([{ id: 1 }])
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
})
