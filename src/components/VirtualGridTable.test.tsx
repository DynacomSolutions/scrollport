import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ColumnDef, SortingState } from '@tanstack/react-table'
import { IndexedText } from '../scrollport/react'
import type { NativeFind } from '../scrollport/core'
import { VirtualGridTable, type ColumnMeta } from './VirtualGridTable'

type Person = { id: number; name: string; city: string; score: number; sub?: Person[] }
type WideRow = { id: number; cols: string[] }

const people = (n: number, from = 0): Person[] =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, name: `name${from + i}`, city: i % 2 ? 'Oslo' : 'Riga', score: (i * 7) % 50 }))

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))

let cellRenders = 0
let mockViewportWidth = 1000

const columns: ColumnDef<Person>[] = [
  {
    accessorKey: 'name',
    header: 'Name',
    size: 200,
    meta: { fixed: true } as ColumnMeta<Person>,
    cell: ({ row }) => {
      cellRenders++
      return <IndexedText text={row.original.name} />
    },
  },
  {
    accessorKey: 'score',
    header: 'Score',
    size: 100,
    meta: { numeric: true, findText: (row) => `${row.original.score} pts` } as ColumnMeta<Person>,
    cell: ({ row }) => <IndexedText text={`${row.original.score} pts`} />,
  },
  { accessorKey: 'city', header: 'City', size: 140 }, // no findText: the index uses the plain value
]

describe('VirtualGridTable with native find', () => {
  let root: Root | undefined
  let el: HTMLDivElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    if (!window.localStorage) {
      const store = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)) },
        removeItem: (k: string) => { store.delete(k) },
        clear: () => { store.clear() },
        key: (i: number) => [...store.keys()][i] ?? null,
        get length() { return store.size },
      })
    }
    // jsdom draws nothing: give the scroller a mock viewport size so the virtualizer renders visible bands.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => mockViewportWidth })
    Element.prototype.getBoundingClientRect = () => ({
      width: mockViewportWidth,
      height: 640,
      top: 0,
      left: 0,
      right: mockViewportWidth,
      bottom: 640,
      x: 0,
      y: 0,
      toJSON() {},
    })
  })

  afterEach(() => {
    mockViewportWidth = 1000
    act(() => root?.unmount())
    el.remove()
    window.localStorage?.clear()
  })

  const render = (node: React.ReactNode) => {
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    act(() => root!.render(node))
  }
  const table = (data: Person[], extra: Partial<React.ComponentProps<typeof VirtualGridTable<Person>>> = {}) => (
    <VirtualGridTable<Person> tableId="t" data={data} columns={columns} displayMode="table" nativeFind {...extra} />
  )
  const chunk = (k: number) => el.querySelector<HTMLElement>(`[data-sp-chunk="${k}"]:not([data-sp-row])`)!
  const lines = (k = 0) => (chunk(k).firstChild as Text).data.split('\n').map((l) => l.split('\t'))
  const realRows = () => [...el.querySelectorAll<HTMLElement>('[data-row]')].map((r) => Number(r.getAttribute('data-row')))
  /** What the browser does for a find hit in a hidden chunk: show it, then fire beforematch. */
  const hit = (k: number) =>
    act(() => {
      chunk(k).removeAttribute('hidden')
      chunk(k).dispatchEvent(new Event('beforematch', { bubbles: true }))
    })
  const settle = () => act(async () => { await frame() })
  const hitAndSettle = async (k: number) => {
    hit(k)
    await settle()
  }
  const withFind = (data: Person[], extra: Partial<React.ComponentProps<typeof VirtualGridTable<Person>>> = {}) => {
    let find: NativeFind | null = null
    render(table(data, { onFind: (f) => (find = f), ...extra }))
    return () => find!
  }

  it('holds the cell text of the rows that are not real, in the order of the table, 10 rows per chunk', () => {
    const find = withFind(people(250))
    expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(25)
    expect(find().rowsPerChunk).toBe(10)
    expect(lines(20)[0]).toEqual(['name200', '0 pts', 'Riga'])
    expect(lines(24)[9]).toEqual(['name249', `${(249 * 7) % 50} pts`, 'Oslo'])
  })

  it('draws the rows near the view as real rows, and takes their text out of the index', () => {
    withFind(people(250))
    const rows = realRows()
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]).toBe(0)
    expect(rows).toEqual([...rows].sort((a, b) => a - b))
    expect(el.querySelector('[data-row="0"]')?.textContent).toContain('name0')
    expect(chunk(0).textContent!.replace(/\t/g, '')).toBe('\n'.repeat(9)) // only the tabs stay
  })

  it('puts the first chunk below the header and respects custom rowHeight', () => {
    withFind(people(30), { rowHeight: 60 })
    expect(chunk(0).style.top).toBe('60px')
    expect(chunk(1).style.top).toBe(`${60 + 10 * 60}px`)
    expect(el.querySelector<HTMLElement>('.header-row')!.style.height).toBe('60px')
    expect(el.querySelector<HTMLElement>('[data-row="0"]')!.style.height).toBe('60px')
  })

  it('draws no index when native find is off or in card mode, and scopes narrow-width class to nativeFind', () => {
    render(table(people(10), { nativeFind: false }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
    expect(el.querySelector('.table-inner')!.classList.contains('is-native-find')).toBe(false)
    expect(el.querySelector<HTMLElement>('.table-inner')!.style.width).toBe('max(440px, 100%)')
    act(() => root!.unmount())
    el.remove()
    render(table(people(10), { nativeFind: true }))
    expect(el.querySelector('.table-inner')!.classList.contains('is-native-find')).toBe(true)
    act(() => root!.unmount())
    el.remove()
    render(table(people(10), { displayMode: 'card' }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
  })

  it('handles zero rows without error', () => {
    const find = withFind([])
    expect(find().chunkCount).toBe(0)
    expect(realRows()).toEqual([])
    expect(find().audit('name0')).toMatchObject({ expected: 0, total: 0, missing: [], duplicates: [], corrupt: [] })
  })

  describe('exact audit: each row text lies in exactly one place', () => {
    const queries = ['name1', 'name249', 'pts', 'Oslo', 'Riga', 'zzz', 'name2', '7 pts']

    it('holds at the start, after a hit, and after moving between hits', async () => {
      const find = withFind(people(250))
      const check = (when: string) => {
        for (const q of queries) {
          const a = find().audit(q)
          expect(a.missing, `${when} ${q}`).toEqual([])
          expect(a.duplicates, `${when} ${q}`).toEqual([])
          expect(a.corrupt, `${when} ${q}`).toEqual([])
          expect(a.other, `${when} ${q}`).toEqual([])
          expect(a.total, `${when} ${q}`).toBe(a.expectedOccurrences)
        }
      }
      check('start')
      await hitAndSettle(20)
      check('hit 20')
      await hitAndSettle(7)
      check('hit 7')
      await hitAndSettle(24)
      check('hit 24')
      act(() => find().reset())
      check('reset')
    })

    it('holds for the text of the real cells: the real cell shows the text that the index holds', async () => {
      withFind(people(250))
      await hitAndSettle(12)
      for (const i of realRows()) {
        const cells = [...el.querySelectorAll<HTMLElement>(`[data-row="${i}"] .td`)].map((c) => c.textContent)
        const p = people(250)[i]
        expect(cells.filter(Boolean), `row ${i}`).toEqual([p.name, `${p.score} pts`, p.city])
      }
    })
  })

  describe('wide table: partial-column virtualization and gap-track layout', () => {
    const colCount = 15
    const wideCols: ColumnDef<WideRow>[] = Array.from({ length: colCount }, (_, c) => ({
      id: `c${c}`,
      accessorFn: (row) => row.cols[c],
      header: `Col ${c}`,
      size: 200,
      meta: {
        fixed: true,
        sticky: c === 0 || c === 2, // col 1 sits between two sticky columns so scrolling creates a gap track
        findText: (row) => row.original.cols[c],
      } as ColumnMeta<WideRow>,
      cell: ({ row }) => <IndexedText text={row.original.cols[c]} />,
    }))
    const wideData = (n: number): WideRow[] =>
      Array.from({ length: n }, (_, r) => ({
        id: r,
        cols: Array.from({ length: colCount }, (_, c) => `r${r}c${c} tok`),
      }))

    it('keeps off-screen columns findable in ascending row order and renders all columns on the pinned band', async () => {
      mockViewportWidth = 400
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<WideRow>
          tableId="wide"
          data={wideData(50)}
          columns={wideCols}
          displayMode="table"
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      // Visible rows draw fewer than all 15 columns.
      const row0Cells = el.querySelectorAll('[data-row="0"] .td')
      expect(row0Cells.length).toBeLessThan(colCount)
      // Off-screen columns are held in per-row hidden chunks inside each row element.
      expect(el.querySelector('[data-row="0"] [data-sp-row="0"]')).not.toBeNull()
      expect(el.querySelector('[data-row="0"] [data-sp-row="0"]')?.textContent).toContain('r0c14')

      // Audit is exact across visible and off-screen columns.
      for (const q of ['r0c0', 'r0c14', 'r49c14', 'tok']) {
        const a = find!.audit(q)
        expect([a.missing, a.duplicates, a.extra, a.corrupt], q).toEqual([[], [], [], []])
        expect(a.total, q).toBe(a.expectedOccurrences)
      }

      // Hitting an off-screen column on visible band 0 pins band 0 and draws all 15 columns.
      const row0Hidden = el.querySelector<HTMLElement>('[data-row="0"] [data-sp-row="0"]')!
      act(() => {
        row0Hidden.removeAttribute('hidden')
        row0Hidden.dispatchEvent(new Event('beforematch', { bubbles: true }))
      })
      expect(el.querySelectorAll('[data-row="0"] .td')).toHaveLength(colCount)
      await settle()
      expect(el.querySelector('[data-row="0"] [data-sp-row="0"]')).toBeNull()
      expect(find!.audit('r0c14')).toMatchObject({ total: 1, realMatches: 1, missing: [], duplicates: [], corrupt: [] })
    })

    it('emits a gap track and gap element when a column between sticky columns scrolls out', () => {
      mockViewportWidth = 400
      render(
        <VirtualGridTable<WideRow>
          tableId="wide-gap"
          data={wideData(20)}
          columns={wideCols}
          displayMode="table"
          nativeFind
        />,
      )
      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      // Scroll far right so col 1 (between sticky col 0 and sticky col 2) is outside the virtual column window.
      act(() => {
        wrap.scrollLeft = 2200
        wrap.dispatchEvent(new Event('scroll'))
      })
      const headerRow = el.querySelector<HTMLElement>('.header-row')!
      const tracks = headerRow.style.gridTemplateColumns.trim().split(/\s+/)
      // Every CSS grid track has a matching direct child element in the header row.
      expect(headerRow.children.length).toBe(tracks.length)
      expect(headerRow.style.gridTemplateColumns).toContain('200px')
      // Confirm .table-inner retains full column width on narrow viewport.
      expect(el.querySelector<HTMLElement>('.table-inner')!.style.width).toBe(`max(${colCount * 200}px, 100%)`)
    })
  })

  describe('DOM budget: virtual rows', () => {
    it('draws at most the rows in view, the spare rows and the band of the last hit, at 5000 rows', async () => {
      withFind(people(5000))
      const start = realRows().length
      expect(start).toBeLessThanOrEqual(40)
      await hitAndSettle(300)
      expect(realRows().length).toBeLessThanOrEqual(start + 10) // the band of the hit
      expect(realRows().length).toBeLessThanOrEqual(50)
      await hitAndSettle(120)
      expect(realRows().length).toBeLessThanOrEqual(start + 10) // the old hit is released
      expect(el.querySelectorAll('[data-row]').length).toBeLessThan(60)
    })

    it('does the same at 100000 rows', async () => {
      withFind(people(100_000))
      expect(realRows().length).toBeLessThanOrEqual(40)
      await hitAndSettle(9000)
      expect(realRows().length).toBeLessThanOrEqual(50)
      expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(10_000)
    })
  })

  describe('beforematch swaps the hit band into real rows', () => {
    it('draws the rows of the band at once and clears the index copy on the next frame', async () => {
      withFind(people(5000))
      expect(el.querySelector('[data-row="3001"]')).toBeNull()
      expect(chunk(300).textContent?.split('\n')[1]).toContain('name3001')
      hit(300)
      expect(el.querySelector('[data-row="3001"]')?.textContent).toContain('name3001')
      // Chunk text stays intact during beforematch for Chrome active range.
      expect(chunk(300).textContent?.split('\n')[1]).toContain('name3001')
      await settle()
      expect(chunk(300).textContent!.replace(/\t/g, '')).toBe('\n'.repeat(9)) // the text left the index
    })

    it('puts the real band between its neighbours in the DOM, so Next and Back keep the row order', async () => {
      withFind(people(5000))
      await hitAndSettle(300)
      const orderOf = (band: number) => {
        const order: string[] = []
        for (const e of el.querySelector('.table-inner')!.children) {
          const k = e.getAttribute('data-sp-chunk')
          if (k !== null && Number(k) >= band - 1 && Number(k) <= band + 1) order.push(`c${k}`)
          else if (e.getAttribute('data-sp-rows') === String(band)) order.push(`rows${band}`)
        }
        return order
      }
      expect(orderOf(300)).toEqual(['c299', 'c300', 'rows300', 'c301'])
      // Stepping backward from band 300 to band 299 places rows299 before c299.
      await hitAndSettle(299)
      expect(orderOf(299)).toEqual(['c298', 'rows299', 'c299', 'c300'])
    })

    it('keeps the band real for the next hit on a real row, and releases it when another band is hit', async () => {
      const find = withFind(people(5000))
      await hitAndSettle(300)
      await hitAndSettle(300) // Next on the same band (no change)
      expect([...find().realBands]).toContain(300)
      await hitAndSettle(310)
      expect([...find().realBands]).not.toContain(300)
      expect([...find().realBands]).toContain(310)
      expect(chunk(300).textContent?.split('\n')[0]).toContain('name3000')
    })
  })

  describe('render count and UI events', () => {
    it('draws only the real rows for a hit: no cell of an index row', async () => {
      withFind(people(5000))
      cellRenders = 0
      await hitAndSettle(400)
      // one render pass of the visible rows and the band: well below the 5000 rows of the data
      expect(cellRenders).toBeLessThanOrEqual(60)
    })

    it('does not build the index again for a hit, hover, resize hover, scroll, or parent render with inline onFind', async () => {
      let builds = 0
      const data = people(250)
      render(table(data, { onFind: (f) => { if (f) builds++ } }))
      expect(builds).toBe(1)
      await hitAndSettle(15)

      // Fire real hover, resize-handle hover, and scroll events.
      const sortBtn = el.querySelector<HTMLElement>('.header-sort-button')!
      const resizeHandle = el.querySelector<HTMLElement>('.resize-handle')!
      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      act(() => {
        sortBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        sortBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
        resizeHandle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        resizeHandle.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
        wrap.scrollTop = 120
        wrap.scrollLeft = 40
        wrap.dispatchEvent(new Event('scroll'))
      })
      act(() => root!.render(table(data, { onFind: (f) => { if (f) builds++ } })))
      expect(builds).toBe(1)
    })
  })

  it('builds the index again, in the new order, after a sort', () => {
    const sorted: SortingState = [{ id: 'score', desc: true }]
    render(table(people(250), { sorting: [] }))
    const before = lines(5)[0][0]
    act(() => root!.render(table(people(250), { sorting: sorted, onSortingChange: () => {} })))
    expect(lines(5)[0][0]).not.toBe(before)
    const scores = [5, 6, 7].flatMap((k) => lines(k).map((l) => Number(l[1].split(' ')[0])))
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
  })

  it('handles sorting and shrinking data below the pinned band while pin is active', async () => {
    let find: NativeFind | null = null
    render(table(people(250), { onFind: (f) => (find = f) }))
    await hitAndSettle(18)
    expect(el.querySelector('[data-row="180"]')).not.toBeNull()

    // Shrink to 5 rows while pin === 18 is active.
    act(() =>
      root!.render(
        table(people(5), {
          sorting: [{ id: 'score', desc: true }],
          onSortingChange: () => {},
          onFind: (f) => (find = f),
        }),
      ),
    )
    expect(find!.chunkCount).toBe(1)
    expect(realRows()).toEqual([0, 1, 2, 3, 4])
    expect(el.querySelector('[data-row="180"]')).toBeNull()
    expect(find!.audit('pts')).toMatchObject({ expected: 5, total: 5, missing: [], duplicates: [], corrupt: [] })
  })

  it('builds the index again for a filter or new data', () => {
    let find: NativeFind | null = null
    const onFind = (f: NativeFind | null) => (find = f)
    render(table(people(250), { onFind }))
    expect(find!.chunkCount).toBe(25)
    act(() => root!.render(table(people(250).filter((p) => p.city === 'Oslo'), { onFind })))
    expect(find!.chunkCount).toBe(13) // 125 rows left
    expect(lines(12).every((l) => l[2] === 'Oslo' || l[0] === '')).toBe(true)
    act(() => root!.render(table(people(30, 1000), { onFind })))
    expect(realRows().length).toBeLessThanOrEqual(30)
    expect(el.querySelector('[data-row="0"]')?.textContent).toContain('name1000')
  })

  it('stays exact after a sort and a hit', async () => {
    let find: NativeFind | null = null
    render(table(people(250), { sorting: [{ id: 'score', desc: true }], onSortingChange: () => {}, onFind: (f) => (find = f) }))
    await hitAndSettle(18)
    for (const q of ['name2', 'pts', '49 pts', 'Oslo']) {
      const a = find!.audit(q)
      expect([a.missing, a.duplicates, a.corrupt], q).toEqual([[], [], []])
      expect(a.total, q).toBe(a.expectedOccurrences)
    }
  })

  it('follows the expanded rows of a tree and updates findText when TanStack row state changes', () => {
    const stateColumns: ColumnDef<Person>[] = [
      {
        accessorKey: 'name',
        header: 'Name',
        size: 200,
        meta: {
          fixed: true,
          findText: (row) => `${row.original.name} ${row.getIsExpanded() ? 'open' : 'closed'}`,
        } as ColumnMeta<Person>,
        cell: ({ row }) => (
          <button type="button" className="toggle" onClick={row.getToggleExpandedHandler()}>
            <IndexedText text={`${row.original.name} ${row.getIsExpanded() ? 'open' : 'closed'}`} />
          </button>
        ),
      },
      { accessorKey: 'city', header: 'City', size: 140 },
    ]
    const tree: Person[] = [{ id: 1, name: 'group', city: 'Oslo', score: 1, sub: people(150, 10) }]
    let find: NativeFind | null = null
    render(
      <VirtualGridTable<Person>
        tableId="tree"
        data={tree}
        columns={stateColumns}
        displayMode="table"
        getSubRows={(row) => row.sub}
        defaultExpanded={false}
        getRowId={(row) => String(row.id) + row.name}
        nativeFind
        onFind={(f) => (find = f)}
      />,
    )
    expect(find!.audit('group closed')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [] })
    expect(find!.audit('group open')).toMatchObject({ expected: 0, total: 0 })

    // Toggle expanded state on row 0: findCellCache must not serve stale "closed" text.
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-row="0"] .toggle')!.click()
    })
    expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(16) // 151 rows
    expect(find!.audit('group open')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [] })
    expect(find!.audit('group closed')).toMatchObject({ expected: 0, total: 0 })
  })

  it('has no column in the index that the real row does not draw (all columns are real)', () => {
    withFind(people(30))
    expect(el.querySelector('[data-row="1"]')?.querySelectorAll('.td')).toHaveLength(3)
  })

  it('shows the overlay of a sticky group row to the find bar as inert, so it adds no match', () => {
    render(table(people(5)))
    expect(el.querySelectorAll('.department-sticky-overlay:not([inert])')).toHaveLength(0)
  })
})
