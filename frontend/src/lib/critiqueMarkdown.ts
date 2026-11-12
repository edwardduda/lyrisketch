/* Parses a critique response (light Markdown from the model) into blocks; CritiqueResponse renders them. */

export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'rule' }

const SECTIONS = /^(what i['’]m hearing|what to hold onto|where we could explore|one next move)[:.]?$/i
const heading = (line: string) => {
  const t = line.trim()
  const hash = /^#{1,6}\s+(.+?)\s*#*$/.exec(t)
  if (hash) return hash[1].replace(/^\*\*(.+)\*\*$/, '$1')
  const bold = /^\*\*([^*]+?)\*\*:?$/.exec(t) ?? /^__([^_]+?)__:?$/.exec(t)
  if (bold) return bold[1].replace(/:$/, '')
  if (SECTIONS.test(t)) return t.replace(/[:.]$/, '')
  return null
}
const bullet = /^\s*[-*•]\s+(.*)$/
const numbered = /^\s*\d+[.)]\s+(.*)$/

export function parseCritique(source: string): Block[] {
  const blocks: Block[] = []
  let para: string[] = []
  const flush = () => { if (para.length) blocks.push({ kind: 'para', text: para.join(' ') }); para = [] }
  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    const last = blocks[blocks.length - 1]
    if (!line.trim()) { flush(); continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); blocks.push({ kind: 'rule' }); continue }
    const h = heading(line)
    if (h) { flush(); blocks.push({ kind: 'heading', text: h }); continue }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      if (last?.kind === 'quote') last.text += '\n' + quote[1]
      else blocks.push({ kind: 'quote', text: quote[1] })
      continue
    }
    const item = bullet.exec(line) ?? numbered.exec(line)
    if (item) {
      flush()
      const ordered = !bullet.test(line)
      if (last?.kind === 'list' && last.ordered === ordered && !para.length) last.items.push(item[1])
      else blocks.push({ kind: 'list', ordered, items: [item[1]] })
      continue
    }
    // An indented line right after a list item continues that item.
    if (!para.length && last?.kind === 'list' && /^\s{2,}/.test(raw)) { last.items[last.items.length - 1] += ' ' + line.trim(); continue }
    para.push(line.trim())
  }
  flush()
  return blocks
}
