import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ColumnDef, SortingState } from '@tanstack/react-table'
import { IndexedText } from '../scrollport/react'
import type { NativeFind } from '../scrollport/core'
import { VirtualGridTable, type ColumnMeta } from './VirtualGridTable'

type Person = { id: number; name: string; city: string; score: number; sub?: Person[] }

const people = (n: number, from = 0): Person[] =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, name: `name${from + i}`, city: i % 2 ? 'Oslo' : 'Riga', score: (i * 7) % 50 }))

let cellRenders = 0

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
    // jsdom draws nothing: give the scroller the size of a window of 14 rows, so the virtualizer has a view.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1000 })
    Element.prototype.getBoundingClientRect = () => ({ width: 1000, height: 640, top: 0, left: 0, right: 1000, bottom: 640, x: 0, y: 0, toJSON() {} })
  })

  afterEach(() => {
    act(() => root?.unmount())
    el.remove()
    window.localStorage.clear()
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
  const chunk = (k: number) => el.querySelector<HTMLElement>(`[data-sp-chunk="${k}"]`)!
  const lines = (k = 0) => (chunk(k).firstChild as Text).data.split('\n').map((l) => l.split('\t'))
  const realRows = () => [...el.querySelectorAll<HTMLElement>('[data-row]')].map((r) => Number(r.getAttribute('data-row')))
  /** What the browser does for a find hit in a hidden chunk: show it, then fire beforematch. */
  const hit = (k: number) =>
    act(() => {
      chunk(k).removeAttribute('hidden')
      chunk(k).dispatchEvent(new Event('beforematch', { bubbles: true }))
    })
  const withFind = (data: Person[], extra: Partial<React.ComponentProps<typeof VirtualGridTable<Person>>> = {}) => {
    let find: NativeFind | null = null
    render(table(data, { onFind: (f) => (find = f), ...extra }))
    return () => find!
  }

  it('holds the cell text of the rows that are not real, in the order of the table, 10 rows per chunk', () => {
    const find = withFind(people(250))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(25)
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

  it('puts the first chunk below the header', () => {
    withFind(people(10))
    expect(chunk(0).style.top).toBe('46px')
  })

  it('draws no index when native find is off or in card mode', () => {
    render(table(people(10), { nativeFind: false }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
    act(() => root!.unmount())
    el.remove()
    render(table(people(10), { displayMode: 'card' }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
  })

  describe('exact audit: each row text lies in exactly one place', () => {
    const queries = ['name1', 'name249', 'pts', 'Oslo', 'Riga', 'zzz', 'name2', '7 pts']

    it('holds at the start, after a hit, and after moving between hits', () => {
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
      hit(20)
      check('hit 20')
      hit(7)
      check('hit 7')
      hit(24)
      check('hit 24')
      act(() => find().reset())
      check('reset')
    })

    it('holds for the text of the real cells: the real cell shows the text that the index holds', () => {
      withFind(people(250))
      hit(12)
      for (const i of realRows()) {
        const cells = [...el.querySelectorAll<HTMLElement>(`[data-row="${i}"] .td`)].map((c) => c.textContent)
        const p = people(250)[i]
        expect(cells.filter(Boolean), `row ${i}`).toEqual([p.name, `${p.score} pts`, p.city])
      }
    })
  })

  describe('DOM budget: virtual rows', () => {
    it('draws at most the rows in view, the spare rows and the band of the last hit, at 5000 rows', () => {
      withFind(people(5000))
      const start = realRows().length
      expect(start).toBeLessThanOrEqual(40)
      hit(300)
      expect(realRows().length).toBeLessThanOrEqual(start + 10) // the band of the hit
      expect(realRows().length).toBeLessThanOrEqual(50)
      hit(120)
      expect(realRows().length).toBeLessThanOrEqual(start + 10) // the old hit is released
      expect(el.querySelectorAll('[data-row]').length).toBeLessThan(60)
    })

    it('does the same at 100000 rows', () => {
      withFind(people(100_000))
      expect(realRows().length).toBeLessThanOrEqual(40)
      hit(9000)
      expect(realRows().length).toBeLessThanOrEqual(50)
      expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(10_000)
    })
  })

  describe('beforematch swaps the hit band into real rows', () => {
    it('draws the rows of the band at once, so the browser finds the match in a real cell', () => {
      withFind(people(5000))
      expect(el.querySelector('[data-row="3001"]')).toBeNull()
      expect(chunk(300).textContent?.split('\n')[1]).toContain('name3001')
      hit(300)
      expect(el.querySelector('[data-row="3001"]')?.textContent).toContain('name3001')
      expect(chunk(300).textContent!.replace(/\t/g, '')).toBe('\n'.repeat(9)) // the text left the index
    })

    it('puts the real band between its neighbours in the DOM, so Next and Back keep the row order', () => {
      withFind(people(5000))
      hit(300)
      const order: string[] = []
      for (const e of el.querySelector('.table-inner')!.children) {
        const k = e.getAttribute('data-sp-chunk')
        if (k !== null && Number(k) >= 299 && Number(k) <= 301) order.push(`c${k}`)
        else if (e.getAttribute('data-sp-rows') === '300') order.push('rows300')
      }
      expect(order).toEqual(['c299', 'c300', 'rows300', 'c301'])
    })

    it('keeps the band real for the next hit on a real row, and releases it when another band is hit', () => {
      const find = withFind(people(5000))
      hit(300)
      hit(300) // Next on the same band (no change)
      expect([...find().realBands]).toContain(300)
      hit(310)
      expect([...find().realBands]).not.toContain(300)
      expect([...find().realBands]).toContain(310)
      expect(chunk(300).textContent?.split('\n')[0]).toContain('name3000')
    })
  })

  describe('render count', () => {
    it('draws only the real rows for a hit: no cell of an index row', () => {
      withFind(people(5000))
      cellRenders = 0
      hit(400)
      // one render pass of the visible rows and the band: well below the 5000 rows of the data
      expect(cellRenders).toBeLessThanOrEqual(60)
    })

    it('does not build the index again for a hit, a hover or a parent render', () => {
      const onFind = vi.fn()
      const data = people(250)
      render(table(data, { onFind }))
      const builds = () => onFind.mock.calls.filter((c) => c[0] !== null).length
      expect(builds()).toBe(1)
      hit(15)
      act(() => root!.render(table(data, { onFind })))
      expect(builds()).toBe(1)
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

  it('stays exact after a sort and a hit', () => {
    let find: NativeFind | null = null
    render(table(people(250), { sorting: [{ id: 'score', desc: true }], onSortingChange: () => {}, onFind: (f) => (find = f) }))
    hit(18)
    for (const q of ['name2', 'pts', '49 pts', 'Oslo']) {
      const a = find!.audit(q)
      expect([a.missing, a.duplicates, a.corrupt], q).toEqual([[], [], []])
      expect(a.total, q).toBe(a.expectedOccurrences)
    }
  })

  it('follows the expanded rows of a tree, with the group row in its place', () => {
    const tree: Person[] = [{ id: 1, name: 'group', city: '', score: 1, sub: people(150, 10) }]
    let find: NativeFind | null = null
    render(
      table(tree, {
        getSubRows: (row) => row.sub,
        defaultExpanded: true,
        getRowId: (row) => String(row.id) + row.name,
        onFind: (f) => (find = f),
      }),
    )
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(16) // 151 rows
    expect(el.querySelector('[data-row="0"]')?.textContent).toContain('group')
    expect(el.querySelector('[data-row="1"]')?.textContent).toContain('name10')
    expect(find!.audit('name1').missing).toEqual([])
    act(() => root!.unmount())
    el.remove()
    window.localStorage.clear() // the first table saved its expanded state
    render(table(tree, { getSubRows: (row) => row.sub, defaultExpanded: false, getRowId: (row) => String(row.id) + row.name }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(1) // the group row alone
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
