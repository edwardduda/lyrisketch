import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { DraftAnalysis, SongDetail } from '../api/types'
import { useSettings } from '../settings'
import { editorBridge, useUI } from '../store'
import { sectionLines } from './lyrics'

export type Scope = 'selection' | 'section' | 'song'
export type Mode = 'analyze' | 'compare'

interface RunResult {
  data: DraftAnalysis
  summary: string
}

function summarize(mode: Mode, data: DraftAnalysis, lines: number[] | null): string {
  const inScope = data.lines.filter((l) => !lines || lines.includes(l.position.line_number))
  if (mode === 'analyze') {
    const n = inScope.filter((l) => l.profile).length
    return n
      ? `Analyzed ${n} line${n === 1 ? '' : 's'}. Hover a line to see its feedback.`
      : 'Nothing to analyze here. Section headers and blank lines are skipped.'
  }
  const scored = inScope.filter((l) => l.comparison)
  if (!scored.length)
    return 'No matching scaffold lines. Lines are matched by section name and position.'
  const avg = scored.reduce((sum, l) => sum + l.comparison!.line_score, 0) / scored.length
  const unmatched = inScope.filter((l) => l.profile && !l.comparison).length
  return (
    `Compared ${scored.length} line${scored.length === 1 ? '' : 's'}, average fit ${Math.round(avg * 100)}%.` +
    (unmatched ? ` ${unmatched} had no matching scaffold line.` : '')
  )
}

/** Explicit analysis runs: flush pending edits, then analyze/compare the chosen scope. */
export function useAnalysisActions() {
  const qc = useQueryClient()
  const draftId = useUI((s) => s.draftId)

  const mutation = useMutation({
    mutationFn: async ({ mode, scope, lineNumbers }: { mode: Mode; scope: Scope; lineNumbers?: number[] }): Promise<RunResult> => {
      if (draftId == null) throw new Error('Open a draft first.')
      await editorBridge.flush()
      const text = editorBridge.getText() ?? ''
      const selected = lineNumbers ?? useUI.getState().selectedLines
      const line_numbers =
        scope === 'song' ? null : scope === 'section' ? sectionLines(text, selected) : selected
      const body = { draft_id: draftId, line_numbers }
      const data = await (mode === 'analyze' ? api.analyze(body) : api.compare(body))
      return { data, summary: summarize(mode, data, line_numbers) }
    },
    onSuccess: ({ data }, { mode }) => {
      if (draftId == null) return
      qc.setQueryData(keys.analysis(draftId), data)
      const ui = useUI.getState()
      if (mode === 'compare') {
        useSettings.getState().set({ lens: 'auto' })
        const scaffold = ui.songId == null ? undefined : qc.getQueryData<SongDetail>(keys.song(ui.songId))?.drafts.find(d => d.is_scaffold)
        if (scaffold) qc.invalidateQueries({ queryKey: keys.analysis(scaffold.id) })
      }
    },
  })

  return {
    run: (mode: Mode, scope: Scope, lineNumbers?: number[]) => mutation.mutate({ mode, scope, lineNumbers }),
    pending: mutation.isPending ? mutation.variables : undefined,
    error: mutation.error as Error | null,
    summary: mutation.isSuccess ? mutation.data.summary : null,
  }
}
