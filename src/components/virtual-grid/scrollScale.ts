/**
 * Browsers limit the height of an element: Firefox gives 0 px above 17,895,696 px, and Chrome stops near 33,500,000 px. A
 * taller list keeps this height. `ScrollScale` then maps the scroll position of the page to a position in the full list.
 *
 * The full list is cut into pages, and each page has its own shift between the two positions. A normal scroll moves both
 * positions by the same distance, and the shift changes only at the edge of a page. A long jump (the scroll bar, End) uses
 * the position on the scroll bar.
 */
export const MAX_SCROLL_HEIGHT = 10_000_000
const PAGE_HEIGHT = MAX_SCROLL_HEIGHT / 100

/** `offset`: list position minus page position. `atEnd`: the last page, where the height follows the end of the list. */
export type ScrollShift = { offset: number; atEnd: boolean }
export const NO_SHIFT: ScrollShift = { offset: 0, atEnd: false }

export class ScrollScale {
  shift = NO_SHIFT
  /** Rows (in list positions) that must keep their place in the page: the band of the last find hit. */
  keep: readonly [start: number, end: number] | null = null
  private page = 0
  private last = 0
  private total = 0
  private view = 0
  private pinnedToBottom = false
  private pinAnchorTop = 0

  /** `onShift` draws the rows at the new shift. With `sync`, it must do so before it returns. */
  constructor(private readonly onShift: (shift: ScrollShift, sync: boolean) => void) {}

  get scaled(): boolean {
    return this.total > MAX_SCROLL_HEIGHT
  }

  get isPinnedToBottom(): boolean {
    return this.pinnedToBottom
  }

  /** Whether the scroller should stay pinned to the bottom for the current element position and state. */
  shouldFollowBottom(el: HTMLElement): boolean {
    if (!this.pinnedToBottom || this.total <= 0 || this.view <= 0) return false
    if (this.scaled && !this.shift.atEnd) return false
    if (this.isNearKeep(this.positionOf(el))) return false
    return true
  }

  /** Clear the bottom pin (for example on row-model changes or leaving card mode). */
  releasePin() {
    this.pinnedToBottom = false
  }

  /** The size of the list or the view changed. Returns whether the shift had to change with it. */
  setSize(total: number, view: number): boolean {
    this.total = total
    this.view = view
    if (total === 0) this.pinnedToBottom = false
    const before = this.shift
    if (!this.scaled) this.setPage(0, false)
    else if (this.shift.offset > total - MAX_SCROLL_HEIGHT) this.setPage(Infinity, false)
    if (this.scaled && !this.shift.atEnd) this.pinnedToBottom = false
    return this.shift !== before
  }

  /** The position in the list that the page shows now. */
  positionOf(el: HTMLElement): number {
    return Math.max(0, el.scrollTop) + this.shift.offset
  }

  /** Whether the page can scroll to a position in the list without a new shift. */
  hasPlace(position: number): boolean {
    const top = position - this.shift.offset
    return top >= 0 && top <= ScrollScale.heightOf(this.total, this.shift) - this.view
  }

  /** The height that the page gives to the list. */
  static heightOf(total: number, shift: ScrollShift): number {
    if (total <= MAX_SCROLL_HEIGHT) return total
    return shift.atEnd ? total - shift.offset : MAX_SCROLL_HEIGHT
  }

  /** The page scrolled to `top`. Returns the position in the list. */
  onScroll(el: HTMLElement): number {
    const top = Math.max(0, el.scrollTop)
    const distance = Math.abs(top - this.last)
    this.last = top
    const maxTop = ScrollScale.heightOf(this.total, this.shift) - this.view
    const position = top + this.shift.offset
    if (this.scaled && this.isNearKeep(position)) return position
    if (this.scaled && distance > this.jumpDistance()) {
      const atBottom = top >= maxTop - 1
      const page = Math.floor((top / (MAX_SCROLL_HEIGHT - this.view)) * this.pageCount())
      this.setPage(atBottom ? Infinity : page, true)
      if (atBottom && this.view > 0 && maxTop > 0) {
        this.pinnedToBottom = true
        this.pinAnchorTop = top
      } else {
        this.pinnedToBottom = false
      }
      return Math.min(top + this.shift.offset, this.total - this.view)
    }
    const canPinBottom = !this.scaled || this.shift.atEnd
    if (canPinBottom && this.view > 0 && maxTop > 0 && top >= maxTop - 2) {
      this.pinAnchorTop = this.pinnedToBottom ? Math.max(this.pinAnchorTop, top) : top
      this.pinnedToBottom = true
    } else if (!canPinBottom || (this.pinnedToBottom && top < this.pinAnchorTop - 2)) {
      this.pinnedToBottom = false
    }
    if (!this.scaled) return top
    const page = top === 0 ? 0 : this.pageOf(position)
    if (page === this.page) return position
    this.setPage(page, true)
    if (top === 0) return 0
    this.write(el, position - this.shift.offset)
    return position
  }

  /** Keep the scroller at the bottom when dynamic item measurement grows the list after a jump to the end. */
  followBottom(el: HTMLElement): boolean {
    if (!this.shouldFollowBottom(el)) return false
    const target = Math.max(0, this.total - this.view)
    const rawMax = el.scrollHeight - el.clientHeight
    const domMax = Number.isFinite(rawMax) ? Math.max(0, rawMax) : ScrollScale.heightOf(this.total, this.shift) - this.view
    // If code moved scrollTop upward before the scroll event fired, do not pull it back down.
    if (el.scrollTop < Math.min(this.last, domMax) - 1) {
      this.pinnedToBottom = false
      return false
    }
    // Keep last in sync with browser clamping after a list shrink so a later view resize still follows.
    this.last = el.scrollTop
    if (this.scaled) {
      const beforeOffset = this.shift.offset
      this.setPage(Infinity, false)
      const top = Math.max(0, target - this.shift.offset)
      if (this.shift.offset === beforeOffset && Math.abs(el.scrollTop - top) <= 1) return false
      this.write(el, top)
      this.pinAnchorTop = el.scrollTop
      return true
    }
    const desired = Number.isFinite(rawMax) ? Math.max(target, Math.max(0, rawMax)) : target
    if (Math.abs(el.scrollTop - desired) <= 1) return false
    this.write(el, desired)
    this.pinAnchorTop = el.scrollTop
    return true
  }

  /** Scroll the page to a position in the list. */
  scrollTo(el: HTMLElement, position: number, behavior?: ScrollBehavior) {
    if (position < this.positionOf(el) - 1) this.pinnedToBottom = false
    if (!this.scaled) {
      if (typeof el.scrollTo === 'function') el.scrollTo({ top: position, behavior })
      else el.scrollTop = position
      return
    }
    this.show(position)
    this.write(el, position - this.shift.offset)
  }

  /** Make sure that a list position has a place in the page, before the browser scrolls to it. */
  reveal(el: HTMLElement, position: number) {
    this.pinnedToBottom = false
    if (this.scaled && this.show(position)) this.write(el, position - this.shift.offset)
  }

  private isNearKeep(position: number): boolean {
    return this.keep !== null && position >= this.keep[0] - this.view && position <= this.keep[1]
  }

  private show(position: number): boolean {
    if (this.hasPlace(position)) return false
    this.setPage(this.pageOf(position), false)
    return true
  }

  private write(el: HTMLElement, top: number) {
    el.scrollTop = top
    this.last = el.scrollTop
  }

  private pageCount(): number {
    return Math.ceil(this.total / PAGE_HEIGHT)
  }

  private pageOf(position: number): number {
    const count = this.pageCount()
    return Math.max(0, Math.min(count - 1, Math.floor((position * count) / Math.max(1, this.total - this.view))))
  }

  /** Longer than a key, a wheel step or a fling, and shorter than one pixel of the scroll bar. */
  private jumpDistance(): number {
    return Math.max(this.view, Math.min(4 * this.view, MAX_SCROLL_HEIGHT / (2 * Math.max(1, this.view))))
  }

  private setPage(page: number, sync: boolean) {
    const count = this.pageCount()
    const next = this.scaled ? Math.min(page, count - 1) : 0
    const shift = this.scaled ? { offset: Math.round((next * (this.total - MAX_SCROLL_HEIGHT)) / (count - 1)), atEnd: next === count - 1 } : NO_SHIFT
    this.page = next
    if (shift.offset === this.shift.offset && shift.atEnd === this.shift.atEnd) return
    this.shift = shift
    this.onShift(shift, sync)
  }
}
