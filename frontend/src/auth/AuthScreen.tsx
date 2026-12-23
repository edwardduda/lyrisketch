import type { SupabaseClient } from '@supabase/supabase-js'
import { ArrowRight, Mail } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ScansionLoader } from '../components/ScansionLoader'
import { HeroCopy, Staves } from '../components/hero/Hero'
import { LyricSheet } from '../components/hero/LyricSheet'
import { isIOS, mobileCallback } from '../native/platform'
import { AuthBackground } from './AuthBackground'
import { authMessage } from './messages'

type Mode = 'login' | 'signup' | 'forgot' | 'check-email' | 'reset'

export function AuthScreen({ client, recovery, initialMessage, onRecoveryDone }: {
  client: SupabaseClient
  recovery: boolean
  initialMessage: string
  onRecoveryDone: (updated?: boolean) => Promise<void>
}) {
  const [mode, setMode] = useState<Mode>(recovery ? 'reset' : 'login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [message, setMessage] = useState(initialMessage)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [canResend, setCanResend] = useState(false)
  const [sentAt, setSentAt] = useState(0)
  const currentMode = recovery ? 'reset' : mode
  const redirectTo = isIOS ? mobileCallback : new URL('/auth/callback', window.location.origin).href

  function changeMode(next: Mode) {
    setMode(next)
    setMessage('')
    setError('')
    setPassword('')
    setCanResend(false)
  }

  // Bring the form heading into view without opening the software keyboard.
  const titleRef = useRef<HTMLHeadingElement>(null)
  const [focusRequest, setFocusRequest] = useState(0)
  useEffect(() => {
    if (!focusRequest) return
    titleRef.current?.focus({ preventScroll: true })
    titleRef.current?.scrollIntoView({ block: 'start' })
  }, [focusRequest])
  function openForm(next: Mode) {
    changeMode(next)
    setFocusRequest(n => n + 1)
  }

  async function resend() {
    if (Date.now() - sentAt < 60_000) { setError('Please wait a minute before requesting another email.'); return }
    setBusy(true)
    setError('')
    try {
      const { error } = await client.auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: redirectTo } })
      if (error) throw error
      setSentAt(Date.now())
      setMessage('Confirmation requested. Check your inbox and spam folder.')
    } catch (error) { setError(authMessage(error)) }
    finally { setBusy(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const normalizedEmail = email.trim()
      if ((currentMode === 'signup' || currentMode === 'reset') && password.length < 8) throw new Error('Use a password with at least eight characters.')
      if (currentMode === 'signup') {
        if (!firstName.trim() || !lastName.trim()) throw new Error('Enter your first and last name.')
        const { data, error } = await client.auth.signUp({
          email: normalizedEmail, password,
          options: { data: { first_name: firstName.trim(), last_name: lastName.trim() }, emailRedirectTo: redirectTo },
        })
        if (error) throw error
        // A session here means the project has disabled required confirmation.
        if (data.session) {
          await client.auth.signOut({ scope: 'local' })
          throw new Error('Email confirmation needs to be enabled by the site owner before signup is available.')
        }
        setEmail(normalizedEmail)
        setPassword('')
        setSentAt(Date.now())
        setMode('check-email')
        setMessage('If this address is eligible, a confirmation email is on its way. Already have an account? Return to sign in.')
      } else if (currentMode === 'login') {
        const { error } = await client.auth.signInWithPassword({ email: normalizedEmail, password })
        if (error) { setCanResend(error.code === 'email_not_confirmed'); throw error }
      } else if (currentMode === 'forgot') {
        const { error } = await client.auth.resetPasswordForEmail(normalizedEmail, { redirectTo })
        if (error) throw error
        setMessage('If an account exists for this email, you’ll receive a password reset link.')
      } else if (currentMode === 'reset') {
        const { error } = await client.auth.updateUser({ password })
        if (error) throw error
        await onRecoveryDone(true)
        setPassword('')
        setMode('login')
        setMessage('Password updated. Sign in with your new password.')
      }
    } catch (error) { setError(authMessage(error)) }
    finally { setBusy(false) }
  }

  const title = currentMode === 'signup' ? 'Create your account' : currentMode === 'forgot' ? 'Reset your password' : currentMode === 'check-email' ? 'Check your email' : currentMode === 'reset' ? 'Choose a new password' : 'Welcome back'
  return (
    <AuthBackground className="auth-page">
      <div className="auth-layout">
        <section className="auth-story hero-scope" aria-label="LyriSketch">
          <Staves />
          <a className="auth-brand" href="/" aria-label="LyriSketch home"><span className="auth-note" aria-hidden="true" /> LyriSketch</a>
          <div className="auth-hero">
            <HeroCopy>
              {!recovery && <>
                <button type="button" className="hero-cta" disabled={busy} onClick={() => openForm('signup')}>Start writing</button>
                <button type="button" className="hero-link" disabled={busy} onClick={() => openForm('login')}>I already have an account</button>
              </>}
            </HeroCopy>
            <LyricSheet />
          </div>
        </section>
        <section className="auth-panel" aria-labelledby="auth-title">
          <div className="auth-card">
            {currentMode === 'check-email' && <Mail className="auth-mail" size={30} />}
            <h2 id="auth-title" ref={titleRef} tabIndex={-1}>{title}</h2>
            <p className="auth-subtitle">{currentMode === 'login' ? 'Sign in to your lyric workspace.' : currentMode === 'signup' ? 'Start a space of your own.' : currentMode === 'forgot' ? 'We’ll email you a link to get back in.' : currentMode === 'reset' ? 'Use at least eight characters.' : `Confirm ${email} to open your workspace.`}</p>
            {message && <p className="auth-notice" role="status">{message}</p>}
            {error && <p className="auth-error" role="alert">{error}</p>}
            {currentMode !== 'check-email' && <form onSubmit={submit} className="auth-form">
              <fieldset disabled={busy}>
                {currentMode === 'signup' && <div className="auth-names">
                  <label>First name<input name="given-name" autoComplete="given-name" required maxLength={100} value={firstName} onChange={e => setFirstName(e.target.value)} /></label>
                  <label>Last name<input name="family-name" autoComplete="family-name" required maxLength={100} value={lastName} onChange={e => setLastName(e.target.value)} /></label>
                </div>}
                {currentMode !== 'reset' && <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></label>}
                {currentMode !== 'forgot' && <label>{currentMode === 'reset' ? 'New password' : 'Password'}<input aria-label={currentMode === 'reset' ? 'New password' : 'Password'} aria-describedby={currentMode === 'signup' ? 'password-hint' : undefined} name="password" type="password" autoComplete={currentMode === 'login' ? 'current-password' : 'new-password'} required minLength={currentMode === 'login' ? undefined : 8} value={password} onChange={e => setPassword(e.target.value)} />{currentMode === 'signup' && <span id="password-hint" className="auth-hint">At least 8 characters</span>}</label>}
                {currentMode === 'login' && <button type="button" className="auth-link auth-forgot" onClick={() => changeMode('forgot')}>Forgot password?</button>}
                <button className="auth-submit" type="submit">{busy ? <ScansionLoader size="sm" feet={2} label="Please wait" /> : currentMode === 'signup' ? 'Create account' : currentMode === 'forgot' ? 'Send reset link' : currentMode === 'reset' ? 'Update password' : 'Sign in'}{!busy && <ArrowRight size={17} />}</button>
              </fieldset>
            </form>}
            {(currentMode === 'check-email' || canResend) && <button className="auth-link auth-resend" disabled={busy} onClick={resend}>Resend confirmation email</button>}
            <div className="auth-switch">
              {currentMode === 'login' ? <>New to LyriSketch? <button className="auth-link" disabled={busy} onClick={() => changeMode('signup')}>Create an account</button></> : currentMode !== 'reset' ? <button className="auth-link" disabled={busy} onClick={() => changeMode('login')}>Back to sign in</button> : <button className="auth-link" disabled={busy} onClick={() => { setBusy(true); void onRecoveryDone().catch(error => { setError(authMessage(error)); setBusy(false) }) }}>Back to sign in</button>}
            </div>
            {currentMode === 'signup' && <p className="auth-fine-print">We’ll send an email to confirm it’s you.</p>}
          </div>
        </section>
      </div>
    </AuthBackground>
  )
}
