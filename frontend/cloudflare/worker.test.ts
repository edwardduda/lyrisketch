import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { handleApi, rpc } from './worker'
import { buildAnalysis, ANALYZER_VERSION } from './analysis'
import type { WorkerEnv } from './worker'

const database = new PGlite()
const alice = '11111111-1111-4111-8111-111111111111'
const bob = '22222222-2222-4222-8222-222222222222'
const unconfirmed = '33333333-3333-4333-8333-333333333333'
const env: WorkerEnv = { SUPABASE_URL: 'https://gsqecjjzjmsqnjbhfgzw.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test_only', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only' }
const calls: { action: string; data: Record<string, unknown> }[] = []
const bootstrap = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema storage;
  create table storage.objects(bucket_id text, name text);
  create schema auth;
  create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean default false, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, service_role;
`
async function asRole<T>(role: string, userId: string, query: () => Promise<T>): Promise<T> {
  await database.exec('BEGIN')
  try {
    await database.exec(`set local role ${role}`)
    await database.query("select set_config('request.jwt.claim.sub', $1, true)", [userId])
    const result = await query()
    await database.exec('COMMIT')
    return result
  } catch (error) { await database.exec('ROLLBACK'); throw error }
}
const commit = (data: unknown, userId = alice) => asRole('service_role', '', () => database.query('select public.songcraft_commit_analysis($1, $2::jsonb)', [userId, JSON.stringify(data)]))
const fetcher: typeof fetch = async (input, init) => {
  const url = String(input)
  const headers = init?.headers as Record<string, string>
  const token = headers.Authorization?.slice('Bearer '.length)
  const userId = token === 'token-b' ? bob : token === 'token-unconfirmed' ? unconfirmed : alice
  if (url.endsWith('/auth/v1/user')) {
    expect(headers.apikey).toBe(env.SUPABASE_PUBLISHABLE_KEY)
    if (!['token-a', 'token-b', 'token-unconfirmed'].includes(token)) return Response.json({}, { status: 401 })
    return Response.json({ id: userId, email: userId + '@example.test', email_confirmed_at: userId === unconfirmed ? null : '2026-10-21T00:00:00Z' })
  }
  const endpoint = url.split('/').at(-1)
  const mobile = endpoint?.startsWith('songcraft_mobile_')
  const server = url.endsWith('/songcraft_commit_analysis')
  expect(url).toBe(env.SUPABASE_URL + '/rest/v1/rpc/' + (mobile ? endpoint : server ? 'songcraft_commit_analysis' : 'songcraft_api'))
  expect(headers.apikey).toBe(server ? env.SUPABASE_SECRET_KEY : env.SUPABASE_PUBLISHABLE_KEY)
  expect(headers.Authorization).toBe(server ? undefined : `Bearer ${token}`)
  expect(init?.redirect).toBe('manual')
  const payload = JSON.parse(String(init?.body))
  calls.push({ action: server ? 'analysis.commit' : payload.action, data: payload.data })
  try {
    const result = await asRole(server ? 'service_role' : 'authenticated', server ? '' : userId, () => database.query<{ result: unknown }>(
      endpoint === 'songcraft_mobile_manifest' ? 'select public.songcraft_mobile_manifest($1) as result'
        : endpoint === 'songcraft_mobile_page' ? 'select public.songcraft_mobile_page($1::jsonb) as result'
        : endpoint === 'songcraft_mobile_library' ? 'select public.songcraft_mobile_library($1, $2) as result'
        : endpoint === 'songcraft_mobile_mutate' ? 'select public.songcraft_mobile_mutate($1, $2, $3::jsonb, $4::jsonb) as result'
        : server ? 'select public.songcraft_commit_analysis($1, $2::jsonb) as result' : 'select public.songcraft_api($1, $2::jsonb) as result',
      endpoint === 'songcraft_mobile_manifest' ? [payload.known]
        : endpoint === 'songcraft_mobile_page' ? [JSON.stringify(payload.wanted)]
        : endpoint === 'songcraft_mobile_library' ? [payload.kind, payload.after_id]
        : endpoint === 'songcraft_mobile_mutate' ? [payload.operation_id, payload.action, JSON.stringify(payload.data), payload.expected == null ? null : JSON.stringify(payload.expected)]
        : [server ? payload.actor_user_id : payload.action, JSON.stringify(payload.data)]))
    return Response.json(result.rows[0].result)
  } catch (error) {
    const e = error as { code: string; message: string }
    return Response.json({ code: e.code, message: e.message }, { status: e.code === '42501' ? 403 : 400 })
  }
}
const requestAs = (token: string | null, path: string, method = 'GET', data?: unknown) => handleApi(new Request('https://example.test/api' + path, {
  method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(data === undefined ? {} : { body: JSON.stringify(data) }),
}), env, fetcher)
const request = (path: string, method = 'GET', data?: unknown) => requestAs('token-a', path, method, data)
const send = async (path: string, method = 'GET', data?: unknown) => {
  const response = await request(path, method, data)
  const result = await response.json() as Record<string, any>
  expect(response.status, JSON.stringify(result)).toBeLessThan(400)
  return result
}
const newSong = async () => {
  const project = await send('/projects', 'POST', { name: 'Test project' })
  return await send('/songs', 'POST', { project_id: project.id })
}

beforeAll(async () => {
  await database.exec(bootstrap)
  await database.exec(readFileSync(new URL('../../docs/supabase-schema.sql', import.meta.url), 'utf8'))
  const migrations = new URL('../../supabase/migrations/', import.meta.url)
  const ios = readdirSync(migrations).find(name => name.endsWith('_ios_workspace_sync.sql'))!
  await database.exec(readFileSync(new URL(ios, migrations), 'utf8'))
  await database.exec(readFileSync(new URL('20261221194500_ios_incremental_sync.sql', migrations), 'utf8'))
  for (const id of [alice, bob, unconfirmed]) await database.query(`insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,$3,'{"first_name":"Test","last_name":"Writer"}')`, [id, id + '@example.test', id === unconfirmed ? null : '2026-10-21T00:00:00Z'])
}, 30_000)
afterAll(async () => { await database.close() })

describe('Cloudflare API backed by real PostgreSQL functions', () => {
  test('ready checks the API, and dates are returned as UTC', async () => {
    expect(await send('/ready')).toEqual({ ok: true })
    const song = await newSong()
    expect(song.updated_at).toMatch(/Z$/)
    expect(song.drafts[0].is_scaffold).toBe(true)
  })

  test('autosave coalesces revisions, restores them, and searches lyrics', async () => {
    const song = await newSong()
    const draft = song.drafts[0].id
    await send(`/drafts/${draft}`, 'PUT', { content: '[Verse 1]\nOne' })
    await send(`/drafts/${draft}`, 'PUT', { content: '[Verse 1]\nOne two' })
    const revisions = await send(`/drafts/${draft}/revisions`) as any
    expect(revisions.map((r: any) => r.content)).toEqual(['[Verse 1]\n', '[Verse 1]\nOne two'])
    expect((await send('/songs?q=One%20two') as any).some((s: any) => s.id === song.id)).toBe(true)
    await send(`/drafts/${draft}/revisions/${revisions[0].id}/restore`, 'POST')
    expect((await send(`/drafts/${draft}`)).content).toBe('[Verse 1]\n')
  })

  test('creating and switching scaffolds protects the active scaffold', async () => {
    const song = await newSong()
    const first = song.drafts[0].id
    const second = await send(`/songs/${song.id}/drafts`, 'POST', { copy_from: first })
    expect(second.content).toBe('[Verse 1]\n')
    expect((await request(`/drafts/${first}`, 'DELETE')).status).toBe(409)
    await send(`/drafts/${second.id}/scaffold`, 'POST')
    const detail = await send(`/songs/${song.id}`)
    expect(detail.drafts.filter((d: any) => d.is_scaffold).map((d: any) => d.id)).toEqual([second.id])
    expect((await request(`/drafts/${first}`, 'DELETE')).status).toBe(204)
  })

  test('failed writes roll back and do not create partial songs', async () => {
    const project = await send('/projects', 'POST', { name: 'Rollback' })
    await expect(asRole('authenticated', alice, () => database.query('select public.songcraft_api($1, $2::jsonb)', ['songs.create', JSON.stringify({ project_id: project.id, title: 'x'.repeat(201), content: '' })]))).rejects.toThrow()
    expect(await send(`/songs?project_id=${project.id}`)).toEqual([])
    const song = await send('/songs', 'POST', { project_id: project.id })
    const bad = await request(`/songs/${song.id}`, 'PATCH', { project_id: 2147483647, title: 'Should not save' })
    expect(bad.status).toBe(404)
    expect((await send(`/songs/${song.id}`)).title).toBe('Untitled')
  })

  test('partial updates preserve omitted fields', async () => {
    const first = await send('/projects', 'POST', { name: 'Original', color: '#123456' })
    const second = await send('/projects', 'POST', { name: 'Destination' })
    expect((await send(`/projects/${first.id}`, 'PATCH', { name: 'Renamed' })).color).toBe('#123456')
    const song = await send('/songs', 'POST', { project_id: first.id, title: 'Keep this title' })
    const moved = await send(`/songs/${song.id}`, 'PATCH', { project_id: second.id })
    expect(moved.title).toBe('Keep this title')
    expect(moved.project_id).toBe(second.id)
  })

  test('cross-draft revision restore is rejected and project deletion cascades', async () => {
    const song = await newSong()
    const first = song.drafts[0].id
    const second = await send(`/songs/${song.id}/drafts`, 'POST', {})
    const revisions = await send(`/drafts/${first}/revisions`)
    expect((await request(`/drafts/${second.id}/revisions/${revisions[0].id}/restore`, 'POST')).status).toBe(404)
    expect((await request(`/projects/${song.project_id}`, 'DELETE')).status).toBe(204)
    expect((await request(`/drafts/${first}`)).status).toBe(404)
  })

  test('manual rhyme overrides round-trip before analysis', async () => {
    const song = await newSong()
    const draft = song.drafts[0].id
    await send(`/drafts/${draft}`, 'PUT', { content: '[Verse 1]\nClouds above\n\n[Verse 1]\nCity below' })
    const result = await send(`/drafts/${draft}/rhymes`, 'PUT', { align_key: 'verse 1#1/0', group: 'A', type: 'perfect' })
    expect(result.lines[0].rhyme.group).toBe('A')
    expect(result.lines[1].position.align_key).toBe('verse 1#2/0')
    expect(result.lines.every((l: any) => l.profile === null && l.comparison === null)).toBe(true)

  })

  test('analyze selections, persist results, invalidate edits, and look up words', async () => {
    const song = await newSong(), draft = song.drafts[0].id
    const content = '[Verse]\nHello sky\nSay goodbye\n[Chorus]\nKeep the light'
    let result = await send('/analysis/analyze', 'POST', { draft_id: draft, content, line_numbers: [1] })
    expect(result.lines.map((l: any) => !!l.profile)).toEqual([true, false, false])
    expect(result.lines[0].profile.words[0].source).toBe('cmudict')
    expect((await send(`/drafts/${draft}`)).content).toBe(content)
    expect((await send(`/drafts/${draft}/analysis`)).lines[0].profile).toEqual(result.lines[0].profile)
    const before = await database.query('select * from songcraft.line_analyses where draft_id = $1', [draft])
    await send('/analysis/analyze', 'POST', { draft_id: draft, line_numbers: [1] })
    expect((await database.query('select * from songcraft.line_analyses where draft_id = $1', [draft])).rows).toEqual(before.rows)
    await send(`/drafts/${draft}`, 'PUT', { content: content.replace('Hello sky', 'Changed words') })
    result = await send(`/drafts/${draft}/analysis`)
    expect(result.lines[0].profile).toBeNull()
    const word = await send('/analysis/word/fire')
    expect(word.syllable_counts).toEqual([1, 2])
    expect((await request('/analysis/word/two%20words')).status).toBe(422)
    expect((await request('/analysis/analyze', 'POST', { draft_id: draft, line_numbers: [-1] })).status).toBe(422)
  })

  test('compare widens to sections, analyzes the scaffold and retains unmatched lines', async () => {
    const song = await newSong(), scaffold = song.drafts[0].id
    const text = '[Verse]\nFootsteps echo down the street\nChasing something incomplete\n[Chorus]\nHello sky'
    await send(`/drafts/${scaffold}`, 'PUT', { content: text })
    const draft = await send(`/songs/${song.id}/drafts`, 'POST', { copy_from: scaffold })
    const result = await send('/analysis/compare', 'POST', { draft_id: draft.id, content: text.replace('Chasing something incomplete', 'Chasing something far away'), line_numbers: [1] })
    expect(result.lines.map((l: any) => !!l.profile)).toEqual([true, true, false])
    expect(result.lines[0].comparison.components.rhyme).toBe(0)
    expect(result.lines[1].comparison.explanations.some((e: any) => e.kind === 'rhyme' && e.severity === 'bad')).toBe(true)
    expect((await send(`/drafts/${scaffold}/analysis`)).lines.map((l: any) => !!l.profile)).toEqual([true, true, false])
    const forced = await send(`/drafts/${draft.id}/rhymes`, 'PUT', { align_key: 'verse#1/1', group: 'C', type: 'slant' })
    expect(forced.lines[1].rhyme).toMatchObject({ group: 'C', type: 'slant', overridden: true })
    expect(forced.lines[0].profile).not.toBeNull()
    expect(await send(`/drafts/${draft.id}/rhymes`)).toMatchObject([{ align_key: 'verse#1/1', group_label: 'C', rhyme_type: 'slant' }])
    expect((await request('/analysis/compare', 'POST', { draft_id: scaffold, content: 'Must not save' })).status).toBe(409)
    expect((await send(`/drafts/${scaffold}`)).content).toBe(text)
  })

  test('concurrent edits and scaffold switches reject analysis commits atomically', async () => {
    const song = await newSong(), first = song.drafts[0].id
    const draft = await send(`/songs/${song.id}/drafts`, 'POST', { copy_from: first })
    const stale = { draft_id: draft.id, expected_content: draft.content, content: 'Must not save', analyzer_version: ANALYZER_VERSION, profiles: [], live_hashes: [], scaffold_id: first, scaffold_content: '[Verse 1]\n', scaffold_profiles: [], scaffold_live_hashes: [] }
    await send(`/drafts/${draft.id}`, 'PUT', { content: 'An edit during analysis' })
    await expect(commit(stale)).rejects.toThrow(/draft changed/)
    expect((await send(`/drafts/${draft.id}`)).content).toBe('An edit during analysis')
    stale.expected_content = 'An edit during analysis'
    await send(`/drafts/${first}`, 'PUT', { content: 'A scaffold edit' })
    await expect(commit(stale)).rejects.toThrow(/scaffold changed/)
    const third = await send(`/songs/${song.id}/drafts`, 'POST', {})
    await send(`/drafts/${third.id}/scaffold`, 'POST')
    await expect(commit(stale)).rejects.toThrow(/scaffold changed/)
    expect((await database.query('select * from songcraft.line_analyses where draft_id = $1', [draft.id])).rows).toEqual([])
  })

  test('empty selections and limits never fabricate analysis or save rejected content', async () => {
    const song = await newSong(), draft = song.drafts[0].id
    const result = await send('/analysis/analyze', 'POST', { draft_id: draft, content: '[Verse]\nHello sky', line_numbers: [] })
    expect(result.lines[0].profile).toBeNull()
    const tooLong = await request('/analysis/analyze', 'POST', { draft_id: draft, content: 'word '.repeat(151) })
    expect(tooLong.status).toBe(422)
    expect((await send(`/drafts/${draft}`)).content).toBe('[Verse]\nHello sky')
  })

  test('database permissions reject anonymous, unconfirmed, and obsolete service RPC access', async () => {
    await expect(asRole('anon', '', () => database.query("select public.songcraft_api('ready')"))).rejects.toThrow(/permission denied/)
    await expect(asRole('service_role', '', () => database.query("select public.songcraft_api('ready')"))).rejects.toThrow(/permission denied/)
    await expect(asRole('authenticated', unconfirmed, () => database.query("select public.songcraft_api('ready')"))).rejects.toThrow(/confirmed account/)
    await expect(asRole('authenticated', alice, () => database.query('select public.songcraft_commit_analysis($1,$2)', [alice, '{}']))).rejects.toThrow(/permission denied/)
    await expect(asRole('authenticated', alice, () => database.query("select songcraft.store_profiles(1,'x','[]','[]')"))).rejects.toThrow(/permission denied/)
    await expect(asRole('authenticated', alice, () => database.query("delete from songcraft.line_analyses"))).rejects.toThrow(/permission denied/)
    await expect(asRole('authenticated', alice, () => database.query("update songcraft.profiles set first_name='Spoofed'"))).rejects.toThrow(/permission denied/)
  })

  test('accounts cannot list, read, copy, move, restore, analyze or change another account’s records', async () => {
    const song = await newSong(), draft = song.drafts[0].id
    const second = await send(`/songs/${song.id}/drafts`, 'POST', {})
    const revisions = await send(`/drafts/${draft}/revisions`)
    const projectB = await (await requestAs('token-b', '/projects', 'POST', { name: 'Bob only' })).json() as any
    const songB = await (await requestAs('token-b', '/songs', 'POST', { project_id: projectB.id })).json() as any
    for (const [path, method, data] of [
      [`/projects/${song.project_id}`, 'PATCH', { name: 'Stolen' }],
      [`/projects/${song.project_id}`, 'DELETE', undefined],
      [`/songs/${song.id}`, 'GET', undefined],
      [`/songs/${song.id}`, 'DELETE', undefined],
      [`/songs/${songB.id}`, 'PATCH', { project_id: song.project_id }],
      [`/songs/${songB.id}/drafts`, 'POST', { copy_from: draft }],
      [`/drafts/${draft}`, 'GET', undefined],
      [`/drafts/${draft}`, 'PUT', { content: 'Stolen' }],
      [`/drafts/${second.id}`, 'DELETE', undefined],
      [`/drafts/${draft}/revisions`, 'GET', undefined],
      [`/drafts/${songB.drafts[0].id}/revisions/${revisions[0].id}/restore`, 'POST', undefined],
      [`/drafts/${draft}/scaffold`, 'POST', undefined],
      [`/drafts/${draft}/rhymes`, 'PUT', { align_key: 'verse#1/0', group: 'X', type: 'slant' }],
      [`/drafts/${draft}/analysis`, 'GET', undefined],
      [`/drafts/${draft}/rhymes`, 'GET', undefined],
      ['/analysis/analyze', 'POST', { draft_id: draft, content: 'Stolen' }],
      ['/analysis/compare', 'POST', { draft_id: second.id }],
    ] as const) expect((await requestAs('token-b', path, method, data)).status, path).toBe(404)
    const projectsB = await (await requestAs('token-b', '/projects')).json() as any[]
    expect(projectsB.map(p => p.id)).toEqual([projectB.id])
    expect(await (await requestAs('token-b', '/songs?q=Test')).json()).toEqual([])
    await expect(commit({ draft_id: draft }, bob)).rejects.toThrow(/Draft not found/)
    await expect(commit({ draft_id: draft }, unconfirmed)).rejects.toThrow(/confirmed account/)
    await expect(commit({ draft_id: second.id, expected_content: second.content, scaffold_id: songB.drafts[0].id, scaffold_content: songB.drafts[0].content }, alice)).rejects.toThrow(/scaffold changed/)
    await expect(asRole('authenticated', alice, () => database.query('update songcraft.projects set owner_id=$1 where id=$2', [bob, song.project_id]))).rejects.toThrow(/permission denied/)
    await expect(asRole('authenticated', bob, () => database.query("insert into songcraft.songs(project_id,title,created_at,updated_at) values($1,'Stolen',now(),now())", [song.project_id]))).rejects.toThrow(/row-level security/)
    expect((await send(`/drafts/${draft}`)).content).toBe('[Verse 1]\n')
  })

  test('unowned shared content stays private and signup creates trimmed profiles', async () => {
    const result = await database.query<{ id: number }>("insert into songcraft.projects(name,color,sort,created_at) values('Legacy','#ffffff',0,now()) returning id")
    const legacy = result.rows[0].id
    expect((await request(`/projects/${legacy}`, 'PATCH', { name: 'Take ownership' })).status).toBe(404)
    expect((await database.query<{ owner_id: string | null }>('select owner_id from songcraft.projects where id=$1', [legacy])).rows[0].owner_id).toBeNull()
    const me = await send('/me')
    expect(me.profile).toMatchObject({ first_name: 'Test', last_name: 'Writer' })
    await expect(database.query('insert into auth.users(id,raw_user_meta_data) values($1,$2)', ['44444444-4444-4444-8444-444444444444', JSON.stringify({ first_name: '  ' })])).rejects.toThrow(/First and last name/)
  })
})

test('anonymous, invalid and unconfirmed sessions fail before database access', async () => {
  for (const [token, status] of [[null, 401], ['invalid-token', 401], ['token-unconfirmed', 403]] as const) {
    const before = calls.length
    expect((await requestAs(token, '/projects')).status).toBe(status)
    expect(calls).toHaveLength(before)
  }
  expect((await request('/songs', 'POST', { project_id: 'not an id' })).status).toBe(422)
})

test('public configuration never exposes a secret and missing configuration fails closed', async () => {
  const result = await requestAs(null, '/auth/config')
  expect(await result.json()).toEqual({ url: env.SUPABASE_URL, publishableKey: env.SUPABASE_PUBLISHABLE_KEY })
  for (const key of [undefined, env.SUPABASE_SECRET_KEY, 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.test']) {
    const response = await handleApi(new Request('https://example.test/api/auth/config'), { ...env, SUPABASE_PUBLISHABLE_KEY: key }, fetcher)
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain(env.SUPABASE_SECRET_KEY!)
  }
})

test('default outgoing fetch preserves the Workers global receiver', async () => {
  vi.stubGlobal('fetch', function (this: unknown, input: RequestInfo | URL) {
    expect(this).toBe(globalThis)
    return Promise.resolve(Response.json(String(input).endsWith('/auth/v1/user') ? { id: alice, email: 'alice@example.test', email_confirmed_at: '2026-10-21' } : { ok: true }))
  })
  try {
    const result = await handleApi(new Request('https://example.test/api/ready', { headers: { Authorization: 'Bearer token-a' } }), env)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ ok: true })
  } finally { vi.unstubAllGlobals() }
})

test('legacy service_role keys authenticate analysis writes with a bearer token', async () => {
  const legacyKey = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.test-signature'
  const result = await rpc({ ...env, SUPABASE_SECRET_KEY: legacyKey }, 'analysis.commit', {}, 'token-a', async (_input, init) => {
    const headers = init?.headers as Record<string, string>
    expect(headers.apikey).toBe(legacyKey)
    expect(headers.Authorization).toBe(`Bearer ${legacyKey}`)
    expect(JSON.parse(String(init?.body)).actor_user_id).toBe(alice)
    return Response.json({ ok: true })
  }, alice)
  expect(result).toEqual({ ok: true })
})

test('permission errors explain the required key without disclosing it', async () => {
  await expect(rpc(env, 'analysis.commit', {}, 'token-a', async () => Response.json({ code: '42501' }, { status: 401 }), alice)).rejects.toThrow(/Supabase denied server access/)
})

test('incremental migration preserves existing lyrics and matches fresh-install permissions', async () => {
  const migrated = new PGlite()
  try {
    await migrated.exec(bootstrap)
    const schema = readFileSync(new URL('../../docs/supabase-schema.sql', import.meta.url), 'utf8')
    await migrated.exec(schema.slice(0, schema.indexOf('-- Hosted Supabase only.')) + 'COMMIT;')
    await migrated.exec(`
      insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
        values('${alice}','alice@example.test',now(),'{"first_name":"  Ada  ","last_name":" Lovelace "}');
      insert into songcraft.projects(name,color,sort,created_at) values('Old project','#ffffff',1,now());
      insert into songcraft.songs(project_id,title,created_at,updated_at) values(1,'Old song',now(),now());
      insert into songcraft.drafts(song_id,name,ordinal,content,is_scaffold,created_at,updated_at)
        values(1,'Original',0,'Preserved lyric',true,now(),now());
      insert into songcraft.revisions(draft_id,content,created_at) values(1,'Preserved revision',now());
    `)
    const directory = new URL('../../supabase/migrations/', import.meta.url)
    const name = readdirSync(directory).find(name => name.endsWith('_email_login_private_workspaces.sql'))!
    const migration = readFileSync(new URL(name, directory), 'utf8')
    await migrated.exec(migration)
    await migrated.exec(migration) // safe to reapply after an interrupted/manual setup
    expect((await migrated.query('select owner_id from songcraft.projects')).rows).toEqual([{ owner_id: null }])
    expect((await migrated.query('select content from songcraft.drafts')).rows).toEqual([{ content: 'Preserved lyric' }])
    expect((await migrated.query('select content from songcraft.revisions')).rows).toEqual([{ content: 'Preserved revision' }])
    await migrated.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${alice}',false);`)
    expect((await migrated.query<{ result: unknown }>("select public.songcraft_api('projects.list') as result")).rows[0].result).toEqual([])
    expect((await migrated.query<{ result: unknown }>("select public.songcraft_api('profile.get') as result")).rows[0].result).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace' })
    expect((await migrated.query<{ result: { owner_id: string } }>(`select public.songcraft_api('projects.create','{"name":"New project"}') as result`)).rows[0].result.owner_id).toBe(alice)
  } finally { await migrated.close() }
}, 30_000)

test('section-only and punctuation-only lines do not create scores', () => {
  expect(buildAnalysis({ draft: { id: 1, profiles: [], content: '[Chorus]\n...\nHello', is_scaffold: false, overrides: [] }, scaffold: null }).lines[0].position.line_number).toBe(2)
})

test('mobile synchronization preserves a competing edit and repeated delivery creates one recovery', async () => {
  const song = await newSong()
  const id = song.drafts[0].id
  const original = await send('/drafts/' + id)
  await send('/drafts/' + id, 'PUT', { content: 'New lyrics from the web' })
  const operation = { operation_id: crypto.randomUUID(), action: 'drafts.update',
    data: { draft_id: id, content: 'Different offline lyrics' }, expected: { content: original.content } }
  const recovered = await send('/mobile/v1/mutations', 'POST', operation)
  expect(recovered).toMatchObject({ status: 'recovered', value: { content: 'Different offline lyrics', song_id: song.id } })
  expect(await send('/mobile/v1/mutations', 'POST', operation)).toEqual(recovered)
  const result = await send('/songs/' + song.id)
  expect(result.drafts).toHaveLength(2)
  expect(await send('/drafts/' + id)).toMatchObject({ content: 'New lyrics from the web' })
  const other = await requestAs('token-b', '/mobile/v1/library?kind=drafts&after=0')
  expect(other.status).toBe(200)
  expect(await other.json()).not.toContainEqual(expect.objectContaining({ id }))
})

test('mobile preflight is limited to the bundled app origin', async () => {
  const preflight = (origin: string) => handleApi(new Request('https://example.test/api/mobile/v1/library', {
    method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
  }), env, fetcher)
  expect((await preflight('capacitor://localhost')).headers.get('Access-Control-Allow-Origin')).toBe('capacitor://localhost')
  expect((await preflight('https://other.example')).headers.has('Access-Control-Allow-Origin')).toBe(false)
})

test('mobile manifests detect changes and only deliver matching account-scoped rows', async () => {
  const song = await newSong()
  const id = song.drafts[0].id
  const key = 'drafts:' + id
  const manifest = (known: string | null) => send('/mobile/v1/manifest', 'POST', { known })
  const initial = await manifest(null)
  expect(await manifest(initial.token)).toEqual({ unchanged: true })
  const wanted = { [key]: initial.versions[key] }
  const page = await send('/mobile/v1/page', 'POST', { wanted })
  expect(Object.keys(page)).toEqual([key])
  expect(page[key].id).toBe(id)
  const other = await requestAs('token-b', '/mobile/v1/page', 'POST', { wanted })
  expect(await other.json()).toEqual({})
  const otherManifest = await requestAs('token-b', '/mobile/v1/manifest', 'POST', { known: null })
  expect((await otherManifest.json() as typeof initial).versions[key]).toBeUndefined()
  await send('/drafts/' + id, 'PUT', { content: 'Change one draft' })
  const changed = await manifest(initial.token)
  expect(changed.versions[key]).not.toBe(initial.versions[key])
  expect(await send('/mobile/v1/page', 'POST', { wanted })).toEqual({})
  expect((await request('/songs/' + song.id, 'DELETE')).status).toBe(204)
  expect((await manifest(changed.token)).versions[key]).toBeUndefined()
})

test('iOS workspace syncs through the Worker and Postgres, keeping local IDs across deltas', async () => {
  const files = new Map<string, string>()
  vi.doMock('../src/native/platform', () => ({
    storage: () => ({
      getItem: async (key: string) => files.get(key) ?? null,
      setItem: async (key: string, value: string) => { files.set(key, value) },
    }),
  }))
  vi.stubGlobal('window', { setTimeout, clearTimeout, clearInterval, removeEventListener() {} })
  vi.stubGlobal('document', { removeEventListener() {} })
  vi.stubGlobal('navigator', { onLine: true })
  const { Workspace } = await import('../src/native/workspace')
  const pages: string[][] = []
  const notices: string[] = []
  const workspace = new Workspace(bob, async <T>(path: string, init?: RequestInit) => {
    const input = JSON.parse(String(init?.body))
    if (input.wanted) pages.push(Object.keys(input.wanted))
    const response = await requestAs('token-b', path, init?.method, input)
    if (!response.ok) throw new Error(await response.text())
    return await response.json() as T
  }, status => notices.push(status.message))
  const sync = async () => {
    notices.length = 0
    workspace.sync()
    await vi.waitFor(() => {
      expect(notices.at(-1)).toBe('Library synchronized')
      expect(JSON.parse(files.get(workspace.key)!).manifest.token).toHaveLength(32)
    })
  }
  try {
    await sync()
    const project = await workspace.handle('/projects', { method: 'POST', body: JSON.stringify({ name: 'Offline', color: '#999' }) }) as { id: number }
    const song = await workspace.handle('/songs', { method: 'POST', body: JSON.stringify({ project_id: project.id, title: 'Mobile' }) }) as { id: number; drafts: { id: number }[] }
    await sync()
    const draft = song.drafts[0].id
    const remote = await workspace.serverDraft(draft)
    expect(remote).toBeGreaterThan(0)
    expect(draft).toBeLessThan(0)
    pages.length = 0
    await sync()
    expect(pages).toEqual([])
    const webEdit = await requestAs('token-b', '/drafts/' + remote, 'PUT', { content: 'From web' })
    expect(webEdit.ok).toBe(true)
    await sync()
    expect(pages.flat()).toContain('drafts:' + remote)
    expect(pages.flat().some(key => key.startsWith('projects:'))).toBe(false)
    expect(await workspace.handle('/drafts/' + draft)).toMatchObject({ content: 'From web', song_id: song.id })
    await workspace.handle('/drafts/' + draft, { method: 'PUT', body: JSON.stringify({ content: 'From phone' }) })
    await sync()
    expect(await workspace.count()).toBe(0)
    const fromServer = await requestAs('token-b', '/drafts/' + remote)
    expect(await fromServer.json()).toMatchObject({ content: 'From phone' })
    expect(await workspace.handle('/songs/' + song.id)).toMatchObject({ project_id: project.id })
  } finally {
    workspace.stop()
    vi.unstubAllGlobals()
    vi.doUnmock('../src/native/platform')
  }
})
