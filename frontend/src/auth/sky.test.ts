import { describe, expect, test } from 'vitest'
import { daylight, skyStyle } from './sky'

describe('authentication sky', () => {
  test('day length follows the season in each hemisphere', () => {
    const length = (month: number, zone: string) => {
      const { rise, set } = daylight(new Date(2026, month, 21), zone)
      return set - rise
    }
    expect(length(5, 'America/New_York')).toBeGreaterThan(14)
    expect(length(11, 'America/New_York')).toBeLessThan(10)
    expect(length(5, 'Australia/Sydney')).toBeLessThan(length(11, 'Australia/Sydney'))
    expect(length(5, 'Europe/Oslo')).toBeLessThanOrEqual(18)
  })

  test('unknown zones follow the local clock, with six palettes and a smooth midnight', () => {
    const at = (hour: number, minute = 0) => skyStyle(new Date(2026, 0, 1, hour, minute), 'Unknown')
    expect(new Set([0, 5, 6, 12, 18, 19].map(h => JSON.stringify(at(h)))).size).toBe(6)
    expect(at(23, 59)).toEqual(at(0))
    expect(at(5, 30)).not.toEqual(at(5, 31))
    expect(at(5, 30)).not.toEqual(at(6))
  })
})
