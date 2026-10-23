import type { CritiqueEnv } from './critique'

const BUCKET = 'critique-interactions'
interface LogEvent { id: string; object_path: string; jsonl: string }

/** Drain a bounded batch of immutable JSONL objects; the DB outbox survives failure.
 * Called after writes and by the scheduled handler. No customer download endpoint. */
export async function archiveCritiqueLogs(env: CritiqueEnv, fetcher: typeof fetch = (input, init) => fetch(input, init)): Promise<void> {
  if (!env.SUPABASE_SECRET_KEY || !env.SUPABASE_URL) return
  const key = env.SUPABASE_SECRET_KEY
  const headers = { apikey: key, ...(!key.startsWith('sb_secret_') ? { Authorization: `Bearer ${key}` } : {}) }
  async function rpc(action: string, event_id?: string) {
    const res = await fetcher(new URL('/rest/v1/rpc/songcraft_critique_archive', env.SUPABASE_URL), {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, event_id }), redirect: 'manual', signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) throw new Error('Archive RPC failed')
    return res.json()
  }
  try {
    const events = await rpc('pending') as LogEvent[]
    if (!events.length) return
    const bucket = await fetcher(new URL(`/storage/v1/bucket/${BUCKET}`, env.SUPABASE_URL), { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) })
    if (!bucket.ok || (await bucket.json() as { public?: boolean }).public !== false) throw new Error('Private archive bucket unavailable')
    for (const event of events) {
      const res = await fetcher(new URL(`/storage/v1/object/${BUCKET}/${event.object_path}`, env.SUPABASE_URL), {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-ndjson', 'x-upsert': 'true' },
        body: event.jsonl, redirect: 'manual', signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) throw new Error('Archive upload failed')
      await rpc('ack', event.id)
    }
  } catch {
    // JSONL is already committed in critique_log; retry on the next write/cron.
    // Do not leak object paths, lyrics, upstream bodies, or secret headers to logs.
    console.warn(JSON.stringify({ event: 'critique_archive_pending' }))
  }
}
