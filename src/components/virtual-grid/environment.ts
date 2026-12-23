import { useCallback, useState, useSyncExternalStore, type RefObject } from 'react'
import { useBrowserLayoutEffect } from '../../scrollport/platform'

/** Whether the media query matches. `false` on a server and where `matchMedia` does not exist. */
export function useMediaQuery(query: string): boolean {
  const mediaOf = useCallback(() => (typeof window.matchMedia === 'function' ? window.matchMedia(query) : null), [query])
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = mediaOf()
      media?.addEventListener('change', onChange)
      return () => media?.removeEventListener('change', onChange)
    },
    [mediaOf],
  )
  return useSyncExternalStore(subscribe, () => mediaOf()?.matches ?? false, () => false)
}

export type Viewport = { height: number; width: number; rtl: boolean }
const DEFAULT_VIEWPORT: Viewport = { height: 720, width: 1000, rtl: false }

/** The inner size and the text direction of a scroller. */
export function useViewport(ref: RefObject<HTMLElement | null>): Viewport {
  const [viewport, setViewport] = useState(DEFAULT_VIEWPORT)
  useBrowserLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const rect = el.getBoundingClientRect()
      const height = Math.round(el.clientHeight || el.offsetHeight || rect.height)
      const width = Math.round(el.clientWidth || el.offsetWidth || rect.width)
      const rtl = window.getComputedStyle(el).direction === 'rtl'
      setViewport((prev) => {
        const next = { height: height > 0 ? height : prev.height, width: width > 0 ? width : prev.width, rtl }
        return prev.height === next.height && prev.width === next.width && prev.rtl === rtl ? prev : next
      })
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return viewport
}
