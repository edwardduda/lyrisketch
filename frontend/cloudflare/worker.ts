import { z } from 'zod'
import type { DraftAnalysis, RhymeType } from '../src/api/types'

// The database secret is optional until it is added through Cloudflare settings.
export type WorkerEnv = Env & { SUPABASE_SECRET_KEY?: string }

const id = z.coerce.number().int().positive()
const projectIn = z.object({ name: z.string().min(1).max(120), color: z.string().max(16).default('#7cb4f0') })
const projectPatch = z.object({ name: z.string().min(1).max(120).optional(), color: z.string().max(16).optional(), sort: z.number().int().optional() })
const songIn = z.object({ project_id: id, title: z.string().max(200).default('Untitled'), content: z.string().default('[Verse 1]\n') })
const songPatch = z.object({ project_id: id.optional(), title: z.string().max(200).optional() })
const draftIn = z.object({ name: z.string().max(120).optional(), copy_from: id.optional() })
const draftPatch = z.object({ name: z.string().max(120).optional(), content: z.string().optional() })
const rhymeIn = z.object({ align_key: z.string().min(1).max(120), group: z.string().max(8).nullable(), type: z.enum(['identical', 'perfect', 'slant', 'assonance', 'consonance', 'weak', 'none']).nullable() })

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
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

export async function rpc(env: WorkerEnv, action: string, data: Record<string, unknown>, fetcher: typeof fetch = networkFetch): Promise<unknown> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) throw new ApiError(503, 'Supabase is not connected. Add SUPABASE_SECRET_KEY in Cloudflare settings.')
  const url = new URL(env.SUPABASE_URL)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.supabase.co')) throw new ApiError(503, 'Invalid Supabase project URL.')
  const headers: Record<string, string> = { apikey: env.SUPABASE_SECRET_KEY, 'Content-Type': 'application/json' }
  // Legacy service_role JWTs need an explicit bearer token. New opaque secrets
  // are translated by Supabase's gateway using only the apikey header.
  if (!env.SUPABASE_SECRET_KEY.startsWith('sb_secret_')) headers.Authorization = `Bearer ${env.SUPABASE_SECRET_KEY}`
  let response: Response
  try {
    response = await fetcher(new URL('/rest/v1/rpc/songcraft_api', url), {
      method: 'POST', headers,
      body: JSON.stringify({ action, data }), signal: AbortSignal.timeout(20_000), redirect: 'manual',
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
    if (response.status === 401 || response.status === 403) {
      throw new ApiError(503, 'Supabase denied server access. Set SUPABASE_SECRET_KEY to a secret key (sb_secret_...) or legacy service_role key, not a publishable or anon key.')
    }
    throw new ApiError(503, 'Database setup is incomplete. Check the Supabase secret key and run the setup SQL.')
  }
  return utcDates(result)
}

interface AnalysisContext {
  draft: { content: string; is_scaffold: boolean; overrides: { align_key: string; group_label: string | null; rhyme_type: RhymeType | null }[] }
  scaffold: unknown | null
}

/** Until a cloud analyzer is enabled, every lyric line is explicitly unscored. */
export function unscoredAnalysis(context: AnalysisContext): DraftAnalysis {
  const lines: DraftAnalysis['lines'] = []
  const sections = new Map<number, DraftAnalysis['sections'][number]>()
  let section = 'Untitled', sectionIndex = 0, lineIndex = 0, seenHeader = false
  const occurrences = new Map<string, number>()
  const overrides = new Map(context.draft.overrides.map(o => [o.align_key, o]))
  for (const [lineNumber, text] of context.draft.content.split('\n').entries()) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(text)
    if (header) {
      if (seenHeader || lines.length) sectionIndex++
      seenHeader = true; section = header[1].trim(); lineIndex = 0
      occurrences.set(section.toLowerCase(), (occurrences.get(section.toLowerCase()) ?? 0) + 1)
      continue
    }
    if (!/[A-Za-z0-9]/.test(text)) continue
    const alignKey = `${section.toLowerCase()}#${occurrences.get(section.toLowerCase()) ?? 1}/${lineIndex}`
    const override = overrides.get(alignKey)
    lines.push({ text, position: { line_number: lineNumber, section, section_index: sectionIndex, line_index: lineIndex++, align_key: alignKey },
      profile: null, comparison: null, rhyme: override ? { group: override.group_label, type: override.rhyme_type, score: 0, tail: [], overridden: true } : null })
    if (!sections.has(sectionIndex)) sections.set(sectionIndex, { label: section, section_index: sectionIndex, scheme: '' })
    sections.get(sectionIndex)!.scheme += override?.group_label ?? '-'
  }
  return { lines, sections: [...sections.values()], is_scaffold: context.draft.is_scaffold, has_scaffold: context.scaffold != null }
}

export async function handleApi(request: Request, env: WorkerEnv, fetcher: typeof fetch = networkFetch): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/\/$/, '')
  const method = request.method
  const call = (action: string, data: Record<string, unknown> = {}) => rpc(env, action, data, fetcher)
  try {
    if (method === 'GET' && path === '/api/health') return json({ ok: true, runtime: 'cloudflare', database_configured: Boolean(env.SUPABASE_SECRET_KEY), analysis_available: false })
    if (method === 'GET' && path === '/api/ready') return json(await call('ready'))
    if ((method === 'POST' && ['/api/analysis/analyze', '/api/analysis/compare'].includes(path)) || path.startsWith('/api/analysis/word/')) {
      throw new ApiError(503, 'Lyric analysis is not enabled on this deployment yet. Your lyrics can still be saved and edited.')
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
      if (suffix === 'analysis' && method === 'GET') return json(unscoredAnalysis(await call('analysis.context', data) as AnalysisContext))
      if (suffix === 'rhymes' && method === 'PUT') return json(unscoredAnalysis(await call('rhymes.set', { ...rhymeIn.parse(await body(request)), ...data }) as AnalysisContext))
    }
    throw new ApiError(404, 'API route not found.')
  } catch (error) {
    if (error instanceof z.ZodError) return json({ detail: 'Invalid request data.', errors: error.issues }, 422)
    if (error instanceof ApiError) return json({ detail: error.message }, error.status)
    console.error(JSON.stringify({ event: 'api_error', type: error instanceof Error ? error.name : 'unknown' }))
    return json({ detail: 'The request could not be completed.' }, 500)
  }
}

export default { fetch(request: Request, env: WorkerEnv) { return handleApi(request, env) } }
