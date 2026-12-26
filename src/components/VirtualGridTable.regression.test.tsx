import { act, StrictMode, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ColumnDef, Row } from '@tanstack/react-table'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditNativeFind } from '../scrollport/audit'
import type { NativeFind } from '../scrollport/core'
import { VirtualGridTable, type ColumnMeta } from './VirtualGridTable'

type Node = { id: string; name: string; note: string; children?: Node[] }

const group = (id: string, count: number): Node => ({
  id,
  name: `Group ${id}`,
  note: '',
  children: Array.from({ length: count }, (_, i) => ({ id: `${id}${i}`, name: `row ${id}${i}`, note: `note ${i}` })),
})

let bodyRenders = 0
const columns: ColumnDef<Node>[] = [
  {
    accessorKey: 'name',
    header: 'Name',
    size: 200,
    meta: { fixed: true, sticky: true } as ColumnMeta<Node>,
    cell: ({ row }) => {
      bodyRenders++
      return row.getCanExpand() ? (
        <button type="button" className="toggle" aria-expanded={row.getIsExpanded()} onClick={row.getToggleExpandedHandler()}>
          {row.original.name}
        </button>
      ) : (
        row.original.name
      )
    },
  },
  { accessorKey: 'note', header: 'Note', size: 200 },
]

let width = 1000
const HEIGHT = 640

describe('VirtualGridTable: findings of the audit', () => {
  let root: Root
  let el: HTMLDivElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches('article') ? 280 : HEIGHT
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => width })
  })

  beforeEach(() => {
    width = 1000
    bodyRenders = 0
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
    })
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
  })

  afterEach(() => {
    act(() => root.unmount())
    el.remove()
  })

  type Props = Partial<ComponentProps<typeof VirtualGridTable<Node>>>
  const table = (props: Props) => (
    <VirtualGridTable<Node>
      tableId="t"
      data={[]}
      columns={columns}
      displayMode="table"
      getRowId={(row) => row.id}
      getSubRows={(row) => row.children}
      isSubheaderRow={(row: Row<Node>) => row.getCanExpand()}
      nativeFind
      {...props}
    />
  )
  const draw = (node: ReactNode) => act(() => root.render(node))
  const names = () => [...el.querySelectorAll('[data-row] [data-col="0"]')].map((cell) => cell.textContent)
  const toggle = (name: string) => [...el.querySelectorAll<HTMLButtonElement>('[data-row] .toggle')].find((button) => button.textContent === name)!
  const scroller = () => el.querySelector<HTMLElement>('.table-wrap, .card-wrap')!
  const scroll = async (to: { top?: number; left?: number }) => {
    await act(async () => {
      if (to.top !== undefined) scroller().scrollTop = to.top
      if (to.left !== undefined) scroller().scrollLeft = to.left
      scroller().dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })
  }

  it('BUG-1: keeps a card list of 100,000 rows below the height limit of the browser, and reaches the last card', async () => {
    const data = Array.from({ length: 100_000 }, (_, i): Node => ({ id: String(i), name: `n${i}`, note: 'x' }))
    let find = null as NativeFind | null
    draw(table({ data, displayMode: 'card', onFind: (f) => (find = f) }))
    const list = el.querySelector<HTMLElement>('.card-groups-virtual')!
    expect(parseFloat(list.style.height)).toBeLessThanOrEqual(10_000_001)
    await scroll({ top: parseFloat(list.style.height) - HEIGHT })
    const last = el.querySelector<HTMLElement>('[data-row="99999"]')!
    const y = Number(/translateY\((.+)px\)/.exec(last.style.transform)![1])
    expect(y).toBeGreaterThan(scroller().scrollTop)
    expect(y).toBeLessThan(parseFloat(list.style.height))

    await vi.waitFor(() => expect(find).not.toBeNull(), { timeout: 20_000 })
    for (const chunk of el.querySelectorAll<HTMLElement>('[data-sp-chunk]')) expect(parseFloat(chunk.style.top)).toBeLessThanOrEqual(10_000_000)
    // A hit in the middle of the list: its rows get a place inside the page.
    const chunk = el.querySelector<HTMLElement>('[data-sp-chunk="6250"]')!
    act(() => {
      chunk.removeAttribute('hidden')
      chunk.dispatchEvent(new Event('beforematch', { bubbles: true }))
    })
    const hit = el.querySelector<HTMLElement>('[data-row="50000"]')!
    const hitY = Number(/translateY\((.+)px\)/.exec(hit.style.transform)![1])
    expect(hitY).toBeGreaterThanOrEqual(0)
    expect(hitY).toBeLessThan(parseFloat(list.style.height))
  })

  it.each([true, false])('BUG-2: keeps the focus on the group toggle (nativeFind=%s)', (nativeFind) => {
    draw(table({ data: [group('A', 5), group('B', 5)], nativeFind }))
    const button = toggle('Group A')
    button.focus()
    act(() => button.click())
    expect(names()).toContain('row A3')
    expect(document.activeElement).toBe(button)
    act(() => button.click())
    expect(names()).not.toContain('row A3')
    expect(document.activeElement).toBe(button)
  })

  it('BUG-2: moves the focus to the real row when the sticky copy of the group closes', async () => {
    draw(table({ data: [group('A', 90), group('B', 5)], defaultExpanded: true, canSubheaderStick: (row) => row.getIsExpanded() }))
    await scroll({ top: 46 * 40 })
    const copy = el.querySelector<HTMLButtonElement>('.department-sticky-overlay .toggle')!
    copy.focus()
    act(() => copy.click())
    await scroll({})
    expect(names()).toEqual(['Group A', 'Group B', ...['B0', 'B1', 'B2', 'B3', 'B4'].map((id) => `row ${id}`)])
    expect(document.activeElement).toBe(toggle('Group A'))
  })

  it('BUG-3: has the roles, the counts and the sort state of a table', () => {
    draw(table({ data: [group('A', 3)], defaultExpanded: true, ariaLabel: 'People', sorting: [{ id: 'note', desc: true }] }))
    const grid = el.querySelector('[role="table"]')!
    expect(grid.getAttribute('aria-label')).toBe('People')
    expect([grid.getAttribute('aria-rowcount'), grid.getAttribute('aria-colcount')]).toEqual(['5', '2'])
    const heads = [...grid.querySelectorAll('[role="columnheader"]')]
    expect(heads.map((head) => [head.getAttribute('aria-colindex'), head.getAttribute('aria-sort')])).toEqual([['1', 'none'], ['2', 'descending']])
    const rows = [...grid.querySelectorAll('[role="row"]')]
    expect(rows.map((row) => row.getAttribute('aria-rowindex'))).toEqual(['1', '2', '3', '4', '5'])
    expect(rows[2].querySelectorAll('[role="cell"]')).toHaveLength(2)
  })

  it('BUG-4: draws the right columns after a resize, and the right rows after a new row height', async () => {
    const wide = Array.from({ length: 30 }, (_, i): ColumnDef<Node> => ({ id: `c${i}`, header: `C${i}`, size: 100, accessorFn: () => `v${i}` }))
    const data = Array.from({ length: 5000 }, (_, i): Node => ({ id: String(i), name: '', note: '' }))
    localStorage.setItem('wide', JSON.stringify(Object.fromEntries(wide.slice(0, 10).map((column) => [column.id, 560]))))
    draw(table({ data, columns: wide }))
    await scroll({ left: 3000, top: 46_000 })
    draw(table({ data, columns: wide, storageKey: 'wide', rowHeight: 23 }))
    await scroll({})
    const drawn = [...el.querySelectorAll('.header-row [aria-colindex]')].map((head) => Number(head.getAttribute('aria-colindex')) - 1)
    expect(drawn).toContain(5) // 3,000 px lies in column 5 now
    expect(drawn).not.toContain(29)
    expect(el.querySelector('[data-row="2000"]')).not.toBeNull()
  })

  it('BUG-5 and PERF-5: a collapse during a filter keeps the hidden groups open, and saves one ID', () => {
    const [a, b, c] = [group('A', 50), group('B', 2), group('C', 2)]
    draw(table({ data: [a, b, c], defaultExpanded: true }))
    draw(table({ data: [a, b], defaultExpanded: true }))
    act(() => toggle('Group A').click())
    draw(table({ data: [a, b, c], defaultExpanded: true }))
    expect(names()).toEqual(['Group A', 'Group B', 'row B0', 'row B1', 'Group C', 'row C0', 'row C1'])
    expect(JSON.parse(localStorage.getItem('table.t.expanded')!)).toEqual({ version: 2, base: true, overrides: { A: false } })
  })

  it('BUG-6: closes and opens a group that a search opened, and leaves the saved state alone', () => {
    const data = [group('A', 2), group('B', 2)]
    const ids = ['A']
    draw(table({ data, autoExpandedRowIds: ids }))
    expect(names()).toContain('row A0')
    act(() => toggle('Group A').click())
    expect(names()).not.toContain('row A0')
    act(() => toggle('Group A').click())
    expect(names()).toContain('row A0')
    act(() => toggle('Group A').click())
    draw(table({ data }))
    draw(table({ data, autoExpandedRowIds: ids }))
    expect(names()).toContain('row A0') // a new search starts fresh
    expect(localStorage.getItem('table.t.expanded')).toBeNull()
  })

  it('BUG-7: opens the groups by default when the storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked })
    draw(table({ data: [group('A', 2)], defaultExpanded: true }))
    expect(names()).toEqual(['Group A', 'row A0', 'row A1'])
  })

  it('BUG-8: a new tableId loads its own state and does not write over it', () => {
    localStorage.setItem('table.u.column-sizing', '{"note":300}')
    localStorage.setItem('table.u.expanded', '{"version":2,"base":false,"overrides":{"A":true}}')
    localStorage.setItem('table.t.column-sizing', '{"note":120}')
    draw(table({ data: [group('A', 2)] }))
    draw(table({ data: [group('A', 2)], tableId: 'u' }))
    expect(names()).toContain('row A0')
    expect(el.querySelector<HTMLElement>('.header-row')!.style.gridTemplateColumns).toContain('300px')
    expect(localStorage.getItem('table.u.column-sizing')).toBe('{"note":300}')
    expect(localStorage.getItem('table.t.column-sizing')).toBe('{"note":120}')
  })

  it('BUG-9: draws nested column headers', () => {
    const nested: ColumnDef<Node>[] = [columns[0], { id: 'more', header: 'More', columns: [columns[1], { id: 'n2', header: 'N2', accessorFn: () => 'z' }] }]
    draw(table({ data: [group('A', 2)], columns: nested, defaultExpanded: true }))
    const rows = [...el.querySelectorAll<HTMLElement>('.header-row')]
    expect(rows.map((row) => [...row.querySelectorAll('[role="columnheader"]')].map((head) => head.querySelector('.header-label')!.textContent))).toEqual([
      ['More'],
      ['Name', 'Note', 'N2'],
    ])
    expect(rows.map((row) => row.style.top)).toEqual(['0px', '46px'])
    const more = rows[0].querySelector<HTMLElement>('[role="columnheader"]')!
    expect([more.getAttribute('aria-colindex'), more.getAttribute('aria-colspan'), more.style.gridColumn]).toEqual(['2', '2', 'span 2'])
  })

  it('BUG-14: shows no sticky group over rows that belong to a closed group', async () => {
    const data = [group('A', 3), ...Array.from({ length: 60 }, (_, i) => group(`Z${i}`, 1))]
    localStorage.setItem('table.t.expanded', '{"version":2,"base":false,"overrides":{"A":true}}')
    draw(table({ data, canSubheaderStick: (row) => row.getIsExpanded() }))
    await scroll({ top: 46 * 2 })
    expect(el.querySelector('.department-sticky-overlay')!.textContent).toContain('Group A')
    await scroll({ top: 46 * 20 })
    expect(el.querySelector('.department-sticky-overlay')).toBeNull()
  })

  it('BUG-18: ignores a saved width that is not a positive number', () => {
    localStorage.setItem('table.t.column-sizing', '{"name":"abc","note":-4}')
    draw(table({ data: [group('A', 1)] }))
    expect(el.querySelector<HTMLElement>('.header-row')!.style.gridTemplateColumns).toBe('0px 0px 200px 200px 0px 0px')
  })

  it('BUG-20: reads the negative scroll position of a right-to-left page', async () => {
    const wide = Array.from({ length: 30 }, (_, i): ColumnDef<Node> => ({ id: `c${i}`, header: `C${i}`, size: 100, accessorFn: () => `v${i}` }))
    el.style.direction = 'rtl'
    draw(table({ data: [group('A', 1)], columns: wide }))
    await scroll({ left: -1500 })
    const drawn = [...el.querySelectorAll('.header-row [aria-colindex]')].map((head) => Number(head.getAttribute('aria-colindex')))
    expect(drawn).toContain(20)
    expect(drawn).not.toContain(1)
  })

  it.each(['table', 'card'] as const)('BUG-21: keeps the height and the place in the list while it loads again (%s)', async (displayMode) => {
    const data = Array.from({ length: 500 }, (_, i): Node => ({ id: String(i), name: `n${i}`, note: 'x' }))
    draw(table({ data, displayMode }))
    await scroll({ top: 9200 })
    const inner = () => el.querySelector<HTMLElement>('.table-inner, .card-groups-virtual')!
    const { height } = inner().style
    const drawn = names()
    draw(table({ data: [], displayMode, isLoading: true }))
    expect(inner().style.height).toBe(height)
    expect(el.querySelector('.is-over-list')).not.toBeNull()
    draw(table({ data, displayMode }))
    await scroll({})
    expect(scroller().scrollTop).toBe(9200)
    if (displayMode === 'table') expect(names()).toEqual(drawn)
  })

  it('BUG-22: gives flexible columns px widths, so the sticky offsets match', () => {
    const cols: ColumnDef<Node>[] = [
      { ...columns[0], meta: { sticky: true } as ColumnMeta<Node> },
      { ...columns[1], meta: { sticky: true } as ColumnMeta<Node> },
    ]
    draw(table({ data: [group('A', 1)], columns: cols, nativeFind: false }))
    expect(el.querySelector<HTMLElement>('.header-row')!.style.gridTemplateColumns).toBe('0px 0px 500px 500px 0px 0px')
    expect([...el.querySelectorAll<HTMLElement>('.th')].map((th) => th.style.getPropertyValue('--sticky-left'))).toEqual(['0px', '500px'])
  })

  it('PERF-3: draws no row again for a header hover or a Shift key', () => {
    draw(table({ data: [group('A', 60)], defaultExpanded: true, sorting: [{ id: 'name', desc: false }] }))
    const button = [...el.querySelectorAll<HTMLElement>('.header-sort-button')][1]
    bodyRenders = 0
    act(() => void button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(el.querySelector('.header-sort-shift-hint')).not.toBeNull()
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' })))
    expect(el.querySelector('.header-sort-shift-hint.is-active')).not.toBeNull()
    expect(bodyRenders).toBe(0)
  })

  it('stays exact in StrictMode after a toggle', () => {
    let find = null as NativeFind | null
    draw(<StrictMode>{table({ data: [group('A', 200), group('B', 3)], defaultExpanded: true, onFind: (f) => (find = f) })}</StrictMode>)
    act(() => toggle('Group A').click())
    act(() => toggle('Group A').click())
    const audit = auditNativeFind(find!, 'row a19')
    expect([audit.missing, audit.duplicates, audit.extra, audit.corrupt]).toEqual([[], [], [], []])
    expect(audit.total).toBe(11)
  })
})

describe('VirtualGridTable: bottom-pin safeguards (mo-bxgcqk)', () => {
  type Item = { id: string; name: string; subRows?: Item[] }
  const VIEW = 640
  const flat = (count: number, prefix = 'r'): Item[] =>
    Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}name${i}` }))
  const itemColumns: ColumnDef<Item>[] = [
    {
      accessorKey: 'name',
      header: 'Name',
      size: 200,
      cell: ({ row }) =>
        row.original.subRows ? (
          <button type="button" className="tg" onClick={row.getToggleExpandedHandler()}>
            {row.original.name}
          </button>
        ) : (
          <span>{row.original.name}</span>
        ),
    },
  ]

  let root: Root
  let el: HTMLDivElement
  const tops = new WeakMap<Element, number>()
  const isWrap = (node: Element) => node.classList.contains('table-wrap') || node.classList.contains('card-wrap')
  const heightOf = (node: Element) => parseFloat((node.querySelector('.table-inner, .card-groups-virtual') as HTMLElement)?.style.height || '0') || 0
  let cardHeight = 500

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal(
      'ResizeObserver',
      class {
        els = new Set<Element>()
        constructor(private cb: ResizeObserverCallback) {}
        observe(node: Element) {
          if (this.els.has(node)) return
          this.els.add(node)
          setTimeout(() => {
            if (this.els.has(node) && node.isConnected) {
              act(() => {
                this.cb(
                  [{ target: node, borderBoxSize: [{ inlineSize: 1000, blockSize: (node as HTMLElement).offsetHeight }] } as unknown as ResizeObserverEntry],
                  this as unknown as ResizeObserver,
                )
              })
            }
          }, 1)
        }
        unobserve(node: Element) {
          this.els.delete(node)
        }
        disconnect() {
          this.els.clear()
        }
      },
    )
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('card-virtual-item') ? cardHeight : VIEW
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1000 })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEW })
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return isWrap(this) ? Math.max(VIEW, heightOf(this)) : 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        const max = Math.max(0, Math.max(VIEW, heightOf(this)) - VIEW)
        const v = Math.min(Math.max(0, tops.get(this) ?? 0), max)
        tops.set(this, v)
        return v
      },
      set(this: HTMLElement, value: number) {
        const max = Math.max(0, Math.max(VIEW, heightOf(this)) - VIEW)
        tops.set(this, Math.min(Math.max(0, value), max))
      },
    })
    ;(HTMLElement.prototype as { scrollTo?: unknown }).scrollTo = function (this: HTMLElement, a: ScrollToOptions | number, b?: number) {
      const top = typeof a === 'object' ? a.top : b
      if (top !== undefined) this.scrollTop = top
    }
  })

  beforeEach(() => {
    cardHeight = 500
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    if (typeof localStorage?.clear === 'function') localStorage.clear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    el.remove()
    if (typeof localStorage?.clear === 'function') localStorage.clear()
  })

  const wrap = () => el.querySelector<HTMLElement>('.table-wrap, .card-wrap')!
  const settle = async (fireScroll = true) => {
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        if (fireScroll) wrap().dispatchEvent(new Event('scroll'))
        await new Promise((r) => setTimeout(r, 5))
      })
    }
  }
  const draw = async (props: Partial<ComponentProps<typeof VirtualGridTable<Item>>> & { data: Item[]; tableId?: string }) => {
    await act(async () => {
      root.render(
        <VirtualGridTable<Item>
          tableId={props.tableId ?? 'bp'}
          columns={itemColumns}
          getRowId={(r) => r.id}
          getSubRows={(r) => r.subRows}
          nativeFind
          {...props}
        />,
      )
    })
    await settle(false)
  }
  const jumpEnd = async () => {
    await act(async () => {
      wrap().scrollTop = wrap().scrollHeight
      wrap().dispatchEvent(new Event('scroll'))
    })
    await settle()
  }

  it.each(['table', 'card'] as const)('H1: expanding the last group in %s mode keeps scroll position and focus', async (mode) => {
    const groups = [
      { id: 'g0', name: 'G0', subRows: flat(300, 'a') },
      { id: 'g1', name: 'G1', subRows: flat(500, 'b') },
    ]
    await draw({
      tableId: `bp-expand-${mode}`,
      data: groups,
      displayMode: mode,
      autoExpandedRowIds: ['g0'],
      isSubheaderRow: (r) => Boolean(r.original.subRows),
    })
    await jumpEnd()
    const before = wrap().scrollTop
    const toggle = [...el.querySelectorAll<HTMLElement>('.tg')].pop()!
    const label = toggle.textContent
    toggle.focus()
    await act(async () => toggle.click())
    await settle()
    expect(Math.abs(wrap().scrollTop - before)).toBeLessThanOrEqual(cardHeight)
    expect(document.activeElement?.textContent).toBe(label)
  })

  it('H1: appending rows, clearing a filter, and reloading with more rows do not jump to the new bottom', async () => {
    // Append / load-more
    let count = 500
    await draw({ data: flat(count), displayMode: 'table' })
    await jumpEnd()
    const beforeAppend = wrap().scrollTop
    count = 1000
    await draw({ data: flat(count), displayMode: 'table' })
    await settle()
    expect(wrap().scrollTop).toBe(beforeAppend)

    // Filter then clear
    await draw({ data: flat(300), displayMode: 'table' })
    await settle()
    const filteredTop = wrap().scrollTop
    await draw({ data: flat(2000), displayMode: 'table' })
    await settle()
    expect(wrap().scrollTop).toBe(filteredTop)

    // Reload with more rows
    await draw({ data: flat(500), displayMode: 'table' })
    await jumpEnd()
    const beforeReload = wrap().scrollTop
    await draw({ data: [], isLoading: true, displayMode: 'table' })
    await draw({ data: flat(900), displayMode: 'table' })
    await settle()
    expect(wrap().scrollTop).toBe(beforeReload)
  })

  it('M1: programmatic scrollTop = 0 before scroll event is not overwritten back to the bottom', async () => {
    await draw({ data: flat(500), displayMode: 'table' })
    await jumpEnd()
    wrap().scrollTop = 0
    await draw({ data: flat(900), displayMode: 'table' })
    await settle()
    expect(wrap().scrollTop).toBe(0)
  })

  it('M2: card mode reaches the last row after a mid-list find hit followed by a single jump to the end', async () => {
    const n = 2000
    await draw({ data: flat(n), displayMode: 'card' })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300))
    })
    const chunks = el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')
    const mid = chunks[Math.floor(chunks.length / 2)]
    await act(async () => {
      mid.removeAttribute('hidden')
      mid.dispatchEvent(new Event('beforematch', { bubbles: true }))
    })
    await settle()
    await jumpEnd()
    const rows = [...el.querySelectorAll<HTMLElement>('[data-row]')].map((node) => Number(node.dataset.row))
    expect(rows).toContain(n - 1)
  })
})
