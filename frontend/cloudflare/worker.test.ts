import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { handleApi } from './worker'
import { buildAnalysis, ANALYZER_VERSION } from './analysis'
import type { WorkerEnv } from './worker'

const database = new PGlite()
const env: WorkerEnv = { SUPABASE_URL: 'https://gsqecjjzjmsqnjbhfgzw.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test_only' }
const calls: { action: string; data: Record<string, unknown> }[] = []
const fetcher: typeof fetch = async (input, init) => {
  expect(String(input)).toBe(env.SUPABASE_URL + '/rest/v1/rpc/songcraft_api')
  expect((init?.headers as Record<string, string>).apikey).toBe(env.SUPABASE_SECRET_KEY)
  expect((init?.headers as Record<string, string>).Authorization).toBeUndefined()
  expect(init?.redirect).toBe('manual')
  const payload = JSON.parse(String(init?.body)) as { action: string; data: Record<string, unknown> }
  calls.push(payload)
  try {
    const result = await database.query<{ result: unknown }>('select public.songcraft_api($1, $2::jsonb) as result', [payload.action, JSON.stringify(payload.data)])
    return Response.json(result.rows[0].result)
  } catch (error) {
    const e = error as { code: string; message: string }
    return Response.json({ code: e.code, message: e.message }, { status: 400 })
  }
}
const request = (path: string, method = 'GET', data?: unknown) => handleApi(new Request('https://example.test/api' + path, {
  method, ...(data === undefined ? {} : { body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } }),
}), env, fetcher)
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
  await database.exec('create role anon; create role authenticated; create role service_role bypassrls;')
  await database.exec(readFileSync(new URL('../../docs/supabase-schema.sql', import.meta.url), 'utf8'))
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
    await expect(database.query('select public.songcraft_api($1, $2::jsonb)', ['songs.create', JSON.stringify({ project_id: project.id, title: 'x'.repeat(201), content: '' })])).rejects.toThrow()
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
    expect((await request('/analysis/compare', 'POST', { draft_id: scaffold, content: 'Must not save' })).status).toBe(409)
    expect((await send(`/drafts/${scaffold}`)).content).toBe(text)
  })

  test('concurrent edits and scaffold switches reject analysis commits atomically', async () => {
    const song = await newSong(), first = song.drafts[0].id
    const draft = await send(`/songs/${song.id}/drafts`, 'POST', { copy_from: first })
    const stale = { draft_id: draft.id, expected_content: draft.content, content: 'Must not save', analyzer_version: ANALYZER_VERSION, profiles: [], live_hashes: [], scaffold_id: first, scaffold_content: '[Verse 1]\n', scaffold_profiles: [], scaffold_live_hashes: [] }
    await send(`/drafts/${draft.id}`, 'PUT', { content: 'An edit during analysis' })
    await expect(database.query('select public.songcraft_api($1, $2::jsonb)', ['analysis.commit', JSON.stringify(stale)])).rejects.toThrow(/draft changed/)
    expect((await send(`/drafts/${draft.id}`)).content).toBe('An edit during analysis')
    stale.expected_content = 'An edit during analysis'
    await send(`/drafts/${first}`, 'PUT', { content: 'A scaffold edit' })
    await expect(database.query('select public.songcraft_api($1, $2::jsonb)', ['analysis.commit', JSON.stringify(stale)])).rejects.toThrow(/scaffold changed/)
    const third = await send(`/songs/${song.id}/drafts`, 'POST', {})
    await send(`/drafts/${third.id}/scaffold`, 'POST')
    await expect(database.query('select public.songcraft_api($1, $2::jsonb)', ['analysis.commit', JSON.stringify(stale)])).rejects.toThrow(/scaffold changed/)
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

  test('browser roles cannot execute the API or read private tables; the server role can', async () => {
    for (const role of ['anon', 'authenticated']) {
      await database.exec(`set role ${role}`)
      await expect(database.query("select public.songcraft_api('ready')")).rejects.toThrow(/permission denied/)
      await expect(database.query('select * from songcraft.projects')).rejects.toThrow(/permission denied/)
      await database.exec('reset role')
    }
    await database.exec('set role service_role')
    expect((await database.query<{ result: { ok: boolean } }>("select public.songcraft_api('ready') as result")).rows[0].result.ok).toBe(true)
    await database.exec('reset role')
  })
})

test('missing secret and invalid requests do not call Supabase', async () => {
  const fetcher: typeof fetch = async () => { throw new Error('must not call') }
  const missing = await handleApi(new Request('https://example.test/api/projects'), { SUPABASE_URL: env.SUPABASE_URL }, fetcher)
  expect(missing.status).toBe(503)
  expect(await missing.text()).not.toContain(env.SUPABASE_SECRET_KEY!)
  expect((await request('/songs', 'POST', { project_id: 'not an id' })).status).toBe(422)
})

test('default outgoing fetch preserves the Workers global receiver', async () => {
  vi.stubGlobal('fetch', function (this: unknown) {
    expect(this).toBe(globalThis)
    return Promise.resolve(Response.json({ ok: true }))
  })
  try {
    const result = await handleApi(new Request('https://example.test/api/ready'), env)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ ok: true })
  } finally {
    vi.unstubAllGlobals()
  }
})

test('legacy service_role keys authenticate with a bearer token', async () => {
  const legacyKey = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.test-signature'
  const result = await handleApi(new Request('https://example.test/api/ready'), { ...env, SUPABASE_SECRET_KEY: legacyKey }, async (_input, init) => {
    const headers = init?.headers as Record<string, string>
    expect(headers.apikey).toBe(legacyKey)
    expect(headers.Authorization).toBe(`Bearer ${legacyKey}`)
    return Response.json({ ok: true })
  })
  expect(result.status).toBe(200)
})

test('permission errors explain the required key without disclosing it', async () => {
  const result = await handleApi(new Request('https://example.test/api/ready'), env, async () => Response.json({ code: '42501' }, { status: 401 }))
  expect(result.status).toBe(503)
  const text = await result.text()
  expect(text).toContain('Supabase denied server access')
  expect(text).not.toContain(env.SUPABASE_SECRET_KEY!)
})

test('section-only and punctuation-only lines do not create scores', () => {
  expect(buildAnalysis({ draft: { id: 1, profiles: [], content: '[Chorus]\n...\nHello', is_scaffold: false, overrides: [] }, scaffold: null }).lines[0].position.line_number).toBe(2)
})
