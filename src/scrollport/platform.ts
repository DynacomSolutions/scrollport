import { useEffect, useLayoutEffect, version } from 'react'

/** React 19 takes `inert` as a boolean. React 18 passes it on as an attribute, which needs a string. */
export const INERT_ATTR = { inert: (Number.parseInt(version, 10) >= 19 ? true : '') as unknown as boolean }

/** `useLayoutEffect` in a browser. On a server no effect runs, and `useLayoutEffect` would print a warning there. */
export const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

const FAST_SCROLL_ATTR = 'data-sp-fast-scroll'
const FAST_SCROLL_IDLE_MS = 200

/**
 * Mark the scroller while it moves faster than its rows can follow (more than half a view between two scroll events). The
 * skeletons behind the rows show only then, so the styles animate them only under this mark.
 */
export function watchFastScroll(scroller: HTMLElement): () => void {
  let last = scroller.scrollTop
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => scroller.removeAttribute(FAST_SCROLL_ATTR)
  const onScroll = () => {
    const top = scroller.scrollTop
    const fast = Math.abs(top - last) > scroller.clientHeight / 2
    last = top
    if (!fast) return
    scroller.setAttribute(FAST_SCROLL_ATTR, '')
    clearTimeout(timer)
    timer = setTimeout(stop, FAST_SCROLL_IDLE_MS)
  }
  scroller.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    clearTimeout(timer)
    stop()
    scroller.removeEventListener('scroll', onScroll)
  }
}
