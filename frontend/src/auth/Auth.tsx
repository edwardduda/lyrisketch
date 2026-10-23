import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createClient } from '@supabase/supabase-js'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import App from '../App'
import { ScansionLoader } from '../components/ScansionLoader'
import { api } from '../api/client'
import { applySettings } from '../settings'
import { editorBridge, resetWorkspace, useUI } from '../store'
import { AuthContext } from './AuthContext'
import type { Account } from './AuthContext'
import { AuthScreen } from './AuthScreen'
import { authMessage } from './messages'
import { SESSION_EXPIRED_EVENT, setApiSession, sessionEpoch } from './session'

function rememberRecovery(userId: string | null) {
  try {
    if (userId) sessionStorage.setItem('songcraft:recovery', userId)
    else sessionStorage.removeItem('songcraft:recovery')
  } catch { /* tab storage may be blocked */ }
}
function isRecovery(userId: string) {
  try { return sessionStorage.getItem('songcraft:recovery') === userId } catch { return false }
}

function Workspace({ account, client }: { account: Account; client: SupabaseClient }) {
  // Each authenticated mount owns a cache. Late callbacks cannot populate the next account's cache.
  const [cache] = useState(() => new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: (count, error) => count < 1 && !('status' in error && (error.status === 401 || error.status === 403)) } } }))
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  async function signOut() {
    if (signingOut) return
    setSigningOut(true)
    setError('')
    try {
      await editorBridge.flush()
      if (useUI.getState().saveStatus === 'error' || useUI.getState().saveStatus === 'dirty') throw new Error('Your latest edits could not be saved. Please retry signing out after saving.')
      const { error } = await client.auth.signOut({ scope: 'local' })
      if (error) throw error
    } catch (error) { setError(authMessage(error)) }
    finally { setSigningOut(false) }
  }
  useEffect(() => () => { void cache.cancelQueries(); cache.clear() }, [cache])
  return <QueryClientProvider client={cache}>
    <AuthContext.Provider value={{ account, signingOut, signOut }}>
      {signingOut && <div className="account-progress" role="status">Saving and signing out…</div>}
      {error && <div className="account-error" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss sign-out error">×</button></div>}
      <App />
    </AuthContext.Provider>
  </QueryClientProvider>
}

export default function Auth() {
  const [client, setClient] = useState<SupabaseClient | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [initialized, setInitialized] = useState(false)
  const [recovery, setRecovery] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => applySettings(), [])
  useEffect(() => {
    let active = true
    let subscription: { unsubscribe: () => void } | undefined
    let authClient: SupabaseClient | undefined
    let recoveryUser: string | null = null
    const controller = new AbortController()
    async function start() {
      const callback = window.location.pathname === '/auth/callback'
      const params = new URLSearchParams(window.location.hash.slice(1))
      const callbackError = params.get('error_description') ?? new URLSearchParams(window.location.search).get('error_description')
      try {
        const response = await fetch('/api/auth/config', { signal: controller.signal })
        const config = await response.json() as { url: string; publishableKey: string; detail?: string }
        if (!response.ok) throw new Error(config.detail ?? 'Authentication is unavailable. Please try again.')
        if (!active) return
        authClient = createClient(config.url, config.publishableKey, { auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } })
        const apply = (next: Session | null, passwordRecovery = false) => {
          if (!active) return
          if (passwordRecovery && next) { recoveryUser = next.user.id; rememberRecovery(next.user.id) }
          if (!next) { recoveryUser = null; rememberRecovery(null) }
          const previous = sessionEpoch()
          setApiSession(next)
          if (sessionEpoch() !== previous) { resetWorkspace(); setAccount(null); setError('') }
          setSession(next)
          setRecovery(Boolean(next && (recoveryUser === next.user.id || isRecovery(next.user.id))))
        }
        subscription = authClient.auth.onAuthStateChange((event, next) => {
          apply(next, event === 'PASSWORD_RECOVERY')
        }).data.subscription
        const result = await authClient.auth.getSession()
        if (!active) return
        if (result.error && !callback) throw result.error
        if (result.error && callback) {
          apply(null)
          setMessage('This email link is invalid, expired, or already used. Request a new confirmation or password reset link.')
          setClient(authClient)
          setInitialized(true)
          return
        }
        if (callbackError) {
          await authClient.auth.signOut({ scope: 'local' })
          apply(null)
        } else apply(result.data.session)
        if (callbackError) setMessage('This email link is invalid, expired, or already used. Request a new confirmation or password reset link.')
        else if (callback && !result.data.session) setMessage('This email link is invalid, expired, or already used. Request a new one.')
        setClient(authClient)
        setInitialized(true)
      } catch (error) {
        if (active) { setError(authMessage(error)); setInitialized(true) }
      } finally {
        // Never retain email-link credentials in the URL/history.
        if (active && (callback || params.has('access_token') || params.has('error'))) window.history.replaceState({}, '', '/')
      }
    }
    void start()
    return () => {
      active = false
      controller.abort()
      subscription?.unsubscribe()
      authClient?.auth.stopAutoRefresh()
    }
  }, [attempt])

  const userId = session?.user.id ?? null
  useEffect(() => {
    if (!client || !userId || recovery) return
    let active = true
    api.me().then(next => { if (active) setAccount(next) }).catch(async error => {
      if (!active || error.name === 'AbortError') return
      if (error.status === 401 || error.status === 403) {
        setMessage(error.message)
        await client.auth.signOut({ scope: 'local' })
      } else setError(authMessage(error))
    })
    return () => { active = false }
  }, [client, userId, recovery, attempt])

  useEffect(() => {
    const expire = () => {
      setMessage('Your session expired. Sign in again to continue.')
      setApiSession(null)
      resetWorkspace()
      setSession(null)
      setAccount(null)
      if (client) void client.auth.signOut({ scope: 'local' })
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, expire)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, expire)
  }, [client])

  async function finishRecovery(updated = false) {
    if (!client) return
    const { error } = await client.auth.signOut({ scope: 'local' })
    if (error) throw error
    rememberRecovery(null)
    setRecovery(false)
    setMessage(updated ? 'Password updated. Sign in with your new password.' : 'Sign in to continue.')
  }

  if (error) return <main className="auth-loading"><div><h1>Unable to open your workspace</h1><p role="alert">{error}</p><button className="primary-btn" onClick={() => { setError(''); setInitialized(false); setAccount(null); setClient(null); setAttempt(value => value + 1) }}>Try again</button></div></main>
  if (!initialized || !client || (session && !recovery && !account)) return <main className="auth-loading"><div><ScansionLoader size="lg" label="Opening LyriSketch" /><p className="auth-loading-caption" aria-hidden="true">Opening LyriSketch…</p></div></main>
  if (!session || recovery) return <AuthScreen key={`${recovery}:${message}`} client={client} recovery={recovery} initialMessage={message} onRecoveryDone={finishRecovery} />
  return <Workspace key={`${account!.id}:${sessionEpoch()}`} account={account!} client={client} />
}
