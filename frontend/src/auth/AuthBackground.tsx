import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { skyStyle } from './sky'

export function AuthBackground({ children, className }: { children: ReactNode, className: string }) {
  const [style, setStyle] = useState(() => skyStyle(new Date()))
  useEffect(() => {
    const refresh = () => setStyle(skyStyle(new Date()))
    const timer = window.setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [])

  return <main className={className} style={style}>{children}</main>
}
