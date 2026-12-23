import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { keys, useDraft, useOverrides, useSong } from '../api/hooks'
import type { Draft } from '../api/types'
import { useUI } from '../store'
import { liveAnalysis, type AnalysisIssue } from './liveAnalysis'

export function useLiveAnalysis(draft: Draft) {
  const client = useQueryClient()
  const song = useSong(draft.song_id).data
  const refId = song?.drafts.find(d => d.is_scaffold && d.id !== draft.id)?.id ?? null
  const reference = useDraft(refId).data
  const corrections = useOverrides(draft.id)
  const refCorrections = useOverrides(refId)
  const content = useRef(draft.content)
  const update = useRef<(delay: number) => void>(() => {})
  const runner = useRef<ReturnType<typeof liveAnalysis> | null>(null)

  useLayoutEffect(() => {
    const key = keys.analysis(draft.id)
    const report = (analysisIssue: AnalysisIssue | null) => {
      if (analysisIssue !== useUI.getState().analysisIssue) useUI.setState({ analysisIssue })
    }
    runner.current = liveAnalysis(({ result, reference }) => {
      client.setQueryData(key, { ...result, reference })
    }, report)
    return () => {
      runner.current?.dispose()
      runner.current = null
      client.setQueryData(key, null)
      report(null)
    }
  }, [client, draft.id, refId])

  useLayoutEffect(() => {
    const schedule = (delay: number) => {
      runner.current?.schedule({
        draft: { id: draft.id, content: content.current, is_scaffold: draft.is_scaffold,
          profiles: [], overrides: corrections.data ?? [] },
        scaffold: reference ? { id: reference.id, content: reference.content, is_scaffold: true,
          profiles: [], overrides: refCorrections.data ?? [] } : null,
      }, delay)
    }
    update.current = schedule
    schedule(0)
  }, [draft.id, draft.is_scaffold, refId, reference, corrections.data, refCorrections.data])

  return useCallback((text: string, delay = 1000) => {
    content.current = text
    update.current(delay)
  }, [])
}
