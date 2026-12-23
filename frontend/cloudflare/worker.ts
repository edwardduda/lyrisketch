import { cleanDeletedAccounts, deleteAccount, DeletionError } from './accountDeletion'
import { archiveCritiqueLogs } from './critiqueLog'
import { processCritiqueBatches } from './critiqueBatch'
import { handleCritique, CritiqueError, type CritiqueEnv } from './critique'
import { z } from 'zod'
import { ANALYZER_VERSION, AnalysisLimitError, buildAnalysis, analyzeScope } from './analysis'
import type { AnalysisContext } from './analysis'
import { wordProfile } from './phonetics'

// The database secret is optional until it is added through Cloudflare settings.
export type WorkerEnv = Env & CritiqueEnv & { SUPABASE_SECRET_KEY?: string; SUPABASE_PUBLISHABLE_KEY?: string }

const id = z.coerce.number().int().positive()
const projectIn = z.object({ name: z.string().min(1).max(120), color: z.string().max(16).default('#7cb4f0') })
const projectPatch = z.object({ name: z.string().min(1).max(120).optional(), color: z.string().max(16).optional(), sort: z.number().int().optional() })
const songIn = z.object({ project_id: id, title: z.string().max(200).default('Untitled'), content: z.string().default('[Verse 1]\n') })
const songPatch = z.object({ project_id: id.optional(), title: z.string().max(200).optional() })
const draftIn = z.object({ name: z.string().max(120).optional(), copy_from: id.optional() })
const draftPatch = z.object({ name: z.string().max(120).optional(), content: z.string().optional() })
const analyzeIn = z.object({ draft_id: id, content: z.string().optional(), line_numbers: z.array(z.number().int().nonnegative()).max(1000).nullable().optional(), expected_content: z.string().optional(), expected_scaffold: z.string().nullable().optional() })
const rhymeIn = z.object({ align_key: z.string().min(1).max(120), group: z.string().max(8).nullable(), type: z.enum(['identical', 'perfect', 'slant', 'assonance', 'consonance', 'weak', 'none']).nullable() })

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const syncActions = {
  'projects.create': projectIn,
  'projects.update': projectPatch.extend({ project_id: id }),
  'projects.delete': z.object({ project_id: id }),
  'songs.create': songIn,
  'songs.update': songPatch.extend({ song_id: id }),
  'songs.delete': z.object({ song_id: id }),
  'drafts.create': draftIn.extend({ song_id: id, content: z.string().optional() }),
  'drafts.update': draftPatch.extend({
    draft_id: id, recovery_song_id: id.optional(),
    recovery_name: z.string().max(120).optional(), recovery_title: z.string().max(200).optional(),
  }),
  'drafts.delete': z.object({ draft_id: id }),
  'drafts.scaffold': z.object({ draft_id: id }),
  'rhymes.set': rhymeIn.extend({ draft_id: id }),
}

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
// Workers' native fetch requires its global receiver, including through injection.
const networkFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)

async function body(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return {}
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 1024 * 1024) { await reader.cancel(); throw new ApiError(413, 'Lyrics are too large for one request.') }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown }
  catch { throw new ApiError(400, 'Invalid JSON request.') }
}

function utcDates(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(utcDates)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    (key === 'updated_at' || key === 'created_at') && typeof item === 'string' && !/(Z|[+-]\d\d:\d\d)$/.test(item)
      ? item + 'Z' : utcDates(item)]))
  return value
}

function projectUrl(env: WorkerEnv) {
  if (!env.SUPABASE_URL) throw new ApiError(503, 'Supabase is not configured.')
  const url = new URL(env.SUPABASE_URL)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.supabase.co')) throw new ApiError(503, 'Invalid Supabase project URL.')
  return url
}

function publishableKey(env: WorkerEnv) {
  const key = env.SUPABASE_PUBLISHABLE_KEY
  // Never return an accidentally configured server credential to the browser.
  let legacyRole: string | null = null
  try { legacyRole = JSON.parse(atob(key?.split('.')[1] ?? '')).role } catch { /* opaque key */ }
  if (!key || (!key.startsWith('sb_publishable_') && legacyRole !== 'anon')) {
    throw new ApiError(503, 'Authentication is not configured. Add SUPABASE_PUBLISHABLE_KEY in Cloudflare settings.')
  }
  return key
}

interface AuthUser { id: string; email: string; email_confirmed_at?: string | null; is_anonymous?: boolean }

async function authenticate(request: Request, env: WorkerEnv, fetcher: typeof fetch) {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1]
  if (!token) throw new ApiError(401, 'Sign in to continue.')
  let response: Response
  try {
    response = await fetcher(new URL('/auth/v1/user', projectUrl(env)), {
      headers: { apikey: publishableKey(env), Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000), redirect: 'manual',
    })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(503, 'Cannot verify your session. Try again shortly.')
  }
  if (response.status === 401 || response.status === 403) throw new ApiError(401, 'Your session expired. Sign in again.')
  if (!response.ok) throw new ApiError(503, 'Cannot verify your session. Try again shortly.')
  const user = await response.json() as AuthUser
  if (!user.id || !user.email) throw new ApiError(401, 'Invalid session. Sign in again.')
  if (!user.email_confirmed_at || user.is_anonymous) throw new ApiError(403, 'Confirm your email before continuing.')
  return { token, user }
}

export async function rpc(env: WorkerEnv, action: string, data: Record<string, unknown>, token: string, fetcher: typeof fetch = networkFetch, actorId?: string, endpoint?: string): Promise<unknown> {
  const url = projectUrl(env)
  const server = action === 'analysis.commit'
  if (server && !env.SUPABASE_SECRET_KEY) throw new ApiError(503, 'Analysis saving is not configured. Add SUPABASE_SECRET_KEY in Cloudflare settings.')
  const key = server ? env.SUPABASE_SECRET_KEY! : publishableKey(env)
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  if (!server) headers.Authorization = `Bearer ${token}`
  else if (!key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${key}`
  let response: Response
  try {
    response = await fetcher(new URL(`/rest/v1/rpc/${endpoint ?? (server ? 'songcraft_commit_analysis' : 'songcraft_api')}`, url), {
      method: 'POST', headers,
      body: JSON.stringify(server ? { actor_user_id: actorId, data } : endpoint ? data : { action, data }), signal: AbortSignal.timeout(20_000), redirect: 'manual',
    })
  } catch (error) {
    // Never log exception messages: malformed credential headers could contain secrets.
    console.warn(JSON.stringify({ event: 'supabase_fetch_error', action, type: error instanceof Error ? error.name : 'unknown' }))
    throw new ApiError(503, 'Cannot reach the database. Try again shortly.')
  }
  const result = await response.json().catch(() => null) as { code?: string; message?: string } | null
  if (!response.ok) {
    if (result?.code === 'P0002') throw new ApiError(404, result.message ?? 'Record not found.')
    if (result?.code === 'P0001') throw new ApiError(409, result.message ?? 'This change is not allowed.')
    if (result?.code?.startsWith('22') || result?.code?.startsWith('23')) throw new ApiError(422, 'Invalid data for this record.')
    console.warn(JSON.stringify({ event: 'supabase_error', action, status: response.status, code: result?.code }))
    if (!server && response.status === 401) throw new ApiError(401, 'Your session expired. Sign in again.')
    if (!server && response.status === 403) throw new ApiError(403, 'This action is not allowed for your account.')
    if (response.status === 401 || response.status === 403) {
      throw new ApiError(503, 'Supabase denied server access. Set SUPABASE_SECRET_KEY to a secret key (sb_secret_...) or legacy service_role key, not a publishable or anon key.')
    }
    throw new ApiError(503, 'Database setup is incomplete. Check the Supabase secret key and run the setup SQL.')
  }
  return utcDates(result)
}

async function routeApi(request: Request, env: WorkerEnv, fetcher: typeof fetch = networkFetch, background?: (work: Promise<void>) => void): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/$/, '')
  const method = request.method
  try {
    if (method === 'GET' && path === '/api/health') return json({ ok: true, runtime: 'cloudflare', database_configured: Boolean(env.SUPABASE_SECRET_KEY), analysis_available: true, analyzer_version: ANALYZER_VERSION })
    if (method === 'GET' && path === '/api/auth/config') return json({ url: projectUrl(env).origin, publishableKey: publishableKey(env) })
    const { token, user } = await authenticate(request, env, fetcher)
    if (path === '/api/critiques' || path.startsWith('/api/critiques/')) return await handleCritique(request, env, user.id, fetcher, body, background)
    const call = (action: string, data: Record<string, unknown> = {}) => rpc(env, action, data, token, fetcher, user.id)
    if (method === 'POST' && path === '/api/mobile/v1/manifest') {
      const input = z.object({ known: z.string().regex(/^[a-f0-9]{32}$/).nullable() }).parse(await body(request))
      return json(await rpc(env, 'mobile.manifest', input, token, fetcher, undefined, 'songcraft_mobile_manifest'))
    }
    if (method === 'POST' && path === '/api/mobile/v1/page') {
      const key = z.string().regex(/^(projects|songs|drafts|revisions|profiles|overrides):[1-9][0-9]*$/)
      const wanted = z.record(key, z.string().regex(/^[a-f0-9]{32}$/))
        .refine(rows => Object.keys(rows).length > 0 && Object.keys(rows).length <= 20)
      const input = z.object({ wanted }).parse(await body(request))
      return json(await rpc(env, 'mobile.page', input, token, fetcher, undefined, 'songcraft_mobile_page'))
    }
    if (method === 'GET' && path === '/api/mobile/v1/library') {
      const kind = z.enum(['projects', 'songs', 'drafts', 'revisions', 'profiles', 'overrides']).parse(url.searchParams.get('kind'))
      const after_id = z.coerce.number().int().min(0).parse(url.searchParams.get('after'))
      return json(await rpc(env, 'mobile.library', { kind, after_id }, token, fetcher, undefined, 'songcraft_mobile_library'))
    }
    if (method === 'POST' && path === '/api/mobile/v1/mutations') {
      const input = z.object({
        operation_id: z.uuid(), action: z.enum(Object.keys(syncActions) as [keyof typeof syncActions, ...(keyof typeof syncActions)[]]), data: z.unknown(),
        expected: z.record(z.string(), z.unknown()).nullable(),
      }).parse(await body(request))
      const data = syncActions[input.action].parse(input.data)
      return json(await rpc(env, 'mobile.mutate', { ...input, data }, token, fetcher, undefined, 'songcraft_mobile_mutate'))
    }
    if (method === 'DELETE' && path === '/api/mobile/v1/account') {
      const { password } = z.object({ password: z.string().min(1).max(4096) }).parse(await body(request))
      await deleteAccount(env, fetcher, user, password, publishableKey(env))
      background?.(cleanDeletedAccounts(env, fetcher))
      return new Response(null, { status: 204 })
    }
    if (method === 'GET' && path === '/api/me') {
      const profile = await call('profile.get')
      return json({ id: user.id, email: user.email, profile })
    }
    if (method === 'GET' && path === '/api/ready') return json(await call('ready'))
    if (method === 'GET' && path.startsWith('/api/analysis/word/')) {
      const word = z.string().min(1).max(120).regex(/^['’]?[A-Za-z0-9]+(?:['’][A-Za-z]+)*['’]?$/).parse(decodeURIComponent(path.slice('/api/analysis/word/'.length)))
      return json(wordProfile(word))
    }
    if (method === 'POST' && ['/api/analysis/analyze', '/api/analysis/compare'].includes(path)) {
      const input = analyzeIn.parse(await body(request))
      const context = await call('analysis.context', { draft_id: input.draft_id }) as AnalysisContext
      const compare = path.endsWith('/compare')
      if (compare && (!context.scaffold || context.draft.is_scaffold)) throw new ApiError(409, 'Comparison needs a different draft marked as the scaffold.')
      const expectedContent = context.draft.content
      if (input.expected_content !== undefined && input.expected_content !== expectedContent) {
        throw new ApiError(409, 'The lyrics changed on another device.')
      }
      if (compare && input.expected_scaffold !== undefined && input.expected_scaffold !== context.scaffold?.content) {
        throw new ApiError(409, 'The scaffold changed on another device.')
      }
      if (input.content !== undefined) context.draft.content = input.content
      const { profiles, scaffoldProfiles, liveHashes, scaffoldLiveHashes } = analyzeScope(context, compare, input.line_numbers ?? null)
      // The database checks both snapshots before atomically saving text and profiles.
      const saved = await call('analysis.commit', {
        draft_id: input.draft_id, expected_content: expectedContent,
        ...(input.content !== undefined ? { content: input.content } : {}),
        analyzer_version: ANALYZER_VERSION, profiles,
        live_hashes: liveHashes,
        scaffold_id: compare ? context.scaffold!.id : null,
        scaffold_content: compare ? context.scaffold!.content : null,
        scaffold_profiles: scaffoldProfiles, scaffold_live_hashes: scaffoldLiveHashes,
      }) as AnalysisContext
      return json(buildAnalysis(saved))
    }
    if (path === '/api/projects') {
      if (method === 'GET') return json(await call('projects.list'))
      if (method === 'POST') return json(await call('projects.create', projectIn.parse(await body(request))), 201)
    }
    let match = /^\/api\/projects\/(\d+)$/.exec(path)
    if (match) {
      const data = { project_id: id.parse(match[1]) }
      if (method === 'PATCH') return json(await call('projects.update', { ...projectPatch.parse(await body(request)), ...data }))
      if (method === 'DELETE') { await call('projects.delete', data); return new Response(null, { status: 204 }) }
    }
    if (path === '/api/songs') {
      if (method === 'GET') return json(await call('songs.list', { project_id: url.searchParams.has('project_id') ? id.parse(url.searchParams.get('project_id')) : null, q: url.searchParams.get('q') ?? '' }))
      if (method === 'POST') return json(await call('songs.create', songIn.parse(await body(request))), 201)
    }
    match = /^\/api\/songs\/(\d+)(\/drafts)?$/.exec(path)
    if (match) {
      const data = { song_id: id.parse(match[1]) }
      if (match[2] && method === 'POST') return json(await call('drafts.create', { ...draftIn.parse(await body(request)), ...data }), 201)
      if (!match[2]) {
        if (method === 'GET') return json(await call('songs.get', data))
        if (method === 'PATCH') return json(await call('songs.update', { ...songPatch.parse(await body(request)), ...data }))
        if (method === 'DELETE') { await call('songs.delete', data); return new Response(null, { status: 204 }) }
      }
    }
    match = /^\/api\/drafts\/(\d+)(?:\/(scaffold|revisions|analysis|rhymes))?(?:\/(\d+)\/restore)?$/.exec(path)
    if (match) {
      const data = { draft_id: id.parse(match[1]) }
      const suffix = match[2]
      if (!suffix) {
        if (method === 'GET') return json(await call('drafts.get', data))
        if (method === 'PUT') return json(await call('drafts.update', { ...draftPatch.parse(await body(request)), ...data }))
        if (method === 'DELETE') { await call('drafts.delete', data); return new Response(null, { status: 204 }) }
      }
      if (suffix === 'scaffold' && method === 'POST') return json(await call('drafts.scaffold', data))
      if (suffix === 'revisions' && match[3] && method === 'POST') return json(await call('revisions.restore', { ...data, revision_id: id.parse(match[3]) }))
      if (suffix === 'revisions' && !match[3] && method === 'GET') return json(await call('revisions.list', data))
      if (suffix === 'analysis' && method === 'GET') return json(buildAnalysis(await call('analysis.context', data) as AnalysisContext))
      if (suffix === 'rhymes' && method === 'GET') {
        const context = await call('analysis.context', data) as AnalysisContext
        return json(context.draft.overrides)
      }
      if (suffix === 'rhymes' && method === 'PUT') return json(buildAnalysis(await call('rhymes.set', { ...rhymeIn.parse(await body(request)), ...data }) as AnalysisContext))
    }
    throw new ApiError(404, 'API route not found.')
  } catch (error) {
    if (error instanceof z.ZodError) return json({ detail: 'Invalid request data.', errors: error.issues }, 422)
    if (error instanceof AnalysisLimitError) return json({ detail: error.message }, 422)
    if (error instanceof URIError) return json({ detail: 'Invalid word encoding.' }, 400)
    if (error instanceof ApiError || error instanceof CritiqueError) return json({ detail: error.message }, error.status)
    console.error(JSON.stringify({ event: 'api_error', type: error instanceof Error ? error.name : 'unknown' }))
    return json({ detail: 'The request could not be completed.' }, 500)
  }
}

const mobileOrigin = 'capacitor://localhost'

export async function handleApi(request: Request, env: WorkerEnv, fetcher: typeof fetch = networkFetch, background?: (work: Promise<void>) => void) {
  const origin = request.headers.get('Origin')
  if (origin !== mobileOrigin || !new URL(request.url).pathname.startsWith('/api/')) {
    return routeApi(request, env, fetcher, background)
  }
  const response = request.method === 'OPTIONS'
    ? new Response(null, { status: 204 })
    : await routeApi(request, env, fetcher, background)
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', mobileOrigin)
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  headers.append('Vary', 'Origin')
  return new Response(response.body, { status: response.status, headers })
}

export default {
  fetch(request: Request, env: WorkerEnv, ctx: { waitUntil(work: Promise<void>): void }) { return handleApi(request, env, networkFetch, work => ctx.waitUntil(work)) },
  async scheduled(_event: unknown, env: WorkerEnv) { await processCritiqueBatches(env); await archiveCritiqueLogs(env); await cleanDeletedAccounts(env, networkFetch) },
}
