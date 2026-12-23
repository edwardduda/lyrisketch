import { AnalysisLimitError, analyzeScope, buildAnalysis } from '../../cloudflare/analysis'
import type { AnalysisContext, DraftInput, SchemeCache } from '../../cloudflare/analysis'
import type { LineProfile } from '../api/types'

function addProfiles(draft: DraftInput, profiles: LineProfile[]): DraftInput {
  return { ...draft, profiles: [...draft.profiles, ...profiles.map(profile => ({
    text_hash: profile.text_hash, analyzer_version: profile.analyzer_version, profile,
  }))] }
}

// A preview worker belongs to one open draft. Retain only profiles still in its text.
const schemes: SchemeCache = new Map()
const cache = new Map<number, DraftInput['profiles']>()
function preview(input: DraftInput) {
  const draft = { ...input, profiles: cache.get(input.id) ?? [] }
  const computed = analyzeScope({ draft, scaffold: null }, false, null)
  const live = new Set(computed.liveHashes)
  const next = addProfiles(draft, computed.profiles)
  next.profiles = next.profiles.filter(p => live.has(p.text_hash))
  cache.set(input.id, next.profiles)
  return next
}

type PreviewJob = { id: number; context: AnalysisContext }
self.addEventListener('message', (event: MessageEvent<PreviewJob>) => {
  const { id, context } = event.data
  try {
    for (const key of cache.keys()) {
      if (key === context.draft.id || key === context.scaffold?.id) continue
      cache.delete(key)
      schemes.delete(key)
    }
    const draft = preview(context.draft)
    const scaffold = context.scaffold && preview(context.scaffold)
    const result = buildAnalysis({ draft, scaffold }, schemes)
    const reference = scaffold && buildAnalysis({ draft: scaffold, scaffold: null }, schemes)
    self.postMessage({ id, result, reference })
  } catch (error) {
    self.postMessage({ id, limit: error instanceof AnalysisLimitError, error: error instanceof Error ? error.message : 'Analysis failed.' })
  }
})
