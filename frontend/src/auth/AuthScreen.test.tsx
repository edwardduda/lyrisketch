// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AuthScreen } from './AuthScreen'

// The landing hero's animated lyric sheet is covered by its own tests.
vi.mock('../components/hero/LyricSheet', () => ({ LyricSheet: () => null }))

const auth = {
  signUp: vi.fn(), signInWithPassword: vi.fn(), resend: vi.fn(),
  resetPasswordForEmail: vi.fn(), updateUser: vi.fn(), signOut: vi.fn(),
}
const client = { auth } as unknown as SupabaseClient
const done = vi.fn()
const mount = (recovery = false, initialMessage = '') => render(<AuthScreen client={client} recovery={recovery} initialMessage={initialMessage} onRecoveryDone={done} />)
beforeEach(() => {
  vi.resetAllMocks()
  for (const fn of Object.values(auth)) fn.mockResolvedValue({ data: { session: null }, error: null })
  done.mockResolvedValue(undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('email account forms', () => {
  test('landing actions focus the form heading and leave input focus to the user', async () => {
    const user = userEvent.setup()
    mount()
    const title = screen.getByRole('heading', { name: 'Welcome back' })
    title.scrollIntoView = vi.fn()

    await user.click(screen.getByRole('button', { name: 'Start writing' }))
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBe(document.activeElement)

    await user.click(screen.getByRole('button', { name: 'I already have an account' }))
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBe(document.activeElement)
    expect(title.scrollIntoView).toHaveBeenCalledTimes(2)
  })

  test('signup sends exactly the required fields, trims names and requires eight characters', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Create an account' }))
    expect(screen.getAllByRole('textbox')).toHaveLength(3)
    await user.type(screen.getByLabelText('First name'), '  Ada  ')
    await user.type(screen.getByLabelText('Last name'), '  Lovelace  ')
    await user.type(screen.getByLabelText('Email'), 'ada@example.test')
    await user.type(screen.getByLabelText('Password'), 'short')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(auth.signUp).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Password'))
    await user.type(screen.getByLabelText('Password'), 'secure-password')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(auth.signUp).toHaveBeenCalledWith({ email: 'ada@example.test', password: 'secure-password', options: { data: { first_name: 'Ada', last_name: 'Lovelace' }, emailRedirectTo: window.location.origin + '/auth/callback' } })
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeTruthy()
    expect(screen.queryByLabelText('Password')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Resend confirmation email' }))
    expect(auth.resend).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('wait a minute')
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
    await user.click(screen.getByRole('button', { name: 'Resend confirmation email' }))
    expect(auth.resend).toHaveBeenCalledWith({ type: 'signup', email: 'ada@example.test', options: { emailRedirectTo: window.location.origin + '/auth/callback' } })
  })

  test('unconfirmed login offers resend without granting workspace access', async () => {
    auth.signInWithPassword.mockResolvedValue({ error: { code: 'email_not_confirmed' } })
    const user = userEvent.setup()
    mount()
    await user.type(screen.getByLabelText('Email'), 'ada@example.test')
    await user.type(screen.getByLabelText('Password'), 'password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(screen.getByRole('alert').textContent).toContain('Confirm your email')
    await user.click(screen.getByRole('button', { name: 'Resend confirmation email' }))
    expect(auth.resend).toHaveBeenCalled()
  })

  test('password reset requests have a neutral success message', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Forgot password?' }))
    await user.type(screen.getByLabelText('Email'), 'ada@example.test')
    await user.click(screen.getByRole('button', { name: 'Send reset link' }))
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('ada@example.test', { redirectTo: window.location.origin + '/auth/callback' })
    expect(screen.getByRole('status').textContent).toContain('If an account exists')
    expect(screen.queryByLabelText('Password')).toBeNull()
  })

  test('recovery updates the password before completing the recovery session', async () => {
    mount(true)
    const input = screen.getByLabelText('New password')
    fireEvent.change(input, { target: { value: 'new-password' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'new-password' })
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(done.mock.invocationCallOrder[0])
  })

  test.each([
    [{ code: 'email_address_not_authorized' }, 'approved test addresses'],
    [{ status: 429 }, 'Too many attempts'],
    [{ code: 'invalid_credentials' }, 'Email or password is incorrect'],
  ])('delivery and authentication errors are explicit: %j', async (error, message) => {
    auth.signInWithPassword.mockResolvedValue({ error })
    mount()
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.test' } })
    const input = screen.getByLabelText('Password')
    fireEvent.change(input, { target: { value: 'password' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(message))
  })
})

test('the sky updates on the clock and resume without disturbing form input', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  try {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...Intl.DateTimeFormat().resolvedOptions(), timeZone: 'UTC',
    })
    vi.setSystemTime(new Date(2026, 0, 1, 5, 15))
    mount()
    const sky = screen.getByRole('main').style
    const dawn = sky.getPropertyValue('--sky-top')
    const email = screen.getByLabelText('Email') as HTMLInputElement
    email.focus()
    fireEvent.change(email, { target: { value: 'draft@example.test' } })
    act(() => { vi.advanceTimersByTime(60_000) })
    const later = sky.getPropertyValue('--sky-top')
    expect(later).not.toBe(dawn)
    vi.setSystemTime(new Date(2026, 0, 1, 22))
    fireEvent(document, new Event('visibilitychange'))
    expect(sky.getPropertyValue('--sky-top')).not.toBe(later)
    expect(document.activeElement).toBe(email)
    expect(email.value).toBe('draft@example.test')
  } finally {
    vi.useRealTimers()
  }
})
