// In-memory PostgreSQL + real Worker routes + deterministic fake AI. No remote calls.
// Run from frontend: node e2e/critique-server.mjs
import { createServer as createHttpServer } from 'node:http'
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createServer } from 'vite'
import { PGlite } from '@electric-sql/pglite'
const alice = '11111111-1111-4111-8111-111111111111'
const batchMode = process.env.CRITIQUE_QA_BATCH === '1'
let batchInput
let batchReady = false
const db = new PGlite()
const logDirectory = await mkdtemp('/tmp/songcraft-critique-qa-')
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean default false, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated, service_role;`)
await db.exec(await readFile(new URL('../../docs/supabase-schema.sql', import.meta.url), 'utf8'))
await db.query(`insert into auth.users values($1, 'local@example.test', now(), false, '{"first_name":"Local","last_name":"Writer"}')`, [alice])
let queue = Promise.resolve()
function rpc(service, action, data, actor = alice) {
  const operation = queue.then(async () => {
    await db.exec('BEGIN')
    try {
      await db.exec(`set local role ${service ? 'service_role' : 'authenticated'}`)
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [actor])
      const result = service === 'batch'
        ? await db.query('select public.songcraft_critique_batch($1,$2) as result', [action, data])
        : service === 'commit'
        ? await db.query('select public.songcraft_commit_analysis($1,$2) as result', [actor, data])
        : service === 'archive'
        ? await db.query('select public.songcraft_critique_archive($1,$2) as result', [action, data.event_id ?? null])
        : await db.query(service ? 'select public.songcraft_critique($1,$2,$3) as result' : 'select public.songcraft_api($1,$2) as result', service ? [action, actor, data] : [action, data])
      await db.exec('COMMIT'); return result.rows[0].result
    } catch (e) { await db.exec('ROLLBACK'); throw e }
  })
  queue = operation.catch(() => {})
  return operation
}
const project = await rpc(false, 'projects.create', { name: 'Critique QA' })
await rpc(false, 'songs.create', { project_id: project.id, title: 'Turning toward you', content: '[Verse 1]\nThe streetlights blur into the rain\nI turn and find your face again\n\n[Chorus]\nBut I do, I do\nKeep coming back to you' })
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
const { handleApi } = await vite.ssrLoadModule('/cloudflare/worker.ts')
const { processCritiqueBatches } = await vite.ssrLoadModule('/cloudflare/critiqueBatch.ts')
const env = { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture', SUPABASE_SECRET_KEY: 'sb_secret_fixture',
CRITIQUE_PROVIDERS: JSON.stringify([{ id: 'fixture', base_url: batchMode ? 'https://api.openai.com/v1' : 'https://fixture-model.test/v1', model: 'fixture-model', generation_mode: batchMode ? 'batch' : 'immediate' }]) }
const fetcher = async (input, init) => {
  if (String(input).startsWith('https://api.openai.com/')) {
    const path = new URL(String(input)).pathname
    if (path === '/v1/files') {
      batchInput = JSON.parse(await init.body.get('file').text())
      return Response.json({ id: 'file_fixture' })
    }
    if (path === '/v1/batches') {
      // Deterministic simulated completion, using the same collector as production.
      setTimeout(async () => {
        batchReady = true
        await queue
        await db.exec("update songcraft.critique_batches set next_poll_at = now()")
        await processCritiqueBatches(env, fetcher)
      }, 8000)
      return Response.json({ id: 'batch_fixture', status: 'validating' })
    }
    if (path === '/v1/batches/batch_fixture') return Response.json({ status: batchReady ? 'completed' : 'in_progress', output_file_id: batchReady ? 'file_fixture' : null })
    if (path === '/v1/files/file_fixture/content') return new Response(JSON.stringify({ custom_id: batchInput.custom_id, response: { status_code: 200,
      body: { model: 'fixture-model', choices: [{ message: { content: 'The turn from rain to recognition is clear. Keep the concrete image of finding a familiar face.' }, finish_reason: 'stop' }], usage: { completion_tokens: 30 } } } }) + '\n')
    throw new Error('Unexpected fake batch path')
  }
  if (String(input).endsWith('/auth/v1/user')) return Response.json({ id: alice, email: 'local@example.test', email_confirmed_at: '2026-10-21T00:00:00Z' })
  if (String(input).startsWith('https://fixture-model.test/')) {
    await new Promise(resolve => setTimeout(resolve, 1800))
    return Response.json({ model: 'fixture-model', choices: [{ message: { content: 'What I’m hearing\nThe passage moves from a blurred setting toward recognition.\n\nWhat to hold onto\n“find your face again” makes that shift concrete without explaining away its emotional ambiguity.\n\nOne next move\nTry speaking the two lines aloud, letting “find” carry the turn. Keep the current wording if that emphasis already gives you the effect you want.' }, finish_reason: 'stop' }], usage: { completion_tokens: 80 } })
  }
  const url = new URL(String(input))
  if (url.pathname.startsWith('/storage/v1/bucket/')) return Response.json({ public: false })
  if (url.pathname.startsWith('/storage/v1/object/critique-interactions/')) {
    const relative = url.pathname.slice('/storage/v1/object/critique-interactions/'.length)
    if (relative.includes('..')) return Response.json({}, { status: 400 })
    const filename = logDirectory + '/' + relative
    await mkdir(dirname(filename), { recursive: true }); await writeFile(filename, init.body)
    return Response.json({})
  }
  const data = JSON.parse(init.body)
  if (url.pathname.endsWith('/songcraft_critique_batch')) return Response.json(await rpc('batch', data.action, data.data))
  if (url.pathname.endsWith('/songcraft_commit_analysis')) {
    try { return Response.json(await rpc('commit', null, data.data, data.actor_user_id)) }
    catch (e) { return Response.json({ code: e.code, message: e.message }, { status: 400 }) }
  }
  if (url.pathname.endsWith('/songcraft_critique_archive')) return Response.json(await rpc('archive', data.action, data))
  try { return Response.json(await rpc(String(input).endsWith('/songcraft_critique'), data.action, data.data, data.actor_user_id || alice)) }
  catch (e) { return Response.json({ code: e.code, message: e.message }, { status: 400 }) }
}
const server = createHttpServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const request = new Request('http://localhost:5174' + req.url, { method: req.method, headers: req.headers, ...(['GET', 'HEAD'].includes(req.method) ? {} : { body: Buffer.concat(chunks) }) })
    const response = await handleApi(request, env, fetcher)
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(await response.text())
  } else vite.middlewares(req, res, async () => {
    if (req.url === '/' || req.url === '/e2e/critique.html') {
      res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml('/e2e/critique.html', await readFile(new URL('./critique.html', import.meta.url), 'utf8')))
    } else { res.statusCode = 404; res.end() }
  })
})
server.listen(5174, '127.0.0.1', () => console.log('Critique QA: http://127.0.0.1:5174/e2e/critique.html (in-memory data, fake AI); backend JSONL: ' + logDirectory))
process.on('SIGINT', async () => { server.close(); await vite.close(); await db.close(); process.exit(0) })
