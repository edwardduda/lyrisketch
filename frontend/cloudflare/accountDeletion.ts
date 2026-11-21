import type { WorkerEnv } from './worker'

export class DeletionError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function service(env: WorkerEnv, fetcher: typeof fetch, path: string, init: RequestInit) {
  const key = env.SUPABASE_SECRET_KEY
  if (!key) throw new DeletionError(503, 'Account deletion is temporarily unavailable.')
  return fetcher(new URL(path, env.SUPABASE_URL), {
    ...init, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { apikey: key, 'Content-Type': 'application/json',
      ...(!key.startsWith('sb_secret_') ? { Authorization: 'Bearer ' + key } : {}), ...init.headers },
  })
}

async function job(env: WorkerEnv, fetcher: typeof fetch, action: string, owner?: string) {
  const response = await service(env, fetcher, '/rest/v1/rpc/songcraft_account_cleanup', {
    method: 'POST', body: JSON.stringify({ action, owner: owner ?? null }),
  })
  if (!response.ok) throw new DeletionError(503, 'Account deletion is temporarily unavailable.')
  return response.json()
}

export async function deleteAccount(env: WorkerEnv, fetcher: typeof fetch, user: { email: string; id: string },
  password: string, publicKey: string) {
  const credentials = await fetcher(new URL('/auth/v1/token?grant_type=password', env.SUPABASE_URL), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { apikey: publicKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  })
  if (credentials.status === 429) throw new DeletionError(429, 'Too many attempts. Try again later.')
  if (credentials.status >= 500) throw new DeletionError(503, 'Could not verify your password. Try again.')
  const result = await credentials.json().catch(() => null) as { user?: { id?: string } } | null
  if (!credentials.ok || result?.user?.id !== user.id) throw new DeletionError(403, 'The password is incorrect.')
  await job(env, fetcher, 'register', user.id)
  const deletion = await service(env, fetcher, '/auth/v1/admin/users/' + encodeURIComponent(user.id), {
    method: 'DELETE', body: JSON.stringify({ should_soft_delete: false }),
  })
  if (!deletion.ok) throw new DeletionError(503, 'Could not delete your account. Try again.')
}

export async function cleanDeletedAccounts(env: WorkerEnv, fetcher: typeof fetch) {
  try {
    const owners = await job(env, fetcher, 'pending') as string[]
    for (const owner of owners) {
      const paths = await job(env, fetcher, 'paths', owner) as string[]
      if (paths.length) {
        const response = await service(env, fetcher, '/storage/v1/object/critique-interactions', {
          method: 'DELETE', body: JSON.stringify({ prefixes: paths }),
        })
        if (!response.ok) throw new Error('Archive cleanup failed')
      }
      await job(env, fetcher, paths.length ? 'retry' : 'finish', owner)
    }
  } catch {
    console.warn(JSON.stringify({ event: 'account_cleanup_pending' }))
  }
}
