/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildThemeTokens,
  extractPalette,
  hexToRgb,
  lchToHex,
  suggestAccent,
  suggestMode,
  type Swatch,
  type ThemeMode,
} from './palette'

/** RGBA pixels: each [hex, count] repeated `count` times. */
function image(parts: [string, number][], alpha = 255): Uint8ClampedArray {
  const out: number[] = []
  for (const [hex, n] of parts) {
    const [r, g, b] = hexToRgb(hex)
    for (let i = 0; i < n; i++) out.push(r, g, b, alpha)
  }
  return new Uint8ClampedArray(out)
}

const luminance = (hex: string) => {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const channelDistance = (a: string, b: string) =>
  Math.max(...hexToRgb(a).map((v, i) => Math.abs(v - hexToRgb(b)[i])))

describe('extractPalette', () => {
  it('finds the dominant colors and their shares, most common first', () => {
    const palette = extractPalette(image([['#d03030', 700], ['#2040c0', 300]]), 6)
    expect(palette).toHaveLength(2)
    expect(channelDistance(palette[0].hex, '#d03030')).toBeLessThanOrEqual(2)
    expect(channelDistance(palette[1].hex, '#2040c0')).toBeLessThanOrEqual(2)
    expect(palette[0].weight).toBeCloseTo(0.7)
    expect(palette[1].weight).toBeCloseTo(0.3)
  })

  it('gives a small vivid detail its own swatch instead of more shades of the background', () => {
    const palette = extractPalette(
      image([
        ['#e8e4dc', 500],
        ['#e2ded6', 400],
        ['#dcd8d0', 300],
        ['#ff7a00', 40],
      ]),
      2,
    )
    expect(palette.some((s) => channelDistance(s.hex, '#ff7a00') < 12)).toBe(true)
  })

  it('ignores transparent pixels and is deterministic', () => {
    expect(extractPalette(image([['#ff0000', 50]], 0))).toEqual([])
    const px = image([['#123456', 40], ['#abcdef', 60], ['#f0a000', 25]])
    expect(extractPalette(px)).toEqual(extractPalette(px))
  })
})

describe('lchToHex', () => {
  it('maps out-of-gamut colors into sRGB instead of clipping hue', () => {
    expect(lchToHex(0.7, 0.4, 30)).toMatch(/^#[0-9a-f]{6}$/)
    expect(lchToHex(0.5, 0, 0)).toBe('#636363')
  })
})

describe('theme building', () => {
  const sunset: Swatch[] = [
    { hex: '#f6c49a', weight: 0.45 },
    { hex: '#e2603b', weight: 0.25 },
    { hex: '#5a2e4f', weight: 0.2 },
    { hex: '#2b1a2e', weight: 0.1 },
  ]
  const night: Swatch[] = [
    { hex: '#0b1426', weight: 0.6 },
    { hex: '#1f3a5f', weight: 0.3 },
    { hex: '#f2d06b', weight: 0.1 },
  ]
  const gray: Swatch[] = [{ hex: '#808080', weight: 1 }]

  it('suggests a base from the image brightness and a vivid accent', () => {
    expect(suggestMode(sunset)).toBe('light')
    expect(suggestMode(night)).toBe('dark')
    expect(sunset[suggestAccent(sunset)].hex).toBe('#e2603b')
    expect(night[suggestAccent(night)].hex).toBe('#f2d06b')
  })

  it('defines every token the built-in themes do', () => {
    const css = readFileSync(new URL('../themes.css', import.meta.url), 'utf8')
    const block = css.slice(css.indexOf(":root[data-theme='dark']"))
    const names = [...block.slice(0, block.indexOf('}')).matchAll(/(--[\w-]+):/g)].map((m) => m[1])
    expect(names.length).toBeGreaterThanOrEqual(30)
    for (const mode of ['light', 'dark'] as ThemeMode[]) {
      const tokens = buildThemeTokens(sunset, mode)
      for (const name of names) expect(tokens, `${mode} ${name}`).toHaveProperty(name)
      expect(tokens['color-scheme']).toBe(mode)
    }
  })

  it('keeps text and accents readable whatever the image', () => {
    for (const palette of [sunset, night, gray]) {
      for (const mode of ['light', 'dark'] as ThemeMode[]) {
        for (let accent = 0; accent < palette.length; accent++) {
          const t = buildThemeTokens(palette, mode, accent)
          expect(contrast(t['--text'], t['--canvas'])).toBeGreaterThan(7)
          expect(contrast(t['--sidebar-fg'], t['--sidebar-bg'])).toBeGreaterThan(7)
          expect(contrast(t['--accent-fg'], t['--accent'])).toBeGreaterThan(4.5)
          expect(contrast(t['--accent'], t['--canvas'])).toBeGreaterThan(3)
        }
      }
    }
  })
})
