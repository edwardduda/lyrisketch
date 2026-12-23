import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { DraftAnalysis } from '../api/types'
import { band, gray, groupHue, RHYME_LABELS } from '../lib/format'
import { isSectionHeader, lineScore, matchLines, segments } from '../lib/lyrics'
import type { Lens } from '../settings'

export interface AnalysisMeta {
  analysis: DraftAnalysis | null
  lens: Lens
  showRhymes: boolean
  showSyllables: boolean
  showUnderlines: boolean
  inspectedLine: number | null
}

interface PluginState extends AnalysisMeta {
  decorations: DecorationSet
}

export const analysisKey = new PluginKey<PluginState>('lyricAnalysis')

export function paragraphTexts(doc: PMNode): string[] {
  const out: string[] = []
  doc.forEach((node) => out.push(node.textContent))
  return out
}

function build(doc: PMNode, meta: AnalysisMeta): DecorationSet {
  const texts = paragraphTexts(doc)
  const matches = matchLines(texts, meta.analysis)
  const decos: Decoration[] = []
  let i = 0
  doc.forEach((node, offset) => {
    const index = i++
    const text = texts[index]
    const start = offset + 1
    const match = matches[index]
    const classes = ['lyric-line']
    if (meta.inspectedLine === index) classes.push('inspected')
    const attrs: Record<string, string> = { 'data-line': String(index) }

    if (isSectionHeader(text)) classes.push('section-header')
    else if (match.status === 'stale') classes.push('stale')
    else if (match.status === 'fresh' && match.line?.profile) {
      const line = match.line
      if (meta.showSyllables) attrs['data-syllables'] = String(line.profile!.syllable_count)
      if (!meta.showUnderlines) classes.push('no-underlines')
      const ls = lineScore(line, meta.lens)
      classes.push('analyzed', ls === null ? 'not-compared' : `line-${band(ls)}`)
      if (ls === null) attrs.title = 'Not compared to scaffold'
      const segs = segments(text, line, meta.lens).filter((seg) => seg.to > seg.from)
      const rhyme = meta.showRhymes && line.rhyme?.group ? line.rhyme : null
      segs.forEach((seg, k) => {
        if (!meta.showUnderlines && !(rhyme && k === segs.length - 1)) return
        const attrs: Record<string, string> = {
          class: `seg ${seg.band === null ? 'unscored' : `band-${seg.band}`}${seg.uncertain ? ' uncertain' : ''}`,
          style: seg.score === null ? '' : `--seg-rest: ${gray(seg.score)}`,
          'data-word': String(seg.word),
        }
        if (rhyme && k === segs.length - 1) {
          // The rhyme chip is CSS generated content (::after) on the last word: layout keeps
          // it at the line end through any resize, and it is not part of the editable text,
          // so it never interferes with selecting or copying.
          attrs.class += ` rhyme-end${rhyme.overridden ? ' overridden' : ''}`
          attrs.style += `; --hue: ${groupHue(rhyme.group!)}`
          attrs['data-rhyme'] = rhyme.group!
          attrs['data-rhyme-type'] = rhyme.type ?? ''
          attrs['data-align-key'] = line.position.align_key
          attrs['aria-description'] = rhyme.type
            ? `${RHYME_LABELS[rhyme.type]} rhyme, group ${rhyme.group}`
            : `Rhyme group ${rhyme.group}`
        }
        decos.push(Decoration.inline(start + seg.from, start + seg.to, attrs))
      })
    }
    decos.push(Decoration.node(offset, offset + node.nodeSize, { class: classes.join(' '), ...attrs }))
  })
  return DecorationSet.create(doc, decos)
}

export const AnalysisDecorations = Extension.create<{ onAnalyze: () => void }>({
  name: 'analysisDecorations',

  addOptions() {
    return { onAnalyze: () => {} }
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () => {
        this.options.onAnalyze()
        return true
      },
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<PluginState>({
        key: analysisKey,
        state: {
          init: (_, state) => {
            const meta = { analysis: null, lens: 'auto' as Lens, showRhymes: true, showSyllables: true, showUnderlines: true, inspectedLine: null }
            return { ...meta, decorations: build(state.doc, meta) }
          },
          apply: (tr, prev, _old, state) => {
            const meta = tr.getMeta(analysisKey) as Partial<AnalysisMeta> | undefined
            if (!meta && !tr.docChanged) return prev
            const next = { ...prev, ...meta }
            return { ...next, decorations: build(state.doc, next) }
          },
        },
        props: {
          decorations: (state) => analysisKey.getState(state)?.decorations,
          // One lyric line per text line when copying (the default puts a blank line
          // between paragraphs).
          clipboardTextSerializer: (slice) => {
            const lines: string[] = []
            slice.content.forEach((node) => lines.push(node.textContent))
            return lines.join('\n')
          },
        },
      }),
    ]
  },
})
