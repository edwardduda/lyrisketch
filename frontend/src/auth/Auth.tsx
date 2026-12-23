import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createClient } from '@supabase/supabase-js'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import App from '../App'
import type { PluginListenerHandle } from '@capacitor/core'
import { ScansionLoader } from '../components/ScansionLoader'
import { App as NativeApp } from '@capacitor/app'
import { apiURL, exportLyrics, isIOS, mobileCallback, storage } from '../native/platform'
import { Workspace as NativeWorkspace, workspace as currentNativeWorkspace } from '../native/workspace'
import type { SyncStatus } from '../native/workspace'
import { api, networkRequest } from '../api/client'
import { applySettings } from '../settings'
import { editorBridge, resetWorkspace, useUI } from '../store'
import { AuthContext } from './AuthContext'
import type { Account } from './AuthContext'
import { AuthScreen } from './AuthScreen'
import { AuthBackground } from './AuthBackground'
import { authMessage } from './messages'
import { SESSION_EXPIRED_EVENT, setApiSession, sessionEpoch } from './session'

const accountKey = 'native-account'
const configKey = 'native-auth-config'
const keychain = storage(true)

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
  const [cache] = useState(() => new QueryClient({ defaultOptions: { mutations: { networkMode: isIOS ? 'always' : 'online' }, queries: { networkMode: isIOS ? 'always' : 'online', refetchOnWindowFocus: false, retry: (count, error) => count < 1 && !('status' in error && (error.status === 401 || error.status === 403)) } } }))
  const [sync, setSync] = useState<SyncStatus>({ pending: 0, message: '', conflict: false })
  const [native] = useState(() => isIOS ? new NativeWorkspace(account.id, networkRequest, (status, refresh) => {
    setSync(status)
    if (refresh) void cache.invalidateQueries({ predicate: query => ['projects', 'songs', 'song', 'draft', 'revisions', 'overrides', 'analysis'].includes(String(query.queryKey[0])) })
  }) : null)
  useEffect(() => {
    native?.start()
    return () => native?.stop()
  }, [native])
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  async function signOut() {
    if (signingOut) return
    setSigningOut(true)
    setError('')
    try {
      await editorBridge.flush()
      if (useUI.getState().saveStatus === 'error' || useUI.getState().saveStatus === 'dirty') throw new Error('Your latest edits could not be saved. Please retry signing out after saving.')
      if (native) {
        if (await native.count()) {
          if (!window.confirm('Some edits are still on this device. Export them before signing out?')) {
            native.sync()
            throw new Error('Sign out after synchronization, or choose export to save a copy.')
          }
          await exportLyrics('LyriSketch unsynced drafts', await native.exportPending())
          if (!window.confirm('Sign out and remove the downloaded library and any unsynced edits from this device?')) return
        }
        await keychain.removeItem(accountKey)
        await native.clear()
        await client.auth.signOut({ scope: 'local' }).catch(() => {})
        await keychain.removeItem('native-auth-session')
        window.location.reload()
        return
      }
      const { error } = await client.auth.signOut({ scope: 'local' })
      if (error) throw error
    } catch (error) { setError(authMessage(error)) }
    finally { setSigningOut(false) }
  }
  async function deleteAccount(password: string) {
    if (!native) return
    await networkRequest('/mobile/v1/account', { method: 'DELETE', body: JSON.stringify({ password }) })
    await keychain.removeItem(accountKey)
    await keychain.removeItem('native-auth-session')
    await native.clear()
    window.location.reload()
  }
  useEffect(() => () => { void cache.cancelQueries(); cache.clear() }, [cache])
  return <QueryClientProvider client={cache}>
    <AuthContext.Provider value={{ account, signingOut, signOut, deleteAccount: native ? deleteAccount : undefined }}>
      {signingOut && <div className="account-progress" role="status">Saving and signing out…</div>}
      {error && <div className="account-error" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss sign-out error">×</button></div>}
      <App syncStatus={native && <div className="native-sync" role="status">
        <span>{sync.message || (sync.pending ? `${sync.pending} change${sync.pending === 1 ? '' : 's'} to sync` : 'Library sync')}</span>
        {sync.conflict && <button type="button" onClick={() => void native.exportPending().then(text => exportLyrics('LyriSketch unsynced drafts', text)).catch(error => setError(authMessage(error)))}>Export unsynced drafts</button>}
        {sync.message.startsWith('Sign in again') && <button type="button" onClick={() => {
          void keychain.removeItem(accountKey).then(() => keychain.removeItem('native-auth-session')).then(() => window.location.reload())
            .catch(error => setError(authMessage(error)))
        }}>Sign in</button>}
        {sync.conflict
          ? <button type="button" onClick={() => { if (window.confirm('Discard the blocked change and keep the server version?')) void native.resolveConflict().catch(error => setError(authMessage(error))) }}>Keep server version</button>
          : <button type="button" onClick={() => native.sync()}>Sync now</button>}
      </div>} />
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
    let urlListener: PluginListenerHandle | undefined
    let appListener: PluginListenerHandle | undefined
    let lastLink = ''
    const controller = new AbortController()
    async function start() {
      const callback = ['/auth/callback', '/auth/ios-callback'].includes(window.location.pathname)
      const params = new URLSearchParams(window.location.hash.slice(1))
      const callbackError = params.get('error_description') ?? new URLSearchParams(window.location.search).get('error_description')
      try {
        type Config = { url: string; publishableKey: string; detail?: string }
        let config: Config
        try {
          const signal = isIOS ? AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]) : controller.signal
          const response = await fetch(apiURL('/auth/config'), { signal })
          config = await response.json() as Config
          if (!response.ok) throw new Error(config.detail ?? 'Authentication is unavailable. Please try again.')
          if (isIOS) await storage().setItem(configKey, JSON.stringify(config))
        } catch (error) {
          const cached = isIOS ? await storage().getItem(configKey) : null
          if (!cached) {
            if (isIOS) throw new Error('Connect to the internet to set up LyriSketch, then try again.')
            throw error
          }
          config = JSON.parse(cached) as Config
        }
        if (!active) return
        authClient = createClient(config.url, config.publishableKey, { auth: {
          flowType: 'implicit', detectSessionInUrl: !isIOS, persistSession: true, autoRefreshToken: true,
          ...(isIOS ? { storage: keychain, storageKey: 'native-auth-session' } : {}),
        } })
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
        const result = isIOS && !navigator.onLine
          ? { data: { session: null }, error: null }
          : await authClient.auth.getSession()
        if (!active) return
        if (isIOS) {
          const cached = await keychain.getItem(accountKey)
          if (cached && !result.data.session && !sessionStorage.getItem('songcraft:recovery') && (!navigator.onLine || result.error?.name === 'AuthRetryableFetchError')) {
            setAccount(JSON.parse(cached) as Account)
          } else if (cached && result.data.session?.user.id === (JSON.parse(cached) as Account).id) {
            setAccount(JSON.parse(cached) as Account)
          }
        }
        if (result.error && !callback && !isIOS) throw result.error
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
        if (isIOS) {
          const nativeClient = authClient
          const accept = async (url: string) => {
            if (!active || lastLink === url) return
            const parsed = new URL(url)
            if (parsed.origin + parsed.pathname !== mobileCallback) return
            lastLink = url
            const hash = new URLSearchParams(parsed.hash.slice(1))
            const access_token = hash.get('access_token')
            const refresh_token = hash.get('refresh_token')
            if (!access_token || !refresh_token) {
              setMessage('This email link has expired or is invalid. Request a new link.')
              return
            }
            if (hash.get('type') === 'recovery') {
              const existing = await nativeClient.auth.getUser(access_token)
              if (!existing.data.user) { setMessage('Request a new password reset link.'); return }
              recoveryUser = existing.data.user.id
              rememberRecovery(recoveryUser)
              setRecovery(true)
            }
            const next = await nativeClient.auth.setSession({ access_token, refresh_token })
            if (next.error || !next.data.session) {
              setMessage('This email link has expired or is invalid. Request a new link.')
              return
            }
            apply(next.data.session, hash.get('type') === 'recovery')
          }
          const handle = (url: string) => { void accept(url).catch(() => setMessage('Could not open this email link. Try again.')) }
          urlListener = await NativeApp.addListener('appUrlOpen', ({ url }) => handle(url))
          appListener = await NativeApp.addListener('appStateChange', ({ isActive }) => {
            if (isActive) {
              void nativeClient.auth.startAutoRefresh()
              void nativeClient.auth.getSession()
              currentNativeWorkspace()?.sync()
            } else void nativeClient.auth.stopAutoRefresh()
          })
          if (!active) { await urlListener.remove(); await appListener.remove(); return }
          const launch = await NativeApp.getLaunchUrl()
          if (launch?.url) await accept(launch.url)
        }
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
      void urlListener?.remove()
      void appListener?.remove()
      authClient?.auth.stopAutoRefresh()
    }
  }, [attempt])

  const userId = session?.user.id ?? null
  useEffect(() => {
    if (!client || !userId || recovery) return
    let active = true
    api.me().then(async next => {
      if (!active) return
      if (isIOS) await keychain.setItem(accountKey, JSON.stringify(next))
      if (active) setAccount(next)
    }).catch(async error => {
      if (!active || error.name === 'AbortError') return
      if (error.status === 401 || error.status === 403) {
        setMessage(error.message)
        if (isIOS) { await keychain.removeItem(accountKey); setAccount(null) }
        await client.auth.signOut({ scope: 'local' })
      } else if (isIOS) {
        const cached = await keychain.getItem(accountKey)
        if (active && cached && (JSON.parse(cached) as Account).id === userId) setAccount(JSON.parse(cached) as Account)
        else if (active) setError(authMessage(error))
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
    if (isIOS) { await keychain.removeItem(accountKey); setAccount(null) }
    const { error } = await client.auth.signOut({ scope: 'local' })
    if (error) throw error
    rememberRecovery(null)
    setRecovery(false)
    setMessage(updated ? 'Password updated. Sign in with your new password.' : 'Sign in to continue.')
  }

  if (error) return <AuthBackground className="auth-loading"><div><h1>Unable to open your workspace</h1><p role="alert">{error}</p><button className="primary-btn" onClick={() => { setError(''); setInitialized(false); setAccount(null); setClient(null); setAttempt(value => value + 1) }}>Try again</button></div></AuthBackground>
  if (!initialized || !client || (session && !recovery && !account)) return <AuthBackground className="auth-loading"><div><ScansionLoader size="lg" label="Opening LyriSketch" /><p className="auth-loading-caption" aria-hidden="true">Opening LyriSketch…</p></div></AuthBackground>
  if ((!session && !(isIOS && account)) || recovery) return <AuthScreen key={`${recovery}:${message}`} client={client} recovery={recovery} initialMessage={message} onRecoveryDone={finishRecovery} />
  return <Workspace key={`${account!.id}:${sessionEpoch()}`} account={account!} client={client} />
}
