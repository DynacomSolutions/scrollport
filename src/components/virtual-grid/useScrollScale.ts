import { useMemo, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Virtualizer } from '@tanstack/react-virtual'
import { NO_SHIFT, ScrollScale } from './scrollScale'

type ListVirtualizer = Virtualizer<HTMLDivElement, Element>
type OnOffset = (offset: number, isScrolling: boolean) => void

/** Same delay as the virtualiser uses. */
const SCROLL_END_MS = 150

/** Connects a `ScrollScale` to the vertical virtualisers of one scroller. Spread `virtual` into their options. */
export function useScrollScale(ref: RefObject<HTMLDivElement | null>) {
  const [shift, setShift] = useState(NO_SHIFT)
  const connection = useMemo(() => {
    const scale = new ScrollScale((next, sync) => (sync ? flushSync(() => setShift(next)) : setShift(next)))
    let report: OnOffset | null = null
    let prevModel: unknown = null
    return {
      scale,
      /** Tell the scale about a new size, and the virtualiser about the new position. Call it in a layout effect. */
      resize(total: number, view: number, followModel: unknown = null) {
        const el = ref.current
        if (followModel === null || followModel !== prevModel) scale.releasePin()
        prevModel = followModel
        const shifted = scale.setSize(total, view)
        const followed = followModel !== null && el ? scale.followBottom(el) : false
        if ((shifted || followed) && el) report?.(scale.positionOf(el), false)
      },
      virtual: {
        getScrollElement: () => ref.current,
        // A virtualiser that starts again (after loading) goes on at the place where the page is.
        initialOffset: () => (ref.current ? scale.positionOf(ref.current) : 0),
        observeElementOffset: (instance: ListVirtualizer, onOffset: OnOffset) => {
          const el = instance.scrollElement
          if (!el) return
          let timer: ReturnType<typeof setTimeout> | undefined
          const onScroll = () => {
            const offset = scale.onScroll(el)
            clearTimeout(timer)
            timer = setTimeout(() => onOffset(scale.positionOf(el), false), SCROLL_END_MS)
            onOffset(offset, true)
          }
          report = onOffset
          el.addEventListener('scroll', onScroll, { passive: true })
          return () => {
            clearTimeout(timer)
            if (report === onOffset) report = null
            el.removeEventListener('scroll', onScroll)
          }
        },
        scrollToFn: (offset: number, options: { adjustments?: number; behavior?: ScrollBehavior }, instance: ListVirtualizer) => {
          const el = instance.scrollElement
          if (!el) return
          // Keep the scroller pinned to the bottom when dynamic item measurement adjusts items above.
          if (options.adjustments && scale.shouldFollowBottom(el)) return
          scale.scrollTo(el, offset + (options.adjustments ?? 0), options.behavior)
        },
      },
    }
  }, [ref])
  return { ...connection, shift }
}
