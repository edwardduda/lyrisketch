import { analyzeScope, buildAnalysis } from '../../cloudflare/analysis'
import type { AnalysisContext, DraftInput } from '../../cloudflare/analysis'
import type { LineProfile } from '../api/types'

export interface AnalysisJob {
  id: number
  context: AnalysisContext
  mode: 'read' | 'analyze' | 'compare'
  numbers: number[] | null
}

function addProfiles(draft: DraftInput, profiles: LineProfile[]): DraftInput {
  return { ...draft, profiles: [...draft.profiles, ...profiles.map(profile => ({
    text_hash: profile.text_hash, analyzer_version: profile.analyzer_version, profile,
  }))] }
}

self.addEventListener('message', (event: MessageEvent<AnalysisJob>) => {
  const { id, context, mode, numbers } = event.data
  try {
    const computed = mode === 'read'
      ? { profiles: [], scaffoldProfiles: [] }
      : analyzeScope(context, mode === 'compare', numbers)
    const result = buildAnalysis({
      draft: addProfiles(context.draft, computed.profiles),
      scaffold: context.scaffold && addProfiles(context.scaffold, computed.scaffoldProfiles),
    })
    self.postMessage({ id, result, ...computed })
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : 'Analysis failed.' })
  }
})
