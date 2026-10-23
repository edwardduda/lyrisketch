import { boundedText, critiqueRpc, decodeCritique, CritiqueError } from './critique'
import type { CritiqueEnv } from './critique'
import { archiveCritiqueLogs } from './critiqueLog'

type Api = 'openai' | 'anthropic'
interface Exchange { path: string; status: number; body: string }
interface Batch { id: string; api: Api; input_file_id?: string; submission: Exchange[]; submitted_at: string }
interface Job { id: string; owner_id: string; created_at: string; deadline: string;
  audit: { base_url: string; secret_ref: string | null }; result: { batch: Batch } }
const network: typeof fetch = (input, init) => globalThis.fetch(input, init)

export async function batchRpc(env: CritiqueEnv, action: string, data: Record<string, unknown>, fetcher: typeof fetch) {
  const key = env.SUPABASE_SECRET_KEY
  if (!key || !env.SUPABASE_URL) throw new CritiqueError(503, 'Batch storage is not configured.')
  const r = await fetcher(new URL('/rest/v1/rpc/songcraft_critique_batch', env.SUPABASE_URL), {
    method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json', ...(!key.startsWith('sb_secret_') ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ action, data }), redirect: 'manual', signal: AbortSignal.timeout(10000),
  })
  if (!r.ok) throw new CritiqueError(503, 'Batch storage is unavailable. Apply the critique batch migration before submitting.')
  return r.json()
}

function transport(base: string, api: Api, key: string | null, redact: (s: string) => string, fetcher: typeof fetch, exchanges: Exchange[]) {
  // Never follow provider-returned URLs or redirects with credentials.
  const origin = api === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com'
  if (new URL(base).origin !== origin || new URL(base).pathname.replace(/\/$/, '') !== '/v1') throw new Error('Invalid batch origin')
  return async (path: string, body?: Record<string, unknown> | FormData): Promise<string> => {
    const multipart = body instanceof FormData
    const r = await fetcher(origin + '/v1' + path, {
      method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { ...(multipart ? {} : { 'Content-Type': 'application/json' }),
        ...(api === 'anthropic' ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
          : (key ? { Authorization: `Bearer ${key}` } : {})) },
      ...(body ? { body: multipart ? body : JSON.stringify(body) } : {}),
    })
    const raw = redact(await boundedText(r))
    exchanges.push({ path, status: r.status, body: raw })
    if (!r.ok) throw new Error('Batch provider request failed')
    return raw
  }
}

export async function submitCritiqueBatch(env: CritiqueEnv, actor: string, id: string, api: Api, base: string,
  payload: Record<string, unknown>, key: string | null, redact: (s: string) => string, fetcher: typeof fetch, archive: () => Promise<void>) {
  const submission: Exchange[] = []
  const call = transport(base, api, key, redact, fetcher, submission)
  let batch: Batch | undefined
  try {
    let input_file_id: string | undefined
    let raw: string
    if (api === 'openai') {
      const line = JSON.stringify({ custom_id: id, method: 'POST', url: '/v1/chat/completions', body: payload }) + '\n'
      const form = new FormData()
      form.set('purpose', 'batch'); form.set('file', new Blob([line], { type: 'application/jsonl' }), 'critique.jsonl')
      input_file_id = JSON.parse(await call('/files', form)).id
      if (!input_file_id) throw new Error('Missing batch input file')
      raw = await call('/batches', { input_file_id, endpoint: '/v1/chat/completions', completion_window: '24h', metadata: { critique_id: id } })
    } else {
      const params = { ...payload }; delete params.stream
      raw = await call('/messages/batches', { requests: [{ custom_id: id, params }] })
    }
    const result = JSON.parse(raw)
    if (typeof result.id !== 'string' || !result.id) throw new Error('Missing batch ID')
    batch = { id: result.id, api, input_file_id, submission, submitted_at: new Date().toISOString() }
  } catch {
    // An uncertain submission must not be repeated, even after a browser retry.
    const result = { response: null, error: 'Batch submission failed or could not be confirmed. It has not been automatically retried.',
      raw_response: null, batch_submission: submission, completed_at: new Date().toISOString() }
    await critiqueRpc(env, actor, 'complete', { id, status: 'failed', result }, fetcher)
    await archive()
    return Response.json(await critiqueRpc(env, actor, 'get', { id }, fetcher), { status: 201, headers: { 'Cache-Control': 'no-store' } })
  }
  // Persistence retries attach the same job; they never submit another batch.
  try { await batchRpc(env, 'attach', { id, batch }, fetcher) }
  catch { await batchRpc(env, 'attach', { id, batch }, fetcher) }
  await archive()
  return Response.json(await critiqueRpc(env, actor, 'get', { id }, fetcher), { status: 202, headers: { 'Cache-Control': 'no-store' } })
}

export async function processCritiqueBatches(env: CritiqueEnv, fetcher: typeof fetch = network, filter: Record<string, string> = {}) {
  try {
    const jobs = await batchRpc(env, 'claim', filter, fetcher) as Job[]
    const keys = JSON.parse(env.CRITIQUE_KEYS || '{}') as Record<string, string>
    const secrets = [...Object.values(keys), env.SUPABASE_SECRET_KEY].filter((s): s is string => Boolean(s))
    const redact = (s: string) => secrets.reduce((v, key) => v.split(key).join('[REDACTED]'), s)
    // Bounded and parallel: one slow provider must not prevent other jobs completing.
    const outcomes = await Promise.allSettled(jobs.map(async job => {
      const exchanges: Exchange[] = []
      const batch = job.result.batch
      const key = job.audit.secret_ref ? keys[job.audit.secret_ref] : null
      if (job.audit.secret_ref && !key) return // Restoring the same key allows collection later.
      const api = batch.api
      let status: 'completed' | 'truncated' | 'empty' | 'failed' = 'failed'
      let result: Record<string, unknown> = { response: null, raw_response: null, usage: null, finish_reason: null, model_returned: null }
      try {
        const call = transport(job.audit.base_url, api, key, redact, fetcher, exchanges)
        const path = (api === 'anthropic' ? '/messages/batches/' : '/batches/') + encodeURIComponent(batch.id)
        const state = JSON.parse(await call(path))
        const done = api === 'anthropic' ? state.processing_status === 'ended' : ['completed', 'failed', 'expired', 'cancelled'].includes(state.status)
        if (!done) {
          if (Date.now() <= Date.parse(job.deadline)) return
          result.error = 'The batch did not finish within its processing window.'
        } else if (api === 'openai' && state.status !== 'completed' && !state.output_file_id && !state.error_file_id) {
          result.error = `The batch ${state.status}. Request a new critique to try again.`
        } else {
          const contents = api === 'anthropic' ? await call(path + '/results')
            : await call('/files/' + encodeURIComponent(state.output_file_id || state.error_file_id) + '/content')
          const rows = contents.trim().split('\n').filter(Boolean).map(s => JSON.parse(s))
          const matches = rows.filter(r => r.custom_id === job.id)
          if (matches.length !== 1) throw new Error('Missing or duplicate result')
          const row = matches[0]
          const body = api === 'anthropic' ? row.result?.type === 'succeeded' ? row.result.message : null
            : row.response?.status_code >= 200 && row.response.status_code < 300 && !row.error ? row.response.body : null
          if (!body) result.error = 'The batch could not generate this critique. Request a new sample to try again.'
          else {
            const decoded = decodeCritique(JSON.stringify(body), api)
            status = decoded.status; result = { ...result, ...decoded.result }
          }
          result.batch_result = row
        }
      } catch {
        // Retry only collection, never inference. Give transient faults the processing window.
        if (Date.now() <= Date.parse(job.deadline)) return
        result.error = 'The batch result could not be retrieved within its processing window.'
      }
      result = { ...result, batch: { ...batch, collection: exchanges }, completed_at: new Date().toISOString(), elapsed_ms: Date.now() - Date.parse(job.created_at) }
      await critiqueRpc(env, job.owner_id, 'complete', { id: job.id, status, result }, fetcher)
    }))
    if (outcomes.some(r => r.status === 'rejected')) console.warn(JSON.stringify({ event: 'critique_batch_poll_pending' }))
    await archiveCritiqueLogs(env, fetcher)
  } catch {
    // Includes missing migration / storage outages. Durable jobs remain claimable.
    console.warn(JSON.stringify({ event: 'critique_batch_poll_pending' }))
  }
}
