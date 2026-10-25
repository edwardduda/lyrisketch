import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { handleApi } from './worker'
import type { WorkerEnv } from './worker'
import { archiveCritiqueLogs } from './critiqueLog'
import { processCritiqueBatches } from './critiqueBatch'
import { messagesFor, scansionFor, selectProvider } from './critique'
import type { Critique, CritiqueExport } from '../shared/critique'

const db = new PGlite()
const alice = '11111111-1111-4111-8111-111111111111'
const bob = '22222222-2222-4222-8222-222222222222'
const unconfirmed = '33333333-3333-4333-8333-333333333333'
const provider = { id: 'first', base_url: 'https://model.test/v1', model: 'model-a', secret_ref: 'first' }
const env: WorkerEnv = { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', SUPABASE_SECRET_KEY: 'sb_secret_test',
  CRITIQUE_PROVIDERS: JSON.stringify([provider]), CRITIQUE_KEYS: JSON.stringify({ first: 'test-provider-secret' }) }
let draftId: number
let generated: unknown[] = []
let providerResult: () => Promise<Response>
let failCompletion = false
let failArchive = false
let publicBucket = false
let batchDone = false
let batchFail = false
let failBatchAttach = false
let missingBatchRpc = false
let batchSubmissions = 0
let batchSubmissionFails = false
const batchInputs = new Map<string, { custom_id: string; api: string }>()
const files = new Map<string, string>()
async function sql(role: string, actor: string, query: string, values: unknown[] = []) {
  await db.exec('BEGIN')
  try {
    await db.exec(`set local role ${role}`)
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [actor])
    const result = await db.query<{ result: unknown }>(query, values)
    await db.exec('COMMIT'); return result.rows[0]?.result
  } catch (e) { await db.exec('ROLLBACK'); throw e }
}
const fetcher: typeof fetch = async (input, init) => {
  const url = String(input)
  if (url.startsWith('https://api.openai.com/') || url.startsWith('https://api.anthropic.com/')) {
    const api = url.includes('anthropic.com') ? 'anthropic' : 'openai'
    const headers = init?.headers as Record<string, string>
    expect(api === 'openai' ? headers.Authorization : headers['x-api-key']).toBe(api === 'openai' ? 'Bearer test-provider-secret' : 'test-provider-secret')
    if (url.endsWith('/files') && init?.method === 'POST') {
      const file = (init.body as FormData).get('file') as File
      const row = JSON.parse(await file.text())
      batchInputs.set('file_' + row.custom_id, { custom_id: row.custom_id, api })
      generated.push(row.body)
      return Response.json({ id: 'file_' + row.custom_id })
    }
    if (url.endsWith('/batches') && init?.method === 'POST') {
      batchSubmissions++
      if (batchSubmissionFails) throw new Error('Connection lost after submission')
      const data = JSON.parse(String(init.body))
      const item = api === 'openai' ? batchInputs.get(data.input_file_id)! : { custom_id: data.requests[0].custom_id, api }
      if (api === 'anthropic') generated.push(data.requests[0].params)
      batchInputs.set('batch_' + item.custom_id, item)
      return Response.json({ id: 'batch_' + item.custom_id, status: 'validating', processing_status: 'in_progress' })
    }
    if (url.endsWith('/results') || url.endsWith('/content')) {
      const id = url.split('/').at(-2)!
      const item = batchInputs.get(decodeURIComponent(id))!
      const message = await (await providerResult()).json()
      return new Response(JSON.stringify({ custom_id: item.custom_id, ...(item.api === 'openai'
        ? { response: { status_code: 200, body: message } }
        : { result: { type: 'succeeded', message } }) }) + '\n')
    }
    const id = decodeURIComponent(url.split('/').at(-1)!)
    const item = batchInputs.get(id)!
    if (batchFail) return Response.json({ status: 'failed', errors: { message: 'Bad input' } })
    return Response.json(api === 'openai'
      ? { status: batchDone ? 'completed' : 'in_progress', output_file_id: batchDone ? 'file_' + item.custom_id : null }
      : { processing_status: batchDone ? 'ended' : 'in_progress' })
  }
  if (url.startsWith('https://model.test/')) {
    generated.push(JSON.parse(String(init?.body)))
    const headers = init?.headers as Record<string, string>
    if (url.endsWith('/messages')) {
      expect(headers['x-api-key']).toBe('test-provider-secret')
      expect(headers['anthropic-version']).toBe('2023-06-01')
      expect(headers.Authorization).toBeUndefined()
    } else expect(headers.Authorization).toBe('Bearer test-provider-secret')
    return providerResult()
  }
  const token = (init?.headers as Record<string, string> | undefined)?.Authorization?.slice(7)
  if (url.endsWith('/auth/v1/user')) {
    if (![alice, bob, unconfirmed].includes(token)) return Response.json({}, { status: 401 })
    return Response.json({ id: token, email: 'writer@example.test', email_confirmed_at: token === unconfirmed ? null : '2026-10-21T00:00:00Z' })
  }
  if (url.includes('/storage/v1/bucket/')) return Response.json({ public: publicBucket })
  if (url.includes('/storage/v1/object/')) {
    if (failArchive) return Response.json({}, { status: 503 })
    files.set(url, String(init?.body)); return Response.json({})
  }
  const payload = JSON.parse(String(init?.body))
  if (url.endsWith('/songcraft_critique_batch')) {
    if (missingBatchRpc || (failBatchAttach && payload.action === 'attach')) return Response.json({}, { status: 503 })
    const result = await sql('service_role', '', 'select public.songcraft_critique_batch($1,$2) as result', [payload.action, payload.data])
    return Response.json(result)
  }
  if (url.endsWith('/songcraft_critique_archive')) {
    const result = await sql('service_role', '', 'select public.songcraft_critique_archive($1,$2) as result', [payload.action, payload.event_id ?? null])
    return Response.json(result)
  }
  if (url.endsWith('/songcraft_critique') && payload.action === 'complete' && failCompletion) return Response.json({}, { status: 503 })
  try {
    const result = url.endsWith('/songcraft_critique')
      ? await sql('service_role', '', 'select public.songcraft_critique($1, $2, $3) as result', [payload.action, payload.actor_user_id, payload.data])
      : await sql('authenticated', token, 'select public.songcraft_api($1, $2) as result', [payload.action, payload.data])
    return Response.json(result)
  } catch (e) {
    const error = e as { message: string; code: string }
    return Response.json({ message: error.message, code: error.code }, { status: 400 })
  }
}
function request(path: string, method = 'GET', data?: unknown, actor = alice, overrides: Partial<WorkerEnv> = {}) {
  return handleApi(new Request('https://app.test/api' + path, { method,
    headers: { Authorization: `Bearer ${actor}`, 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) }), { ...env, ...overrides }, fetcher)
}
async function ok<T>(path: string, method = 'GET', data?: unknown, actor = alice) {
  const response = await request(path, method, data, actor)
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBeLessThan(400)
  return result as T
}
const input = () => ({ request_id: crypto.randomUUID(), draft_id: draftId, text: '  half a line\n“another” line!  ', focus: 'meaning', question: 'Preserve the ambiguity.', parent_id: null })
const feedback = () => ({ event_id: crypto.randomUUID(), rating: 'dislike', category: 'assumptions', explanation: 'The listener is not necessarily a different person.', correction: 'Discuss the shift in agency.' })
async function exported(scope = 'personal', actor = alice, extra = '') {
  let after: string | undefined, records: CritiqueExport[] = []
  const until = new Date().toISOString()
  do {
    const rows = await sql('service_role', '', 'select public.songcraft_critique($1,$2,$3) as result', ['export', actor,
      { ...Object.fromEntries(new URLSearchParams(extra)), training: scope === 'training', until, after,
        ...(scope === 'training' ? { outcome: 'completed', rating: new URLSearchParams(extra).get('rating') || 'rated' } : {}) }]) as CritiqueExport[]
    records = records.concat(rows); after = rows.length === 5 ? rows[rows.length - 1].id : undefined
  } while (after)
  return records
}
beforeAll(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean default false, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, service_role;`)
  await db.exec(readFileSync(new URL('../../docs/supabase-schema.sql', import.meta.url), 'utf8'))
  for (const actor of [alice, bob, unconfirmed]) await db.query(`insert into auth.users values($1, 'writer@example.test', $2, false, '{"first_name":"Test","last_name":"Writer"}')`, [actor, actor === unconfirmed ? null : '2026-10-21T00:00:00Z'])
  const project = await ok<{ id: number }>('/projects', 'POST', { name: 'Critique tests' })
  const song = await ok<{ drafts: { id: number }[] }>('/songs', 'POST', { project_id: project.id })
  draftId = song.drafts[0].id
}, 30000)
afterAll(async () => db.close())
beforeEach(async () => {
  generated = []; failCompletion = false; failArchive = false; publicBucket = false; files.clear()
  batchDone = false; batchFail = false; failBatchAttach = false; missingBatchRpc = false; batchSubmissionFails = false; batchSubmissions = 0; batchInputs.clear()
  await db.exec('delete from songcraft.critique_log; delete from songcraft.critiques; delete from songcraft.critique_consent;')
  providerResult = async () => Response.json({ model: 'actual-model', choices: [{ message: { content: 'Keep the ambiguity.\nIt supports the turn.' }, finish_reason: 'stop' }], usage: { completion_tokens: 10 } })
})

const batchEnv = (api = 'openai'): Partial<WorkerEnv> => ({ CRITIQUE_PROVIDERS: JSON.stringify([{
  ...provider, api, generation_mode: 'batch', base_url: api === 'openai' ? 'https://api.openai.com/v1' : 'https://api.anthropic.com/v1',
  parameters: api === 'openai' ? { max_completion_tokens: 4000, reasoning_effort: 'medium' }
    : { max_tokens: 4000, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } },
}]) })

test.each(['openai', 'anthropic'])('%s batch queues once, survives reload and saves final JSONL', async api => {
  if (api === 'anthropic') providerResult = async () => Response.json({ type: 'message', model: 'claude-haiku-5-5',
    content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Keep this image.' }], stop_reason: 'end_turn', usage: { output_tokens: 50 } })
  const body = input()
  const response = await request('/critiques', 'POST', body, alice, batchEnv(api))
  expect(response.status).toBe(202)
  expect(await response.json()).toMatchObject({ status: 'pending', delivery: 'batch', response: null })
  expect(batchSubmissions).toBe(1)
  expect((await request('/critiques', 'POST', body, alice, batchEnv(api))).status).toBe(200)
  expect(batchSubmissions).toBe(1)
  const record = (await exported())[0]
  expect(record.audit.generation_mode).toBe('batch')
  expect(record.result?.batch).toMatchObject({ api })
  const logs = [...files.values()].map(s => JSON.parse(s))
  expect(logs.map(l => l.event_type)).toContain('batch_submitted')
  expect(JSON.stringify(logs)).not.toContain('test-provider-secret')
  batchDone = true
  await processCritiqueBatches({ ...env, ...batchEnv(api) }, fetcher)
  const saved = await ok<Critique>('/critiques/' + body.request_id)
  expect(saved.status).toBe('completed')
  expect(saved.response).not.toContain('hidden')
  const final = (await exported())[0]
  expect(final.result?.batch_result).toBeTruthy()
  expect(final.result?.usage).toBeTruthy()
  expect([...files.values()].map(s => JSON.parse(s)).at(-1)).toMatchObject({ event_type: 'result', interaction: { status: 'completed' } })
  expect(batchSubmissions).toBe(1)
})

test('batch migration is required before contacting a paid provider', async () => {
  missingBatchRpc = true
  expect((await request('/critiques', 'POST', input(), alice, batchEnv())).status).toBe(503)
  expect(batchSubmissions).toBe(0)
  expect(generated).toHaveLength(0)
})

test('batch attachment persistence failure never repeats inference on browser retry', async () => {
  failBatchAttach = true
  const body = input()
  expect((await request('/critiques', 'POST', body, alice, batchEnv())).status).toBe(503)
  failBatchAttach = false
  expect((await request('/critiques', 'POST', body, alice, batchEnv())).status).toBe(200)
  expect(batchSubmissions).toBe(1)
})

test('provider batch failure is recorded without rerouting or resubmission', async () => {
  const body = input()
  await request('/critiques', 'POST', body, alice, batchEnv())
  batchFail = true
  await processCritiqueBatches({ ...env, ...batchEnv() }, fetcher)
  expect((await ok<Critique>('/critiques/' + body.request_id)).status).toBe('failed')
  expect(batchSubmissions).toBe(1)
})

test('browser roles cannot read queue metadata or forge batch jobs', async () => {
  await expect(sql('authenticated', alice, 'select count(*) as result from songcraft.critique_batches')).rejects.toThrow()
  await expect(sql('authenticated', alice, "select public.songcraft_critique_batch('claim','{}') as result")).rejects.toThrow()
  await expect(sql('anon', '', "select public.songcraft_critique_batch('attach','{}') as result")).rejects.toThrow()
})

test('uncertain batch submission is terminal and never automatically charged again', async () => {
  batchSubmissionFails = true
  const body = input()
  const response = await request('/critiques', 'POST', body, alice, batchEnv())
  expect(await response.json()).toMatchObject({ status: 'failed', error: expect.stringContaining('not been automatically retried') })
  await request('/critiques', 'POST', body, alice, batchEnv())
  expect(batchSubmissions).toBe(1)
})

test('collection persistence failure is recoverable without generating another sample', async () => {
  const body = input()
  await request('/critiques', 'POST', body, alice, batchEnv())
  batchDone = true; failCompletion = true
  await processCritiqueBatches({ ...env, ...batchEnv() }, fetcher)
  expect((await exported())[0].status).toBe('pending')
  await db.exec("update songcraft.critique_batches set next_poll_at = now() - interval '1 minute'")
  failCompletion = false
  await processCritiqueBatches({ ...env, ...batchEnv() }, fetcher)
  expect((await exported())[0].status).toBe('completed')
  expect(batchSubmissions).toBe(1)
})

test('queue leases throttle reads, owner filters isolate collection and distinct samples can queue', async () => {
  const body = input()
  await request('/critiques', 'POST', body, alice, batchEnv())
  await request('/critiques', 'POST', { ...body, request_id: crypto.randomUUID(), parent_id: body.request_id }, alice, batchEnv())
  expect(batchSubmissions).toBe(2)
  const claim = (data: object) => sql('service_role', '', "select public.songcraft_critique_batch('claim',$1) as result", [data])
  expect(await claim({ owner_id: bob })).toEqual([])
  expect(await claim({ owner_id: alice, id: body.request_id })).toMatchObject([{ id: body.request_id }])
  expect(await claim({ owner_id: alice, id: body.request_id })).toEqual([])
})

test('selection, prompt, routing and raw response round-trip; metadata stays out of UI', async () => {
  const body = input()
  const result = await ok<Critique>('/critiques', 'POST', body)
  expect(result.input.text).toBe(body.text)
  expect(result.status).toBe('completed')
  expect(result.consent).toBe(false)
  expect(JSON.stringify(result)).not.toMatch(/actual-model|model-a|provider_id|raw_response/)
  const records = await exported()
  expect(records).toHaveLength(1)
  expect(records[0].input).toEqual(body)
  expect(records[0].audit.selection_probability).toBe(1)
  expect(records[0].audit.messages).toEqual(messagesFor(body.text, 'meaning', body.question))
  expect(records[0].result?.model_returned).toBe('actual-model')
  expect(JSON.parse(records[0].result?.raw_response as string).usage.completion_tokens).toBe(10)
  expect(JSON.stringify(records)).not.toContain('test-provider-secret')
  expect((await ok<Critique[]>(`/critiques?draft_id=${draftId}`))[0].id).toBe(result.id)
})

test('duplicate requests do not invoke the model; changed input conflicts; repeats are linked', async () => {
  const body = input()
  const first = await ok<Critique>('/critiques', 'POST', body)
  const duplicate = await request('/critiques', 'POST', body, alice, { CRITIQUE_PROVIDERS: '[]' })
  expect(duplicate.status).toBe(200)
  expect(generated).toHaveLength(1)
  expect((await request('/critiques', 'POST', { ...body, text: 'different' })).status).toBe(409)
  const repeat = await ok<Critique>('/critiques', 'POST', { ...body, request_id: crypto.randomUUID(), parent_id: first.id })
  expect(repeat.input.parent_id).toBe(first.id)
  expect(generated).toHaveLength(2)
})

test('medium reasoning is sent to OpenAI without sampling parameters', async () => {
  const response = await request('/critiques', 'POST', input(), alice, {
    CRITIQUE_PROVIDERS: JSON.stringify([{ ...provider, parameters: { reasoning_effort: 'medium', max_completion_tokens: 4000 } }]),
  })
  expect(response.status).toBe(201)
  expect(generated[0]).toMatchObject({ reasoning_effort: 'medium', max_completion_tokens: 4000 })
  expect(generated[0]).not.toHaveProperty('temperature')
  expect((await exported())[0].audit.request).toMatchObject({ reasoning_effort: 'medium' })
})

test('native Anthropic sends medium effort and keeps thinking blocks out of displayed text', async () => {
  providerResult = async () => Response.json({ type: 'message', model: 'claude-haiku-5-5',
    content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'Keep this image.' }],
    stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 100 } })
  const response = await request('/critiques', 'POST', input(), alice, {
    CRITIQUE_PROVIDERS: JSON.stringify([{ ...provider, api: 'anthropic', parameters: {
      max_tokens: 4000, output_config: { effort: 'medium' }, thinking: { type: 'adaptive' },
    } }]),
  })
  expect(response.status).toBe(201)
  expect(await response.json()).toMatchObject({ status: 'completed', response: 'Keep this image.' })
  expect(generated[0]).toMatchObject({ output_config: { effort: 'medium' }, thinking: { type: 'adaptive' }, system: expect.any(String) })
  expect(generated[0]).not.toHaveProperty('n')
  expect((generated[0] as { messages: { role: string }[] }).messages.map(m => m.role)).toEqual(['user'])
  const record = (await exported())[0]
  expect(record.result?.finish_reason).toBe('end_turn')
  expect(record.result?.raw_response).toContain('private reasoning')
})

test.each(['max_tokens', 'refusal', 'tool_use'])('native Anthropic handles %s stop reason explicitly', async reason => {
  providerResult = async () => Response.json({ type: 'message', content: [{ type: 'text', text: 'Partial result' }], stop_reason: reason })
  const response = await request('/critiques', 'POST', input(), alice, {
    CRITIQUE_PROVIDERS: JSON.stringify([{ ...provider, api: 'anthropic', parameters: { max_tokens: 4000 } }]),
  })
  expect((await response.json()).status).toBe(reason === 'max_tokens' ? 'truncated' : 'failed')
})

test('Anthropic effort on compatibility API is rejected instead of silently ignored', async () => {
  const response = await request('/critiques', 'POST', input(), alice, {
    CRITIQUE_PROVIDERS: JSON.stringify([{ ...provider, parameters: { output_config: { effort: 'medium' } } }]),
  })
  expect(response.status).toBe(503)
  expect(generated).toHaveLength(0)
})

test('ownership, unconfirmed users, strict inputs and export administration are enforced', async () => {
  const result = await ok<Critique>('/critiques', 'POST', input())
  expect((await request('/critiques', 'POST', input(), bob)).status).toBe(404)
  expect((await request('/critiques/' + result.id, 'GET', undefined, bob)).status).toBe(404)
  expect((await request('/critiques/' + result.id + '/feedback', 'POST', feedback(), bob)).status).toBe(404)
  expect((await request('/critiques/config', 'GET', undefined, unconfirmed)).status).toBe(403)
  expect((await request('/critiques/export?scope=training', 'GET', undefined, bob)).status).toBe(404)
  expect((await request('/critiques/export?scope=personal')).status).toBe(404)
  expect((await request('/critiques', 'POST', { ...input(), model: 'evil' })).status).toBe(422)
  expect((await request('/critiques', 'POST', { ...input(), text: ' ' })).status).toBe(422)
  expect(await exported('personal', bob)).toEqual([])
  await expect(sql('authenticated', alice, 'select public.songcraft_critique($1,$2,$3)', ['complete', alice, { id: result.id, status: 'completed', result: { response: 'forged' } }])).rejects.toMatchObject({ code: '42501' })
  for (const table of ['critiques', 'critique_feedback', 'critique_consent']) await expect(sql('authenticated', alice, `select * from songcraft.${table}`)).rejects.toMatchObject({ code: '42501' })
})

test('dislikes require category and explanation; feedback is append-only and retry-safe', async () => {
  const result = await ok<Critique>('/critiques', 'POST', input())
  const endpoint = `/critiques/${result.id}/feedback`
  const first = feedback()
  expect((await request(endpoint, 'POST', { ...first, explanation: ' ' })).status).toBe(422)
  expect((await request(endpoint, 'POST', { ...first, category: null })).status).toBe(422)
  await ok(endpoint, 'POST', first); await ok(endpoint, 'POST', first)
  expect((await request(endpoint, 'POST', { ...first, explanation: 'Changed' })).status).toBe(409)
  const latest = await ok<Critique>(endpoint, 'POST', { event_id: crypto.randomUUID(), rating: 'like' })
  expect(latest.feedback?.rating).toBe('like')
  const records = await exported()
  expect(records[0].feedback_history).toHaveLength(2)
  expect(records[0].feedback_history[0].correction).toBe(first.correction)
})

test('training export requires submission consent and current consent epoch, with filters', async () => {
  const privateRecord = await ok<Critique>('/critiques', 'POST', input())
  await ok(`/critiques/${privateRecord.id}/feedback`, 'POST', feedback())
  await ok('/critiques/consent', 'PUT', { enabled: true })
  const shared = await ok<Critique>('/critiques', 'POST', input())
  expect(shared.consent).toBe(true)
  expect(await exported('training')).toEqual([])
  await ok(`/critiques/${shared.id}/feedback`, 'POST', feedback())
  expect((await exported('training')).map(r => r.id)).toEqual([shared.id])
  expect(await exported('training', alice, '&rating=like')).toEqual([])
  expect(await exported('training', alice, '&focus=imagery')).toEqual([])
  expect(await exported('training', alice, '&to=2000-01-01T00:00:00Z')).toEqual([])
  await ok('/critiques/consent', 'PUT', { enabled: false })
  expect(await exported('training')).toEqual([])
  await ok('/critiques/consent', 'PUT', { enabled: true })
  expect(await exported('training')).toEqual([])
  expect(await exported()).toHaveLength(2)
})

test.each([
  ['truncated', () => Response.json({ choices: [{ message: { content: 'Incomplete' }, finish_reason: 'length' }] })],
  ['empty', () => Response.json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })],
  ['failed', () => Response.json({ error: 'test-provider-secret' }, { status: 429 })],
  ['failed', () => new Response('not JSON')],
  ['failed', () => Response.json({ unexpected: true })],
] as const)('records %s without rerouting or default training inclusion', async (status, response) => {
  await ok('/critiques/consent', 'PUT', { enabled: true })
  providerResult = async () => response()
  const record = await ok<Critique>('/critiques', 'POST', input())
  expect(record.status).toBe(status)
  expect(generated).toHaveLength(1)
  expect(await exported('training')).toEqual([])
  expect(JSON.stringify(await exported())).not.toContain('test-provider-secret')
})

test('timeouts and failed persistence stay observable; repeats never regenerate', async () => {
  providerResult = async () => { throw new DOMException('too slow', 'TimeoutError') }
  const timed = await ok<Critique>('/critiques', 'POST', input())
  expect(timed.error).toMatch(/timed out/)
  failCompletion = true
  const body = input()
  expect((await request('/critiques', 'POST', body)).status).toBe(503)
  expect(generated).toHaveLength(2)
  const pending = await ok<Critique>('/critiques', 'POST', body)
  expect(pending.status).toBe('pending')
  expect(generated).toHaveLength(2)
  await db.query("update songcraft.critiques set deadline = now() - interval '1 second' where id = $1", [body.request_id])
  expect((await ok<Critique>('/critiques/' + body.request_id)).status).toBe('interrupted')
})

test('deployment provider configuration enables immediate critiques with configured keys', async () => {
  const { vars } = JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))
  const providers = JSON.parse(vars.CRITIQUE_PROVIDERS) as { secret_ref?: string }[]
  const keys = Object.fromEntries(providers.filter(p => p.secret_ref).map(p => [p.secret_ref, 'test-provider-secret']))
  const response = await request('/critiques/config', 'GET', undefined, alice, {
    ...vars, CRITIQUE_KEYS: JSON.stringify(keys), SUPABASE_URL: env.SUPABASE_URL,
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ available: true, message: null, batch_enabled: false })
  expect(generated).toHaveLength(0)
})

test('missing, disabled, invalid and uncredentialed providers disable generation', async () => {
  for (const providers of ['[]', JSON.stringify([{ ...provider, enabled: false }]), JSON.stringify([{ ...provider, secret_ref: 'missing' }])]) {
    const response = await request('/critiques/config', 'GET', undefined, alice, { CRITIQUE_PROVIDERS: providers })
    expect((await response.json()).available).toBe(false)
    expect((await request('/critiques', 'POST', input(), alice, { CRITIQUE_PROVIDERS: providers })).status).toBe(503)
  }
  expect((await request('/critiques', 'POST', input(), alice, { CRITIQUE_PROVIDERS: JSON.stringify([{ ...provider, base_url: 'https://key@model.test' }]) })).status).toBe(503)
  expect(generated).toHaveLength(0)
})

test('uniform selection handles boundary values without modulo bias', () => {
  const rng = vi.fn().mockReturnValueOnce(0xffffffff).mockReturnValueOnce(2)
  expect(selectProvider(['a', 'b', 'c'], rng)).toBe('c')
  expect(rng).toHaveBeenCalledTimes(2)
  for (const n of [0, 1, 2, 3, 4, 5]) expect(selectProvider(['a', 'b', 'c'], () => n)).toBe(['a', 'b', 'c'][n % 3])
})

test('prompt carries scansion of the exact selection', () => {
  const text = '[Verse]\nTook a deep breath in the mirror\nHe didn\'t like it when I wore high heels\nBut I do\n\n[Chorus]\nTurn the lock and put my headphones on\nHe always said he didn\'t get this song'
  const lines = scansionFor(text)
  expect(lines.map(l => l.section)).toEqual(['Verse', 'Verse', 'Verse', 'Chorus', 'Chorus'])
  expect(lines[0]).toMatchObject({ text: 'Took a deep breath in the mirror', stress: 'TOOK a DEEP BREATH in the MIR-ror', pattern: '/ x / / x x / x', syllables: 8 })
  expect(lines[2].meter).toMatch(/1 foot/)
  expect(lines[4].rhyme).toBe('A (slant)')
  const [, user] = messagesFor(text, 'rhythm', '')
  expect(JSON.parse(user.content).scansion).toEqual(lines)
})

test('JSONL is automatically stored privately for requests, results, feedback and consent', async () => {
  await ok('/critiques/consent', 'PUT', { enabled: true })
  const sample = await ok<Critique>('/critiques', 'POST', input())
  await ok(`/critiques/${sample.id}/feedback`, 'POST', feedback())
  const events = [...files.values()].map(line => {
    expect(line.endsWith('\n')).toBe(true)
    expect(line.trim().split('\n')).toHaveLength(1)
    return JSON.parse(line)
  })
  expect(events.map(e => e.event_type)).toEqual(expect.arrayContaining(['request', 'result', 'feedback', 'consent']))
  const latest = events.find(e => e.event_type === 'feedback')
  expect(latest.interaction.input.text).toBe(sample.input.text)
  expect(latest.interaction.result.response).toBe(sample.response)
  expect(latest.interaction.feedback_history[0].rating).toBe('dislike')
  expect([...files.keys()].every(path => path.endsWith('.jsonl'))).toBe(true)
  expect((await db.query('select id from songcraft.critique_log where archived_at is null')).rows).toHaveLength(0)
  await expect(sql('authenticated', alice, 'select public.songcraft_critique_archive($1)', ['pending'])).rejects.toMatchObject({ code: '42501' })
})

test('archive failures preserve durable JSONL and retry without repeating inference', async () => {
  failArchive = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await ok<Critique>('/critiques', 'POST', input())
  expect(files.size).toBe(0)
  expect((await db.query('select jsonl from songcraft.critique_log where archived_at is null')).rows.length).toBeGreaterThan(0)
  failArchive = false; publicBucket = true
  await archiveCritiqueLogs(env, fetcher)
  expect(files.size).toBe(0)
  publicBucket = false
  await archiveCritiqueLogs(env, fetcher)
  expect(files.size).toBeGreaterThan(0)
  const count = files.size
  await archiveCritiqueLogs(env, fetcher)
  expect(files.size).toBe(count)
  expect(generated).toHaveLength(1)
  warn.mockRestore()
})

test('incremental Critique migration can be reapplied without changing saved interactions', async () => {
  const sample = await ok<Critique>('/critiques', 'POST', input())
  const migration = readFileSync(new URL('../../supabase/migrations/20261022215427_critique_interactions.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  await db.exec(migration)
  const batchMigration = readFileSync(new URL('../../supabase/migrations/20261023050811_critique_batch_generation.sql', import.meta.url), 'utf8')
  await db.exec(batchMigration)
  await db.exec(batchMigration)
  expect((await ok<Critique>(`/critiques/${sample.id}`)).response).toBe(sample.response)
  expect((await db.query('select id from songcraft.critique_log')).rows.length).toBeGreaterThan(0)
})
