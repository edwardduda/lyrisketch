export const METERS = { iambic: 'uS', trochaic: 'Su', anapestic: 'uuS', dactylic: 'Suu' } as const
export type Meter = keyof typeof METERS
export type ScansionMark = { type: 'u' | 'S'; x: number; at: number; foot: number }

// Beats from one mark to the next. Holding a stressed beat longer than an unstressed one is what
// makes da-DUM read as da-DUM in any meter; REST is the breath before the line loops.
export const STRESS_HOLD = 2.3
const REST = 3
// viewBox units: mark spacing, extra room at a foot boundary, side padding.
export const STEP = 9
export const GAP = 6
const PAD = 4

/** Mark positions and start times (0–1 of the cycle) for a line of the given meter. */
export function scansionMarks(meter: Meter, feet = 4) {
  const foot = METERS[meter]
  const pattern = [...foot.repeat(Math.max(1, feet))] as ScansionMark['type'][]
  const hold = (t: ScansionMark['type']) => (t === 'S' ? STRESS_HOLD : 1)
  const total = pattern.reduce((sum, t) => sum + hold(t), REST)
  let beat = 0
  let x = PAD
  const marks = pattern.map((type, i): ScansionMark => {
    if (i && i % foot.length === 0) x += GAP
    const mark = { type, x, at: beat / total, foot: Math.floor(i / foot.length) }
    beat += hold(type)
    x += STEP
    return mark
  })
  return { marks, width: x - STEP + PAD }
}
