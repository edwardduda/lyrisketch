import { useMutation, useQueryClient } from '@tanstack/react-query'
import { sessionEpoch } from '../auth/session'
import { api } from '../api/client'
import { keys } from '../api/hooks'
import type { DraftAnalysis, SongDetail } from '../api/types'
import { useSettings } from '../settings'
import { editorBridge, useUI } from '../store'
import { sectionLines } from './lyrics'

export type Scope = 'selection' | 'section' | 'song'
export type Mode = 'analyze' | 'compare'

interface RunInput {
  mode: Mode
  scope: Scope
  draftId: number | null
  songId: number | null
  epoch: number
  flush: () => Promise<void>
  line_numbers: number[] | null
}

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
    mutationFn: async ({ mode, draftId: target, epoch, line_numbers, flush }: RunInput): Promise<RunResult> => {
      if (target == null) throw new Error('Open a draft first.')
      await flush()
      if (epoch !== sessionEpoch()) throw new Error('Workspace changed.')
      const body = { draft_id: target, line_numbers }
      const data = await (mode === 'analyze' ? api.analyze(body) : api.compare(body))
      return { data, summary: summarize(mode, data, line_numbers) }
    },
    onSuccess: ({ data }, { mode, draftId: target, songId, epoch }) => {
      if (target == null || epoch !== sessionEpoch()) return
      qc.setQueryData(keys.analysis(target), data)
      const ui = useUI.getState()
      if (mode === 'compare') {
        if (ui.draftId === target && ui.songId === songId) useSettings.getState().set({ lens: 'auto' })
        const scaffold = songId == null ? undefined : qc.getQueryData<SongDetail>(keys.song(songId))?.drafts.find(d => d.is_scaffold)
        if (scaffold) qc.invalidateQueries({ queryKey: keys.analysis(scaffold.id) })
      }
    },
  })

  const current = mutation.variables?.draftId === draftId && mutation.variables?.epoch === sessionEpoch()
  return {
    run: (mode: Mode, scope: Scope, lineNumbers?: number[]) => {
      const ui = useUI.getState()
      const selected = lineNumbers ?? ui.selectedLines
      const text = editorBridge.getText() ?? ''
      mutation.mutate({ mode, scope, draftId: ui.draftId, songId: ui.songId, epoch: sessionEpoch(), flush: editorBridge.flush,
        line_numbers: scope === 'song' ? null : scope === 'section' ? sectionLines(text, selected) : selected })
    },
    pending: current && mutation.isPending ? mutation.variables : undefined,
    error: current ? mutation.error as Error | null : null,
    summary: current && mutation.isSuccess ? mutation.data.summary : null,
  }
}
