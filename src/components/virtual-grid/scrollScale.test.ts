import { describe, expect, it } from 'vitest'
import { MAX_SCROLL_HEIGHT, ScrollScale } from './scrollScale'

const VIEW = 800

/** A scroller that clamps like a browser. */
function setup(total: number) {
  const shifts: { offset: number; sync: boolean }[] = []
  const scale = new ScrollScale((shift, sync) => shifts.push({ offset: shift.offset, sync }))
  scale.setSize(total, VIEW)
  let top = 0
  const el = {
    get scrollTop() {
      return top
    },
    set scrollTop(value: number) {
      top = Math.min(Math.max(0, value), ScrollScale.heightOf(total, scale.shift) - VIEW)
    },
  } as HTMLElement
  const scrollBy = (delta: number) => {
    el.scrollTop += delta
    return scale.onScroll(el)
  }
  return { scale, el, shifts, scrollBy }
}

describe('ScrollScale', () => {
  it('changes nothing for a list that a browser can show', () => {
    const { scale, el, shifts } = setup(MAX_SCROLL_HEIGHT)
    el.scrollTop = 9_000_000
    expect(scale.onScroll(el)).toBe(9_000_000)
    expect(shifts).toEqual([])
    expect(ScrollScale.heightOf(5000, scale.shift)).toBe(5000)
  })

  it.each([29_001_000, 1_000_000_000])('moves the list by the scrolled distance, also over the edge of a page (%i px)', (total) => {
    const { scale, shifts, scrollBy } = setup(total)
    let position = 0
    for (let i = 0; i < 2000; i++) {
      const next = scrollBy(300)
      expect(next - position).toBe(300)
      position = next
    }
    expect(shifts.length).toBeGreaterThan(0)
    for (let i = 0; i < 2000; i++) {
      const next = scrollBy(-300)
      expect(next - position).toBe(-300)
      position = next
    }
    expect(position).toBe(0)
    expect(scale.shift.offset).toBe(0)
  })

  it('reaches both ends of the list with a jump', () => {
    const total = 29_001_000
    const { scale, el } = setup(total)
    el.scrollTop = Infinity
    expect(scale.onScroll(el)).toBe(total - VIEW)
    expect(ScrollScale.heightOf(total, scale.shift)).toBe(MAX_SCROLL_HEIGHT)
    el.scrollTop = 0
    expect(scale.onScroll(el)).toBe(0)
  })

  it('maps the scroll bar to the same part of the list', () => {
    const total = 29_001_000
    const { scale, el } = setup(total)
    el.scrollTop = (MAX_SCROLL_HEIGHT - VIEW) / 2
    expect(scale.onScroll(el) / total).toBeCloseTo(0.5, 2)
  })

  it('shows any position on request, and the scroll event after it reports the same position', () => {
    const { scale, el } = setup(29_001_000)
    for (const position of [28_000_000, 3, 15_000_000, 9_999_999]) {
      scale.scrollTo(el, position)
      expect(scale.positionOf(el)).toBe(position)
      expect(scale.onScroll(el)).toBe(position)
    }
  })

  it('keeps the place of a revealed band while the browser scrolls to the match', () => {
    const { scale, el } = setup(29_001_000)
    scale.keep = [20_000_000, 20_003_000]
    scale.reveal(el, 20_000_000)
    const { shift } = scale
    el.scrollTop += 2500 // the browser puts the match in the view
    expect(scale.onScroll(el)).toBe(20_002_500)
    expect(scale.shift).toBe(shift)
  })

  it('drops the shift when the list becomes short, and moves it when the list ends earlier', () => {
    const { scale, el } = setup(29_001_000)
    scale.scrollTo(el, 28_000_000)
    expect(scale.setSize(12_000_000, VIEW)).toBe(true)
    expect(scale.shift.offset).toBe(2_000_000)
    expect(scale.setSize(1000, VIEW)).toBe(true)
    expect(scale.shift.offset).toBe(0)
  })

  it('stays pinned to the bottom when an unscaled list grows after jumping to the end', () => {
    const initial = 2_900_000
    const grown = 2_902_100
    let total = initial
    const scale = new ScrollScale(() => {})
    scale.setSize(total, VIEW)
    let top = 0
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), total - VIEW)
      },
      get scrollHeight() {
        return total
      },
      get clientHeight() {
        return VIEW
      },
    } as HTMLElement

    // Single jump to the bottom before cards are measured.
    el.scrollTop = el.scrollHeight
    expect(scale.onScroll(el)).toBe(initial - VIEW)

    // Cards measure taller than the estimate and total height grows.
    total = grown
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(true)
    expect(scale.positionOf(el)).toBe(grown - VIEW)
    expect(scale.followBottom(el)).toBe(false)

    // Scrolling up clears the bottom pin so growth no longer moves the viewport.
    el.scrollTop -= 500
    expect(scale.onScroll(el)).toBe(grown - VIEW - 500)
    total = grown + 1000
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(false)
    expect(scale.positionOf(el)).toBe(grown - VIEW - 500)
  })

  it('stays pinned to the bottom when a scaled list grows after jumping to the end', () => {
    const initial = 29_000_000
    const grown = 29_001_108
    let total = initial
    const scale = new ScrollScale(() => {})
    scale.setSize(total, VIEW)
    let top = 0
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), ScrollScale.heightOf(total, scale.shift) - VIEW)
      },
    } as HTMLElement

    // Single jump to the bottom before cards are measured.
    el.scrollTop = Infinity
    expect(scale.onScroll(el)).toBe(initial - VIEW)
    expect(scale.shift.atEnd).toBe(true)

    // Measured cards grow the list past the initial total.
    total = grown
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(true)
    expect(ScrollScale.heightOf(total, scale.shift)).toBe(MAX_SCROLL_HEIGHT)
    expect(scale.positionOf(el)).toBe(grown - VIEW)
    expect(scale.followBottom(el)).toBe(false)

    // reveal() (native Ctrl+F) clears the bottom pin.
    scale.reveal(el, 15_000_000)
    total = grown + 1000
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(false)
    expect(scale.isPinnedToBottom).toBe(false)
  })

  it('tracks isPinnedToBottom across jump, scroll up, and setSize(0, 0)', () => {
    const { scale, el } = setup(2_900_000)
    expect(scale.isPinnedToBottom).toBe(false)
    el.scrollTop = 2_900_000
    scale.onScroll(el)
    expect(scale.isPinnedToBottom).toBe(true)
    scale.setSize(0, 0)
    expect(scale.isPinnedToBottom).toBe(false)
  })

  it('clears the bottom pin after repeated -1px upward scroll events (L1)', () => {
    let total = 100_000
    let top = 0
    const scale = new ScrollScale(() => {})
    scale.setSize(total, VIEW)
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), total - VIEW)
      },
      get scrollHeight() {
        return total
      },
      clientHeight: VIEW,
    } as HTMLElement

    el.scrollTop = el.scrollHeight
    scale.onScroll(el)
    expect(scale.isPinnedToBottom).toBe(true)

    for (let i = 0; i < 300; i++) {
      el.scrollTop -= 1
      scale.onScroll(el)
    }
    expect(scale.isPinnedToBottom).toBe(false)
    const beforeGrowth = el.scrollTop
    total += 500
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(false)
    expect(el.scrollTop).toBe(beforeGrowth)
  })

  it('does not pin at the end of a non-final scaled page (L2)', () => {
    const total = 29_000_000
    let top = 0
    const scale = new ScrollScale(() => {})
    scale.setSize(total, VIEW)
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), ScrollScale.heightOf(total, scale.shift) - VIEW)
      },
    } as HTMLElement

    // Reveal a band near the end of a non-final page and scroll to the end of that page.
    scale.reveal(el, 10_000_000)
    expect(scale.shift.atEnd).toBe(false)
    const endOfPage = scale.shift.offset + (MAX_SCROLL_HEIGHT - VIEW)
    scale.keep = [endOfPage - 500, endOfPage]
    el.scrollTop = MAX_SCROLL_HEIGHT - VIEW
    scale.onScroll(el)
    expect(scale.shift.atEnd).toBe(false)
    expect(scale.isPinnedToBottom).toBe(false)
    scale.keep = null
    scale.setSize(total + 100, VIEW)
    expect(scale.followBottom(el)).toBe(false)
  })

  it('only lets keep block bottom-following while the viewport is near the kept band (M2)', () => {
    let total = 29_000_000
    let top = 0
    const scale = new ScrollScale(() => {})
    scale.setSize(total, VIEW)
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), ScrollScale.heightOf(total, scale.shift) - VIEW)
      },
    } as HTMLElement

    // Keep band near mid-list does not block following after jumping to the end.
    scale.keep = [14_000_000, 14_002_000]
    el.scrollTop = MAX_SCROLL_HEIGHT - VIEW
    scale.onScroll(el)
    expect(scale.shift.atEnd).toBe(true)
    expect(scale.shouldFollowBottom(el)).toBe(true)
    total += 1500
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(true)
    expect(scale.positionOf(el)).toBe(total - VIEW)

    // Keep band near the current bottom blocks both shouldFollowBottom and followBottom.
    scale.keep = [total - 1000, total]
    expect(scale.shouldFollowBottom(el)).toBe(false)
    total += 500
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(false)
  })

  it('does not undo a programmatic scrollTop = 0 before its scroll event fires (M1)', () => {
    let total = 100_000
    let top = 0
    const scale = new ScrollScale(() => {})
    scale.setSize(total, VIEW)
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), total - VIEW)
      },
      get scrollHeight() {
        return total
      },
      clientHeight: VIEW,
    } as HTMLElement

    el.scrollTop = el.scrollHeight
    scale.onScroll(el)
    expect(scale.isPinnedToBottom).toBe(true)

    // Code jumps to top without firing a scroll event yet.
    el.scrollTop = 0
    total += 1000
    scale.setSize(total, VIEW)
    expect(scale.followBottom(el)).toBe(false)
    expect(el.scrollTop).toBe(0)
    expect(scale.isPinnedToBottom).toBe(false)
  })

  it('handles list shrink, view resize, upward scrollTo, and releasePin cleanly', () => {
    let total = 100_000
    let view = VIEW
    let top = 0
    const scale = new ScrollScale(() => {})
    scale.setSize(total, view)
    const el = {
      get scrollTop() {
        return top
      },
      set scrollTop(value: number) {
        top = Math.min(Math.max(0, value), Math.max(0, total - view))
      },
      get scrollHeight() {
        return total
      },
      get clientHeight() {
        return view
      },
    } as HTMLElement

    // Shrink clamps scrollTop to domMax without falsely unpinning.
    el.scrollTop = el.scrollHeight
    scale.onScroll(el)
    total = 80_000
    top = Math.min(top, total - view) // simulate browser clamp
    scale.setSize(total, view)
    expect(scale.followBottom(el)).toBe(false)
    expect(scale.isPinnedToBottom).toBe(true)

    // View resize smaller keeps the scroller pinned and follows the new bottom.
    view = 600
    scale.setSize(total, view)
    expect(scale.followBottom(el)).toBe(true)
    expect(el.scrollTop).toBe(total - view)

    // Upward scrollTo clears the pin.
    scale.scrollTo(el, 1000)
    expect(scale.isPinnedToBottom).toBe(false)

    // releasePin explicitly clears the pin.
    el.scrollTop = total
    scale.onScroll(el)
    expect(scale.isPinnedToBottom).toBe(true)
    scale.releasePin()
    expect(scale.isPinnedToBottom).toBe(false)
  })
})
