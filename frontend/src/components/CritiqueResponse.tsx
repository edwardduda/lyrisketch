import type { ReactNode } from 'react'
import { parseCritique } from '../lib/critiqueMarkdown'

/*
 * Renders a critique response (light Markdown from the model) as React elements — never as HTML,
 * so model output cannot inject markup. Handles headings (#, a line that is only **bold**, or one
 * of the prompt's section titles on its own line), paragraphs, bullet and numbered lists,
 * blockquotes, horizontal rules and inline **bold**, *italic*, `code` and “quoted lyrics”.
 */

const INLINE = /(\*\*[^*]+?\*\*|__[^_]+?__|`[^`]+?`|\*[^*\s][^*]*?\*|(?<![\w])_[^_\s][^_]*?_(?![\w])|“[^”]+”|"[^"\n]{2,}")/g

function inline(text: string): ReactNode[] {
  return text.split(INLINE).filter(Boolean).map((part, i) => {
    if (/^(\*\*|__)/.test(part) && part.length > 4) return <strong key={i}>{inline(part.slice(2, -2))}</strong>
    if (part.startsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>
    if (/^[*_]/.test(part) && part.length > 2) return <em key={i}>{inline(part.slice(1, -1))}</em>
    if (/^[“"]/.test(part) && part.length > 2) return <q key={i} className="lyric-quote">{part.slice(1, -1)}</q>
    return part
  })
}

export function CritiqueResponse({ text }: { text: string }) {
  return <div className="critique-response">
    {parseCritique(text).map((b, i) => {
      switch (b.kind) {
        case 'heading': return <h4 key={i}>{inline(b.text)}</h4>
        case 'para': return <p key={i}>{inline(b.text)}</p>
        case 'quote': return <blockquote key={i}>{b.text.split('\n').map((l, j) => <span key={j}>{inline(l)}</span>)}</blockquote>
        case 'rule': return <hr key={i} />
        case 'list': {
          const items = b.items.map((it, j) => <li key={j}>{inline(it)}</li>)
          return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
        }
      }
    })}
  </div>
}
