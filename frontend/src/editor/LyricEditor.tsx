import { useQueryClient } from '@tanstack/react-query'
import Document from '@tiptap/extension-document'
import History from '@tiptap/extension-history'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { EditorContent, useEditor } from '@tiptap/react'
import { memo, useEffect, useLayoutEffect, useRef } from 'react'
import { api } from '../api/client'
import { currentUserId, sessionEpoch } from '../auth/session'
import { keys, useAnalysis } from '../api/hooks'
import type { Draft } from '../api/types'
import { useAnalysisActions } from '../lib/useAnalysisActions'
import { useSettings } from '../settings'
import { editorBridge, openRhymeEditor, useUI } from '../store'
import { AnalysisDecorations, analysisKey, paragraphTexts } from './analysisPlugin'

import { isIOS } from '../native/platform'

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
  const localBase = useRef(draft.content)
  const pending = useRef<string | null>(null)
  const saveFailed = useRef(false)
  const isActiveDraft = () => useUI.getState().draftId === draft.id && useUI.getState().songId === draft.song_id
  const inFlight = useRef<Promise<void> | null>(null)
  const identity = useRef({ userId: currentUserId(), epoch: sessionEpoch() })
  const ownsSession = () => identity.current.userId === currentUserId() && identity.current.epoch === sessionEpoch()

  const save = async () => {
    window.clearTimeout(timer.current)
    if (!ownsSession()) return
    if (inFlight.current) {
      await inFlight.current
      if (ownsSession() && pending.current != null && !saveFailed.current) await saveRef.current()
      return
    }
    const content = pending.current
    if (content == null) return
    pending.current = null
    saveFailed.current = false
    if (isActiveDraft()) set({ saveStatus: 'saving' })
    const operation = (async () => { try {
      const saved = await api.saveDraft(draft.id, { content, ...(isIOS ? { local_base_content: localBase.current } : {}) })
      if (!ownsSession()) return
      localBase.current = saved.content
      qc.setQueryData(keys.draft(draft.id), saved)
      if (isActiveDraft()) set({ saveStatus: pending.current == null ? 'saved' : 'dirty', savedAt: saved.updated_at })
      qc.invalidateQueries({ queryKey: ['songs'] })
      qc.invalidateQueries({ queryKey: keys.song(draft.song_id) })
      qc.invalidateQueries({ queryKey: keys.revisions(draft.id) })
    } catch {
      if (!ownsSession()) return
      pending.current ??= content
      saveFailed.current = true
      if (isActiveDraft()) set({ saveStatus: 'error' })
    } })()
    inFlight.current = operation
    await operation
    inFlight.current = null
    if (isIOS && pending.current != null && !saveFailed.current) void saveRef.current()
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
        const selection = editor.state.selection
        if (selection) set({ critiqueSelection: selection.empty ? null : { draftId: draft.id, text: editor.state.doc.textBetween(selection.from, selection.to, '\n') } })
        pending.current = paragraphTexts(editor.state.doc).join('\n')
        set({ saveStatus: 'dirty' })
        if (isIOS) { void saveRef.current(); return }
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
        set({ critiqueSelection: from === to ? null : { draftId: draft.id, text: editor.state.doc.textBetween(from, to, '\n') }, selectedLines: lines, ...(!useUI.getState().inspectorPinned
          ? { inspectedLine: lines[0] ?? useUI.getState().inspectedLine } : {}) })
      },
    },
    [draft.id],
  )

  useEffect(() => {
    if (!isIOS || !editor || editor.isDestroyed || inFlight.current || pending.current != null || localBase.current === draft.content) return
    localBase.current = draft.content
    editor.commands.setContent(textToDoc(draft.content), { emitUpdate: false })
  }, [editor, draft.content])

  // Initialize status before paint, and flush on draft switch / unmount.
  useLayoutEffect(() => {
    set({ saveStatus: 'saved', savedAt: draft.updated_at, critiqueSelection: null })
    return () => {
      window.clearTimeout(timer.current)
      void saveRef.current()
    }
  }, [draft.id])

  useEffect(() => {
    if (!editor) return
    editorBridge.getText = () => paragraphTexts(editor.state.doc).join('\n')
    editorBridge.selectLine = (line) => {
      let index = 0
      editor.state.doc.forEach((_node, offset) => {
        if (index++ === line) editor.commands.setTextSelection(offset + 1)
      })
      editor.view.dom.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    editorBridge.flush = async () => {
      // Wait for an existing save, then drain text typed while that save ran.
      do {
        await saveRef.current()
        if (!ownsSession()) return
        if (saveFailed.current) throw new Error('Your latest edits could not be saved. Please retry signing out.')
      } while (pending.current != null || inFlight.current)
    }
    return () => {
      editorBridge.getText = () => null
      editorBridge.flush = async () => {}
      editorBridge.selectLine = () => {}
    }
  }, [editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.view.dispatch(
      editor.state.tr.setMeta(analysisKey, { analysis: analysis ?? null, lens, showRhymes,
        inspectedLine: useUI.getState().toolsOpen ? useUI.getState().inspectedLine : null }),
    )
  }, [editor, analysis, lens, showRhymes])

  // Decorations mark the inspected line without re-rendering TipTap or disturbing selection.
  useEffect(() => useUI.subscribe((state, prev) => {
    if (!editor || editor.isDestroyed || (state.inspectedLine === prev.inspectedLine && state.toolsOpen === prev.toolsOpen)) return
    editor.view.dispatch(editor.state.tr.setMeta(analysisKey, {
      inspectedLine: state.toolsOpen ? state.inspectedLine : null,
    }))
  }), [editor])

  // Hover colors come from CSS :hover only. Never mutate ProseMirror's DOM here: it reads
  // attribute changes as edits and resets the selection, which broke drag-selecting text.
  const onMouseMove = (e: React.MouseEvent) => {
    if (e.buttons || useUI.getState().inspectorPinned) return
    const p = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
    // Keep the pair visible when crossing headers or blank space to reach the tools.
    if (!p || !p.textContent?.trim() || p.classList.contains('section-header')) return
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
