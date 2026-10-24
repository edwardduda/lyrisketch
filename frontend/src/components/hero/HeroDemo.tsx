// Dev-only demo for the homepage hero, mounted by /hero-demo.html.
import { gsap } from 'gsap'
import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { Hero } from './Hero'
import { LAYERS } from './timeline'

const bar: CSSProperties = {
  position: 'fixed', left: 12, right: 12, bottom: 12, zIndex: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px',
  padding: '10px 14px', borderRadius: 10, background: 'rgb(20 35 43 / 0.92)', color: '#f5f1e8', font: '12px/1.3 ui-monospace, Menlo, monospace',
}
const btn: CSSProperties = { padding: '4px 10px', borderRadius: 6, border: '1px solid rgb(245 241 232 / 0.3)', background: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer' }

export function HeroDemo() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'light')
  const [reduced, setReduced] = useState<boolean | undefined>(undefined)
  const [tl, setTl] = useState<gsap.core.Timeline | null>(null)
  const [time, setTime] = useState(0)

  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    // Also reachable from the console, e.g. heroTl.seek('inspect').
    Object.assign(window, { heroTl: tl })
    if (!tl) return
    const tick = () => setTime(tl.time())
    gsap.ticker.add(tick)
    return () => gsap.ticker.remove(tick)
  }, [tl])

  const duration = tl?.duration() ?? 1
  return (
    <>
      <Hero reducedMotion={reduced} onTimeline={setTl} />
      <div style={{ height: '120vh', display: 'grid', placeItems: 'center', font: '13px ui-monospace, Menlo, monospace', opacity: 0.5 }}>
        Scroll back up: the animation waits until the hero is in view and pauses while it is off screen.
      </div>
      <div style={bar}>
        <button style={btn} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>Theme: {theme}</button>
        <button style={btn} onClick={() => setReduced(reduced ? undefined : true)}>Reduced motion: {reduced ? 'on' : 'system'}</button>
        <button style={btn} disabled={!tl} onClick={() => tl?.play()}>Play</button>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 260px' }}>
          <span style={{ minWidth: 44 }}>{time.toFixed(2)}s</span>
          <span style={{ position: 'relative', flex: 1, paddingTop: 14 }}>
            {tl && LAYERS.map(l => (
              <span key={l} style={{ position: 'absolute', top: 0, left: `${(tl.labels[l] / duration) * 100}%`, fontSize: 10, opacity: 0.7 }}>{l}</span>
            ))}
            <input
              type="range" min={0} max={duration} step={0.01} value={time} disabled={!tl} aria-label="Scrub timeline" style={{ width: '100%' }}
              onChange={e => { tl?.pause(); tl?.time(Number(e.target.value)) }}
            />
          </span>
        </label>
      </div>
    </>
  )
}
