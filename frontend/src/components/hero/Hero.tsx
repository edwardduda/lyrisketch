import { useId } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { LyricSheet } from './LyricSheet'
import './hero.css'

type Props = ComponentProps<typeof LyricSheet> & {
  headline?: string
  subhead?: string
  ctaLabel?: string
  ctaHref?: string
  secondaryLabel?: string
  secondaryHref?: string
}

// Staff lines behind the hero. Each stave is a repeating pattern with a bar line, so the slow
// horizontal drift is visible; the drift distance equals the pattern width, which keeps the loop seamless.
const STAVES = [{ top: '12%', speed: 70 }, { top: '58%', speed: 95 }, { top: '86%', speed: 80 }]

function Staff({ top, speed }: { top: string; speed: number }) {
  const id = useId()
  return (
    <svg className="hero-staff" style={{ top, animationDuration: `${speed}s` }} aria-hidden="true" focusable="false">
      <defs>
        <pattern id={id} width="360" height="37" patternUnits="userSpaceOnUse">
          {[0.5, 9.5, 18.5, 27.5, 36.5].map(y => <line key={y} x1="0" x2="360" y1={y} y2={y} />)}
          <line x1="0.5" x2="0.5" y1="0.5" y2="36.5" />
        </pattern>
      </defs>
      <rect width="100%" height="37" fill={`url(#${id})`} />
    </svg>
  )
}

export function Staves() {
  return <div className="hero-staves">{STAVES.map(s => <Staff key={s.top} {...s} />)}</div>
}

const HERO_COPY = {
  headline: 'Write the song. See the structure.',
  subhead: 'Discover unexpected slant rhymes, get line-by-line critiques, and see where the stresses fall.',
}

/** Headline, subhead and optional actions; shared by the standalone hero and the sign-in page. */
export function HeroCopy({ headline = HERO_COPY.headline, subhead = HERO_COPY.subhead, children }: { headline?: string; subhead?: string; children?: ReactNode }) {
  return (
    <div className="hero-copy">
      <h1 className="hero-title">{headline}</h1>
      <p className="hero-sub">{subhead}</p>
      {children && <div className="hero-actions">{children}</div>}
    </div>
  )
}

export function Hero({
  headline,
  subhead,
  ctaLabel = 'Start writing',
  ctaHref = '/signup',
  secondaryLabel = 'See how it works',
  secondaryHref = '#how-it-works',
  ...sheet
}: Props) {
  return (
    <section className="hero">
      <Staves />
      <div className="hero-inner">
        <HeroCopy headline={headline} subhead={subhead}>
          <a className="hero-cta" href={ctaHref}>{ctaLabel}</a>
          <a className="hero-link" href={secondaryHref}>{secondaryLabel}</a>
        </HeroCopy>
        <div className="hero-desk">
          <LyricSheet {...sheet} />
        </div>
      </div>
    </section>
  )
}
