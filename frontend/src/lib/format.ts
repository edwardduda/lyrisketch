// Score bands mirror backend/analysis/config.py (GOOD / FAIR).
export const GOOD = 0.8
export const FAIR = 0.55

export type Band = 'good' | 'fair' | 'poor'

export function band(score: number): Band {
  return score >= GOOD ? 'good' : score >= FAIR ? 'fair' : 'poor'
}

/** Resting underline tone: higher contrast = weaker fit, across light and dark themes. */
export function gray(score: number): string {
  const s = Math.max(0, Math.min(1, score))
  return `color-mix(in oklab, var(--seg-strong) ${Math.round((1 - s) * 100)}%, var(--seg-weak))`
}

export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return ''
  const diff = Math.max(0, now - new Date(iso).getTime())
  const min = Math.floor(diff / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d} day${d === 1 ? '' : 's'} ago`
  const w = Math.floor(d / 7)
  return `${w} week${w === 1 ? '' : 's'} ago`
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

const RHYME_HUES: Record<string, number> = {}
export function groupHue(group: string): number {
  if (!(group in RHYME_HUES)) {
    let h = 0
    for (const c of group) h = (h * 31 + c.charCodeAt(0)) % 360
    // Spread single letters evenly around the wheel.
    RHYME_HUES[group] = group.length === 1 ? ((group.charCodeAt(0) - 65) * 137.5) % 360 : h
  }
  return RHYME_HUES[group]
}

export const RHYME_LABELS: Record<string, string> = {
  identical: 'Identical',
  perfect: 'Perfect',
  slant: 'Slant',
  assonance: 'Assonance',
  consonance: 'Consonance',
  weak: 'Weak ending',
  none: 'None',
}

/** 'be-LIEV-ing' rendering from a word's syllable spans and lexical stress. */
export function stressedWord(
  text: string,
  start: number,
  syllables: { start: number; end: number; stress: number | null }[],
): string {
  if (syllables.length <= 1) return text
  return syllables
    .map((s) => {
      const chunk = text.slice(s.start - start, s.end - start)
      return s.stress === 1 || s.stress === 2 ? chunk.toUpperCase() : chunk.toLowerCase()
    })
    .join('·')
}
