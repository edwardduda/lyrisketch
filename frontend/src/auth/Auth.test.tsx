// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { editorBridge, resetWorkspace, useUI } from '../store'
import { useAuth } from './AuthContext'
import { setApiSession, SESSION_EXPIRED_EVENT } from './session'

const mock = vi.hoisted(() => ({
  initial: null as Session | null,
  listener: null as ((event: AuthChangeEvent, session: Session | null) => void) | null,
  recovery: false,
  auth: { getSession: vi.fn(), onAuthStateChange: vi.fn(), stopAutoRefresh: vi.fn(), signOut: vi.fn() },
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: mock.auth }) }))
vi.mock('../App', () => ({ default: function TestWorkspace() {
  const { account, signOut } = useAuth()
  return <div>Workspace for {account.email}<button onClick={() => void signOut()}>Log out</button></div>
} }))
vi.mock('../settings', () => ({ applySettings: () => () => {} }))
// The landing hero's animated lyric sheet is covered by its own tests.
vi.mock('../components/hero/LyricSheet', () => ({ LyricSheet: () => null }))
import Auth from './Auth'

const session = (id: string): Session => ({ access_token: id, user: { id, email: `${id}@example.test` } }) as Session
beforeEach(() => {
  vi.resetAllMocks()
  resetWorkspace()
  setApiSession(null)
  sessionStorage.clear()
  window.history.replaceState({}, '', '/')
  mock.initial = null
  mock.recovery = false
  mock.auth.onAuthStateChange.mockImplementation(listener => { mock.listener = listener; return { data: { subscription: { unsubscribe: vi.fn() } } } })
  mock.auth.getSession.mockImplementation(async () => {
    if (mock.recovery) mock.listener?.('PASSWORD_RECOVERY', mock.initial)
    return { data: { session: mock.initial }, error: null }
  })
  mock.auth.signOut.mockImplementation(async () => { mock.listener?.('SIGNED_OUT', null); return { error: null } })
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (url === '/api/auth/config') return Response.json({ url: 'https://example.supabase.co', publishableKey: 'sb_publishable_test' })
    if (url === '/api/me') {
      const id = init.headers.Authorization.slice('Bearer '.length)
      return Response.json({ id, email: `${id}@example.test`, profile: { first_name: id, last_name: 'Writer' } })
    }
    throw new Error(`Unexpected request ${url}`)
  }))
})
afterEach(() => { cleanup(); setApiSession(null); vi.unstubAllGlobals() })

test('signed-out visitors see login without mounting or fetching the workspace', async () => {
  render(<Auth />)
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy()
  expect(screen.queryByText(/Workspace for/)).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('restores a session and loads only the verified account', async () => {
  mock.initial = session('alice')
  render(<Auth />)
  expect(await screen.findByText('Workspace for alice@example.test')).toBeTruthy()
})

test('switching accounts discards late responses and resets selected lyrics', async () => {
  let resolveAlice!: (response: Response) => void
  mock.initial = session('alice')
  const original = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation((url, init) => {
    if (url === '/api/me' && (init?.headers as Record<string, string> | undefined)?.Authorization === 'Bearer alice') return new Promise(done => { resolveAlice = done })
    return original(url, init)
  })
  render(<Auth />)
  await waitFor(() => expect(resolveAlice).toBeTypeOf('function'))
  useUI.setState({ songId: 71, draftId: 91 })
  act(() => mock.listener?.('SIGNED_IN', session('bob')))
  expect(await screen.findByText('Workspace for bob@example.test')).toBeTruthy()
  await act(async () => resolveAlice(Response.json({ id: 'alice', email: 'alice@example.test' })))
  expect(screen.queryByText('Workspace for alice@example.test')).toBeNull()
  expect(useUI.getState().draftId).toBeNull()
})

test('failed edit flush retains the workspace and never signs out', async () => {
  mock.initial = session('alice')
  render(<Auth />)
  await screen.findByText('Workspace for alice@example.test')
  editorBridge.flush = vi.fn().mockRejectedValue(new Error('Your latest edits could not be saved. Please retry signing out.'))
  fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
  expect((await screen.findByRole('alert')).textContent).toContain('could not be saved')
  expect(screen.getByText('Workspace for alice@example.test')).toBeTruthy()
  expect(mock.auth.signOut).not.toHaveBeenCalled()
})

test('sign-out waits for an in-flight save before returning to login', async () => {
  mock.initial = session('alice')
  render(<Auth />)
  await screen.findByText('Workspace for alice@example.test')
  let saved!: () => void
  editorBridge.flush = () => new Promise<void>(done => { saved = done })
  fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
  expect(mock.auth.signOut).not.toHaveBeenCalled()
  await act(async () => saved())
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy()
  expect(mock.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
})

test('expiration removes private content immediately', async () => {
  mock.initial = session('alice')
  render(<Auth />)
  await screen.findByText('Workspace for alice@example.test')
  act(() => window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)))
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('session expired')
  expect(screen.queryByText(/Workspace for/)).toBeNull()
})

test('recovery links show password reset and clear URL credentials', async () => {
  mock.initial = session('alice')
  mock.recovery = true
  window.history.replaceState({}, '', '/auth/callback#access_token=test&type=recovery')
  render(<Auth />)
  expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy()
  expect(screen.queryByText(/Workspace for/)).toBeNull()
  expect(window.location.pathname).toBe('/')
  expect(window.location.hash).toBe('')
})

test('expired links return to login with an explicit message and clean URL', async () => {
  window.history.replaceState({}, '', '/auth/callback#error=access_denied&error_description=Expired')
  render(<Auth />)
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('expired')
  expect(window.location.hash).toBe('')
})

test('SDK callback errors return to login instead of a connection-error screen', async () => {
  window.history.replaceState({}, '', '/auth/callback#access_token=expired&type=signup')
  mock.auth.getSession.mockResolvedValue({ data: { session: null }, error: { code: 'otp_expired', message: 'Expired' } })
  render(<Auth />)
  expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('expired')
  expect(window.location.hash).toBe('')
})

test('recovery remains gated after refreshing the tab', async () => {
  mock.initial = session('alice')
  sessionStorage.setItem('songcraft:recovery', 'alice')
  render(<Auth />)
  expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy()
  expect(screen.queryByText(/Workspace for/)).toBeNull()
})

test('recovery stays gated when tab storage is unavailable', async () => {
  mock.initial = session('alice')
  mock.recovery = true
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked') })
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage blocked') })
  render(<Auth />)
  expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy()
  expect(screen.queryByText(/Workspace for/)).toBeNull()
  vi.restoreAllMocks()
})

test('successful confirmation removes URL credentials before opening the workspace', async () => {
  mock.initial = session('alice')
  window.history.replaceState({}, '', '/auth/callback#access_token=fixture&type=signup')
  render(<Auth />)
  expect(await screen.findByText('Workspace for alice@example.test')).toBeTruthy()
  expect(window.location.pathname).toBe('/')
  expect(window.location.hash).toBe('')
})
