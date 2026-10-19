import { useQueryClient } from '@tanstack/react-query'
import Document from '@tiptap/extension-document'
import History from '@tiptap/extension-history'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { EditorContent, useEditor } from '@tiptap/react'
import { memo, useEffect, useLayoutEffect, useRef } from 'react'
import { api } from '../api/client'
import { keys, useAnalysis } from '../api/hooks'
import type { Draft } from '../api/types'
import { useAnalysisActions } from '../lib/useAnalysisActions'
import { useSettings } from '../settings'
import { editorBridge, openRhymeEditor, useUI } from '../store'
import { AnalysisDecorations, analysisKey, paragraphTexts } from './analysisPlugin'

const SAVE_DELAY = 700

function textToDoc(text: string) {
  return {
    type: 'doc',
    content: text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  }
}

/**
 * Memoized: every render makes TipTap call view.updateState(), which resets the browser
 * selection, so this should re-render only when its own inputs change.
 */
export const LyricEditor = memo(function LyricEditor({ draft }: { draft: Draft }) {
  const qc = useQueryClient()
  const set = useUI((s) => s.set)
  const lens = useSettings((s) => s.lens)
  const showRhymes = useSettings((s) => s.showRhymes)
  const { data: analysis } = useAnalysis(draft.id)
  const { run } = useAnalysisActions()
  const runRef = useRef(run)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<string | null>(null)

  const save = async () => {
    window.clearTimeout(timer.current)
    const content = pending.current
    if (content == null) return
    pending.current = null
    set({ saveStatus: 'saving' })
    try {
      const saved = await api.saveDraft(draft.id, { content })
      qc.setQueryData(keys.draft(draft.id), saved)
      set({ saveStatus: pending.current == null ? 'saved' : 'dirty', savedAt: saved.updated_at })
      qc.invalidateQueries({ queryKey: ['songs'] })
      qc.invalidateQueries({ queryKey: keys.song(draft.song_id) })
      qc.invalidateQueries({ queryKey: keys.revisions(draft.id) })
    } catch {
      pending.current ??= content
      set({ saveStatus: 'error' })
    }
  }
  const saveRef = useRef(save)
  useLayoutEffect(() => {
    runRef.current = run
    saveRef.current = save
  })

  const editor = useEditor(
    {
      extensions: [
        Document,
        Paragraph,
        Text,
        History,
        AnalysisDecorations.configure({ onAnalyze: () => runRef.current('analyze', 'selection') }),
      ],
      content: textToDoc(draft.content),
      editorProps: { attributes: { class: 'lyric-doc', spellcheck: 'false' } },
      onUpdate: ({ editor }) => {
        pending.current = paragraphTexts(editor.state.doc).join('\n')
        set({ saveStatus: 'dirty' })
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => saveRef.current(), SAVE_DELAY)
      },
      onSelectionUpdate: ({ editor }) => {
        const { from, to } = editor.state.selection
        const lines: number[] = []
        let i = 0
        editor.state.doc.forEach((node, offset) => {
          if (offset + node.nodeSize > from && offset <= to) lines.push(i)
          i++
        })
        set({ selectedLines: lines, inspectedLine: lines[0] ?? useUI.getState().inspectedLine })
      },
    },
    [draft.id],
  )

  // Flush on draft switch / unmount so nothing typed is lost.
  useEffect(() => {
    set({ saveStatus: 'saved', savedAt: draft.updated_at })
    return () => {
      saveRef.current()
    }
  }, [draft.id])

  useEffect(() => {
    if (!editor) return
    editorBridge.getText = () => paragraphTexts(editor.state.doc).join('\n')
    editorBridge.flush = () => saveRef.current()
    return () => {
      editorBridge.getText = () => null
      editorBridge.flush = async () => {}
    }
  }, [editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.view.dispatch(
      editor.state.tr.setMeta(analysisKey, { analysis: analysis ?? null, lens, showRhymes }),
    )
  }, [editor, analysis, lens, showRhymes])

  // Hover colors come from CSS :hover only. Never mutate ProseMirror's DOM here: it reads
  // attribute changes as edits and resets the selection, which broke drag-selecting text.
  const onMouseMove = (e: React.MouseEvent) => {
    if (e.buttons) return // selecting text; leave the inspector alone
    const p = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
    // Only an analyzed (or stale) line replaces the inspected one; leaving the lyrics, or
    // crossing headers and blank lines on the way to the Tools panel, keeps it in place.
    if (!p || !(p.classList.contains('analyzed') || p.classList.contains('stale'))) return
    const line = Number(p.dataset.line)
    if (useUI.getState().inspectedLine !== line) set({ inspectedLine: line })
  }

  // The chip is the ::after of the line's last word, so a click on it targets that word's
  // span; it counts as a chip click only when it lands past the end of the word.
  const onChipClick = (e: React.MouseEvent) => {
    const seg = (e.target as HTMLElement).closest<HTMLElement>('.seg.rhyme-end')
    if (!seg || !editor?.state.selection.empty) return
    const rect = seg.getBoundingClientRect()
    if (e.clientX <= rect.right + 4) return
    openRhymeEditor(seg.dataset.alignKey!, seg.dataset.rhyme ?? null, seg.dataset.rhymeType, {
      x: rect.right + 34,
      y: rect.bottom,
    })
  }

  return (
    <div
      className={`editor-wrap lens-${lens}`}
      onMouseMove={onMouseMove}
      onClick={onChipClick}
    >
      <EditorContent editor={editor} />
    </div>
  )
})
