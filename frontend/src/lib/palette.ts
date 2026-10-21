/*
 * Image → palette → theme.
 *
 * extractPalette() clusters an image's pixels in OKLab (perceptually even, so clusters match
 * what people see as "the colors in the picture"). buildThemeTokens() then maps a palette onto
 * every token themes.css defines. Hue and chroma come from the image; lightness comes from
 * fixed per-mode ramps modelled on the built-in light/dark themes, so text stays readable
 * whatever the photo looks like.
 */

export type ThemeMode = 'light' | 'dark'

/** CSS custom properties (plus `color-scheme`) to set on <html>. */
export type ThemeTokens = Record<string, string>

export interface Swatch {
  hex: string
  /** Share of the image's opaque pixels, 0–1. */
  weight: number
}

type Lab = [number, number, number]
interface Lch {
  l: number
  c: number
  h: number
}

// ---------- color math ----------

const toLinear = (v: number) => {
  const c = v / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

export function rgbToOklab(r: number, g: number, b: number): Lab {
  const lr = toLinear(r)
  const lg = toLinear(g)
  const lb = toLinear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** OKLab → sRGB channels in 0–1 (unclamped; out of range means out of gamut). */
function oklabToSrgb([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

const toLch = ([l, a, b]: Lab): Lch => ({
  l,
  c: Math.hypot(a, b),
  h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
})

const fromLch = ({ l, c, h }: Lch): Lab => {
  const rad = (h * Math.PI) / 180
  return [l, c * Math.cos(rad), c * Math.sin(rad)]
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const hexToLch = (hex: string) => toLch(rgbToOklab(...hexToRgb(hex)))

const channelHex = (v: number) =>
  Math.round(Math.min(1, Math.max(0, v)) * 255)
    .toString(16)
    .padStart(2, '0')

/** OKLCH → hex, reducing chroma (keeping lightness and hue) until it fits in sRGB. */
export function lchToHex(l: number, c: number, h: number): string {
  const L = Math.min(1, Math.max(0, l))
  const fits = (chroma: number) =>
    oklabToSrgb(fromLch({ l: L, c: chroma, h })).every((v) => v >= -1e-4 && v <= 1 + 1e-4)
  let chroma = Math.max(0, c)
  if (!fits(chroma)) {
    let lo = 0
    let hi = chroma
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2
      if (fits(mid)) lo = mid
      else hi = mid
    }
    chroma = lo
  }
  const [r, g, b] = oklabToSrgb(fromLch({ l: L, c: chroma, h }))
  return `#${channelHex(r)}${channelHex(g)}${channelHex(b)}`
}

const dist2 = (p: Lab, q: Lab) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2

// ---------- palette extraction ----------

/**
 * Dominant colors of an image, most common first.
 *
 * `pixels` is RGBA (e.g. ImageData.data). Pixels are first binned to coarse OKLab cells,
 * then the bins are clustered with weighted k-means. Seeding is deterministic (the same
 * image always yields the same palette) and favors colors that are both common and
 * distinct, so a small vivid detail can still win a slot over shades of the background.
 */
export function extractPalette(pixels: ArrayLike<number>, count = 6): Swatch[] {
  const bins = new Map<string, { lab: Lab; n: number }>()
  let total = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue
    const lab = rgbToOklab(pixels[i], pixels[i + 1], pixels[i + 2])
    const key = `${Math.round(lab[0] / 0.04)},${Math.round(lab[1] / 0.02)},${Math.round(lab[2] / 0.02)}`
    const bin = bins.get(key)
    if (bin) {
      bin.lab[0] += lab[0]
      bin.lab[1] += lab[1]
      bin.lab[2] += lab[2]
      bin.n++
    } else bins.set(key, { lab: [...lab], n: 1 })
    total++
  }
  if (total === 0) return []
  const points = [...bins.values()].map(({ lab, n }) => ({
    lab: [lab[0] / n, lab[1] / n, lab[2] / n] as Lab,
    n,
  }))

  // Seed: the most populous bin, then repeatedly whichever bin best combines population with
  // distance from every seed so far (a deterministic k-means++).
  const k = Math.min(count, points.length)
  const seeds: Lab[] = [points.reduce((a, b) => (b.n > a.n ? b : a)).lab]
  while (seeds.length < k) {
    let best = points[0]
    let bestScore = -1
    for (const p of points) {
      const score = Math.sqrt(p.n) * Math.min(...seeds.map((s) => dist2(p.lab, s)))
      if (score > bestScore) {
        bestScore = score
        best = p
      }
    }
    if (bestScore <= 0) break
    seeds.push(best.lab)
  }

  let centers = seeds
  let assign = new Array<number>(points.length).fill(0)
  for (let iter = 0; iter < 24; iter++) {
    const next = points.map((p) => {
      let bi = 0
      for (let j = 1; j < centers.length; j++) if (dist2(p.lab, centers[j]) < dist2(p.lab, centers[bi])) bi = j
      return bi
    })
    const sums = centers.map(() => [0, 0, 0, 0])
    points.forEach((p, i) => {
      const s = sums[next[i]]
      s[0] += p.lab[0] * p.n
      s[1] += p.lab[1] * p.n
      s[2] += p.lab[2] * p.n
      s[3] += p.n
    })
    const moved = sums.map((s, j) => (s[3] ? ([s[0] / s[3], s[1] / s[3], s[2] / s[3]] as Lab) : centers[j]))
    const settled = next.every((a, i) => a === assign[i]) && iter > 0
    centers = moved
    assign = next
    if (settled) break
  }

  const weights = centers.map(() => 0)
  points.forEach((p, i) => (weights[assign[i]] += p.n))
  return centers
    .map((lab, j) => {
      const { l, c, h } = toLch(lab)
      return { hex: lchToHex(l, c, h), weight: weights[j] / total }
    })
    .filter((s) => s.weight > 0)
    .sort((a, b) => b.weight - a.weight)
}

// ---------- palette → theme ----------

/** Dark images make dark themes. */
export function suggestMode(palette: Swatch[]): ThemeMode {
  const l = palette.reduce((sum, s) => sum + hexToLch(s.hex).l * s.weight, 0)
  return l < 0.55 ? 'dark' : 'light'
}

/** Index of the swatch that makes the best accent: vivid, and present enough to matter. */
export function suggestAccent(palette: Swatch[]): number {
  let best = 0
  let bestScore = -1
  palette.forEach((s, i) => {
    const score = hexToLch(s.hex).c * (0.35 + Math.sqrt(s.weight))
    if (score > bestScore) {
      bestScore = score
      best = i
    }
  })
  return best
}

// Surface lightness per mode, modelled on the built-in light and dark themes.
const RAMP: Record<ThemeMode, Record<string, number>> = {
  light: {
    '--app-bg': 0.92,
    '--main-bg': 0.955,
    '--canvas': 0.985,
    '--panel': 0.966,
    '--tool-bg': 0.932,
    '--tool-hover': 0.905,
    '--border': 0.892,
    '--border-strong': 0.82,
    '--text': 0.26,
    '--muted': 0.6,
    '--faint': 0.74,
    '--seg-strong': 0.3,
    '--seg-weak': 0.885,
    '--stale': 0.815,
  },
  dark: {
    '--app-bg': 0.188,
    '--main-bg': 0.218,
    '--canvas': 0.247,
    '--panel': 0.238,
    '--tool-bg': 0.279,
    '--tool-hover': 0.315,
    '--border': 0.33,
    '--border-strong': 0.422,
    '--text': 0.931,
    '--muted': 0.689,
    '--faint': 0.552,
    '--seg-strong': 0.939,
    '--seg-weak': 0.373,
    '--stale': 0.432,
  },
}

const SIDEBAR: Record<ThemeMode, Record<string, number>> = {
  light: { '--sidebar-bg': 0.275, '--sidebar-hover': 0.318, '--sidebar-active': 0.387, '--sidebar-line': 0.363 },
  dark: { '--sidebar-bg': 0.19, '--sidebar-hover': 0.253, '--sidebar-active': 0.308, '--sidebar-line': 0.285 },
}

const FIXED: Record<ThemeMode, ThemeTokens> = {
  light: {
    '--good': '#3e9b5c',
    '--fair': '#d1a21f',
    '--poor': '#cf4f3c',
    '--chip-fg-l': '0.5',
    '--chip-bg-l': '0.94',
    '--chip-c': '0.11',
    '--chip-bg-c': '0.035',
    'color-scheme': 'light',
  },
  dark: {
    '--good': '#58b877',
    '--fair': '#e2b843',
    '--poor': '#e2685a',
    '--chip-fg-l': '0.82',
    '--chip-bg-l': '0.32',
    '--chip-c': '0.1',
    '--chip-bg-c': '0.05',
    'color-scheme': 'dark',
  },
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * A full token set for themes.css from a palette.
 *
 * Neutrals are tinted with the image's dominant color, the sidebar with its most vivid
 * non-accent color, and the accent (`accentIndex`, default suggestAccent()) is pushed to a
 * lightness that reads on the canvas.
 */
export function buildThemeTokens(palette: Swatch[], mode: ThemeMode, accentIndex?: number): ThemeTokens {
  const colors = palette.map((s) => ({ ...hexToLch(s.hex), weight: s.weight }))
  if (colors.length === 0) colors.push({ l: 0.5, c: 0, h: 200, weight: 1 })
  const ai = clamp(accentIndex ?? suggestAccent(palette), 0, colors.length - 1)
  const accent = colors[ai]

  // Neutral tint: the dominant color with noticeable chroma, else the dominant color.
  const base = colors.find((c) => c.c > 0.02) ?? colors[0]
  const neutralC = clamp(base.c * 0.3, 0.004, 0.022)

  // Sidebar: the most vivid remaining color, so the frame and the accent differ when they can.
  const others = colors.filter((_, i) => i !== ai)
  const side = others.length ? others.reduce((a, b) => (b.c * Math.sqrt(b.weight) > a.c * Math.sqrt(a.weight) ? b : a)) : accent
  const sideC = clamp(side.c * 0.5, 0.008, mode === 'light' ? 0.06 : 0.04)

  const tokens: ThemeTokens = { ...FIXED[mode] }
  for (const [name, l] of Object.entries(RAMP[mode])) {
    // Text-like tokens carry a little less tint than surfaces.
    const c = name === '--text' || name === '--seg-strong' ? neutralC * 0.8 : neutralC
    tokens[name] = lchToHex(l, c, base.h)
  }
  for (const [name, l] of Object.entries(SIDEBAR[mode])) tokens[name] = lchToHex(l, sideC, side.h)
  tokens['--sidebar-fg'] = lchToHex(0.95, Math.min(sideC, 0.012), side.h)
  tokens['--sidebar-muted'] = lchToHex(mode === 'light' ? 0.72 : 0.67, sideC * 0.6, side.h)

  // Accent with enough contrast against the canvas; chroma stays the image's (within gamut).
  const accentC = Math.max(Math.min(accent.c, 0.2), 0.035)
  if (mode === 'light') {
    tokens['--accent'] = lchToHex(clamp(accent.l, 0.38, 0.55), accentC, accent.h)
    tokens['--accent-fg'] = lchToHex(0.975, 0.008, accent.h)
  } else {
    tokens['--accent'] = lchToHex(clamp(accent.l, 0.74, 0.87), accentC, accent.h)
    tokens['--accent-fg'] = lchToHex(0.2, 0.03, accent.h)
  }

  const [r, g, b] = hexToRgb(tokens['--sidebar-bg'])
  tokens['--shadow'] = mode === 'light' ? `rgb(${r} ${g} ${b} / 0.16)` : 'rgb(0 0 0 / 0.45)'
  return tokens
}

/** Canvas, frame and accent: the three colors a theme card previews. */
export function themeSwatch(tokens: ThemeTokens): [string, string, string] {
  return [tokens['--canvas'], tokens['--sidebar-bg'], tokens['--accent']]
}

/**
 * Decode an image file. Returns its pixels downscaled so the longest side is `max` (plenty for
 * clustering), plus a small JPEG data URL for showing the image.
 */
export async function readImage(file: Blob, max = 128): Promise<{ pixels: Uint8ClampedArray; preview: string }> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const draw = (size: number) => {
      const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('Canvas is unavailable')
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      return { canvas, ctx }
    }
    const { canvas, ctx } = draw(max)
    return {
      pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
      preview: draw(480).canvas.toDataURL('image/jpeg', 0.85),
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
