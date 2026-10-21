import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'

type Anchor = RefObject<HTMLElement | null> | { x: number; y: number }

/** Keep menus and rhyme controls inside the visible viewport, including above a keyboard. */
export function useFloatingPanel(open: boolean, anchor: Anchor, align: 'left' | 'right' = 'left') {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })

  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      const panel = ref.current
      const rect = 'current' in anchor ? anchor.current?.getBoundingClientRect() : null
      if (!panel || ('current' in anchor && !rect)) return
      const viewport = window.visualViewport
      const leftEdge = (viewport?.offsetLeft ?? 0) + 12
      const topEdge = (viewport?.offsetTop ?? 0) + 12
      const width = (viewport?.width ?? window.innerWidth) - 24
      const height = (viewport?.height ?? window.innerHeight) - 24
      const x = rect
        ? align === 'right' ? rect.right - panel.offsetWidth : rect.left
        : 'x' in anchor ? anchor.x - panel.offsetWidth : 0
      const bottom = rect?.bottom ?? ('y' in anchor ? anchor.y : 0)
      const top = rect?.top ?? bottom
      const panelHeight = Math.min(panel.scrollHeight, height)
      const y = bottom + 8 + panelHeight <= topEdge + height ? bottom + 8 : top - panelHeight - 8
      setStyle({
        left: Math.max(leftEdge, Math.min(x, leftEdge + width - panel.offsetWidth)),
        top: Math.max(topEdge, Math.min(y, topEdge + height - panelHeight)),
        maxHeight: height,
        maxWidth: width,
      })
    }
    update()
    const observer = new ResizeObserver(update)
    if (ref.current) observer.observe(ref.current)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      window.visualViewport?.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('scroll', update)
    }
  }, [open, anchor, align])

  return { ref, style }
}
