import type { CSSProperties } from 'react'
import cities from './zoneCities.json'

// Representative coordinates rounded to 0.1° from IANA tzdb zone.tab (public
// domain), plus common legacy Intl names. No device location is needed.
const coordinates: Record<string, number[]> = cities
const radians = Math.PI / 180

export function daylight(date: Date, zone: string) {
  if (!Object.hasOwn(coordinates, zone)) return { rise: 6, set: 18 }
  const [latitude, longitude] = coordinates[zone]
  const year = date.getFullYear()
  const day = (Date.UTC(year, date.getMonth(), date.getDate()) - Date.UTC(year, 0, 0)) / 86400000
  const declination = 23.44 * radians * Math.sin(2 * Math.PI * (day - 81) / 365.25)
  // Bound very long and polar days so all six colors still occur.
  const cosine = -Math.tan(latitude * radians) * Math.tan(declination)
  const hours = Math.acos(Math.max(-1, Math.min(1, cosine))) / (15 * radians)
  const halfDay = Math.max(3, Math.min(9, hours))
  const offset = new Date(year, date.getMonth(), date.getDate(), 12).getTimezoneOffset()
  const noon = 12 - longitude / 15 - offset / 60
  return { rise: noon - halfDay, set: noon + halfDay }
}

// Upper sky, middle, horizon, action ink. Keep the upper tones deep enough for white copy.
const palettes = {
  night:   ['#0d1433', '#283661', '#706b9e', '#30396c'],
  dawn:    ['#494975', '#886e9d', '#f5bbc1', '#56406d'],
  sunrise: ['#715478', '#cf847f', '#ffdf9e', '#783d42'],
  day:     ['#265c8f', '#69afdf', '#fff1cb', '#184e78'],
  sunset:  ['#65416b', '#d86d66', '#ffc38d', '#803545'],
  dusk:    ['#353264', '#7167ac', '#ee9eac', '#473878'],
}

export function skyStyle(date: Date, zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const { rise, set } = daylight(date, zone)
  const { night, dawn, sunrise, day, sunset, dusk } = palettes
  const stops: [number, string[]][] = [
    [rise - 2, night], [rise - 1, dawn], [rise, sunrise], [rise + 2, day],
    [set - 2, day], [set, sunset], [set + 1, dusk], [set + 2, night],
  ]
  // Wrap relative to dawn, including zones where daylight crosses midnight.
  const start = stops[0][0]
  const hour = start + (date.getHours() + date.getMinutes() / 60 - start + 48) % 24
  const next = stops.findIndex(([time]) => time > hour)
  let colors = night
  if (next > 0) {
    const [from, a] = stops[next - 1]
    const [to, b] = stops[next]
    const weight = ((hour - from) / (to - from) * 100).toFixed(2)
    colors = a.map((color, i) => color === b[i] ? color : `color-mix(in srgb, ${color}, ${b[i]} ${weight}%)`)
  }
  return {
    '--sky-top': colors[0], '--sky-middle': colors[1],
    '--sky-glow': colors[2], '--sky-ink': colors[3],
  } as CSSProperties
}
