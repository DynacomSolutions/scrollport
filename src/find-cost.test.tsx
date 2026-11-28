import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import styles from './styles.css?raw'
import NativeFindTableDemo from './App'
import { createNativeFind } from './scrollport/core'

/**
 * Cost guards for native Find. Browser Find lays out the text of every row, so the cost of Find grows with the number of
 * elements, boxes and style rules per row. These checks run in jsdom and need no browser, so CI can fail on a regression.
 * Real browser numbers: see the performance notes of the pull request.
 */

/**
 * Elements in one body row of the demo table: the row, 2 edges, 25 cells, 2 wrappers of sticky cells, and the content of the cells that
 * have structure (the user cell, two pills, two links). The row had 66 before the cells were flattened. Raise this number only with a
 * browser measurement of Find at 5,000 rows.
 */
const ELEMENTS_PER_ROW_BUDGET = 40
const ROWS = 200

describe('cost of native Find in the table demo', () => {
  let root: Root | undefined
  let host: HTMLDivElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const values = new Map<string, string>()
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
        clear: () => values.clear(),
      } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'>,
    })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  })

  afterEach(() => {
    act(() => root?.unmount())
    host.remove()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  const render = () => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(<NativeFindTableDemo rowCount={ROWS} nativeFind />))
  }

  it('keeps the number of elements in a body row inside its budget', () => {
    render()
    const rows = [...host.querySelectorAll<HTMLElement>('.body-row.row-user')]
    expect(rows.length).toBeGreaterThan(100)
    const counts = rows.map((row) => row.querySelectorAll('*').length + 1)
    expect(Math.max(...counts)).toBeLessThanOrEqual(ELEMENTS_PER_ROW_BUDGET)
  })

  it('puts the content of a plain cell directly in the cell, and keeps the wrapper for sticky cells only', () => {
    render()
    for (const row of host.querySelectorAll<HTMLElement>('.body-row')) {
      for (const cell of row.querySelectorAll<HTMLElement>(':scope > .td')) {
        const sticky = cell.classList.contains('sticky-col')
        expect(cell.querySelector(':scope > .sticky-surface') !== null).toBe(sticky)
      }
    }
  })

  it('gives body rows and plain cells no inline style, so 135,000 cells need no style data', () => {
    render()
    const rows = [...host.querySelectorAll<HTMLElement>('.body-row')]
    expect(rows.every((row) => !row.hasAttribute('style'))).toBe(true)
    const plain = [...host.querySelectorAll<HTMLElement>('.body-row .td:not(.sticky-col)')]
    expect(plain.length).toBeGreaterThan(0)
    expect(plain.every((cell) => !cell.hasAttribute('style'))).toBe(true)
  })

  it('lays out the body rows with one style sheet: flex rows, widths by cell position, content-visibility', () => {
    render()
    const widths = host.querySelector('style[data-vgt-widths]')?.textContent ?? ''
    // one rule for each column
    const columns = host.querySelectorAll('.header-row .th').length
    expect(columns).toBe(25)
    expect(widths.match(/\{width:\d+px\}/g)).toHaveLength(columns)
    expect(widths).toContain('.native-find .body-row > :nth-child(2){width:260px}')
    const rule = (selector: string) => [...styles.matchAll(new RegExp(`${selector.replace(/[.>]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'g'))].map((match) => match[1]).join(';')
    expect(rule('.table-inner.native-find .body-row')).toMatch(/display:\s*flex/)
    expect(rule('.table-inner.native-find .body-row')).toMatch(/content-visibility:\s*auto/)
    expect(rule('.table-inner.native-find .body-row')).toMatch(/contain-intrinsic-size/)
  })

  it('does not add a second style element when a column is hovered, so hover never touches the width rules', () => {
    render()
    const before = host.querySelector('style[data-vgt-widths]')?.textContent
    act(() => host.querySelector('.resize-handle')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(host.querySelectorAll('style[data-vgt-hover]')).toHaveLength(1)
    expect(host.querySelector('style[data-vgt-widths]')?.textContent).toBe(before)
  })
})

describe('work of the Find observer during a selection change', () => {
  const setup = (onActiveRow?: (row: number) => void) => {
    const scroller = document.createElement('div')
    const hostEl = document.createElement('div')
    scroller.append(hostEl)
    document.body.append(scroller)
    hostEl.innerHTML = '<div data-row="0"><span class="td">Needle text</span></div>'
    const find = createNativeFind({ scroller, host: hostEl, rowCount: 1, rowHeight: 32, getRowText: () => 'Needle text', onActiveRow })
    return { find, hostEl, scroller }
  }

  it('adds no selectionchange handler when the caller does not ask for the active row', () => {
    const add = vi.spyOn(document, 'addEventListener')
    const { find, scroller } = setup()
    expect(add.mock.calls.filter(([type]) => type === 'selectionchange')).toHaveLength(0)
    add.mockRestore()
    find.destroy()
    scroller.remove()
  })

  it('never builds the selection text or reads layout while the selection changes', () => {
    const calls: string[] = []
    const rows = setup(() => {})
    const text = rows.hostEl.querySelector('span')!.firstChild!
    const selection = document.getSelection()!
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 6)
    selection.removeAllRanges()
    selection.addRange(range)
    const toString = vi.spyOn(selection, 'toString').mockImplementation(() => { calls.push('toString'); return '' })
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => { calls.push('rect'); return new DOMRect() })
    for (let key = 0; key < 50; key++) document.dispatchEvent(new Event('selectionchange'))
    expect(calls).toEqual([])
    toString.mockRestore()
    rect.mockRestore()
    rows.find.destroy()
    rows.scroller.remove()
  })

  it('removes its handler on destroy', () => {
    const remove = vi.spyOn(document, 'removeEventListener')
    const { find, scroller } = setup(() => {})
    find.destroy()
    expect(remove.mock.calls.filter(([type]) => type === 'selectionchange')).toHaveLength(1)
    remove.mockRestore()
    scroller.remove()
  })
})
