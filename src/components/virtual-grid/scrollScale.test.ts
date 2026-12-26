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
})
