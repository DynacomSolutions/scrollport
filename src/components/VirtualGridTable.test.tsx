import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { auditNativeFind } from '../scrollport/audit'
import type { ColumnDef, Row, SortingState } from '@tanstack/react-table'
import { IndexedText } from '../scrollport/react'
import type { NativeFind } from '../scrollport/core'
import { VirtualGridTable, type ColumnMeta } from './VirtualGridTable'

type Person = { id: number; name: string; city: string; score: number; sub?: Person[] }
type WideRow = { id: number; cols: string[] }
type GroupNode = {
  id: string
  rowType: 'department' | 'user'
  department: string
  userCount: number
  username: string
  fullName: string
  email: string
  role: string
  city: string
  company: string
  subRows?: GroupNode[]
}

const people = (n: number, from = 0): Person[] =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, name: `name${from + i}`, city: i % 2 ? 'Oslo' : 'Riga', score: (i * 7) % 50 }))

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))

let cellRenders = 0
let mockViewportWidth = 1000
let mockViewportHeight = 640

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

function buildGroupedDataset(departments: { name: string; count: number }[]): GroupNode[] {
  let idCounter = 1
  return departments.map(({ name, count }) => {
    const subRows: GroupNode[] = Array.from({ length: count }, (_, idx) => {
      const uid = idCounter++
      return {
        id: `user-${uid}`,
        rowType: 'user',
        department: name,
        userCount: 1,
        username: `user_${name.toLowerCase()}_${idx}`,
        fullName: `${name} Member ${idx}`,
        email: `member${uid}@${name.toLowerCase()}.example.com`,
        role: 'Engineer',
        city: idx % 2 ? 'London' : 'Berlin',
        company: 'Northwind Labs',
      }
    })
    return {
      id: `dept-${name.toLowerCase()}`,
      rowType: 'department',
      department: name,
      userCount: count,
      username: '',
      fullName: '',
      email: '',
      role: '',
      city: '',
      company: '',
      subRows,
    }
  })
}

const groupColumns: ColumnDef<GroupNode>[] = [
  {
    accessorKey: 'department',
    header: 'Department',
    size: 260,
    meta: {
      fixed: true,
      sticky: true,
      findText: (row: Row<GroupNode>) =>
        row.original.rowType === 'department' ? `${row.original.department} ${row.original.userCount} users` : row.original.department,
    } as ColumnMeta<GroupNode>,
    cell: ({ row }) =>
      row.original.rowType === 'department' ? (
        <button
          type="button"
          className="group-toggle"
          aria-expanded={row.getIsExpanded()}
          onClick={row.getToggleExpandedHandler()}
        >
          <span className={`chevron${row.getIsExpanded() ? ' is-open' : ''}`} aria-hidden="true" {...{ inert: '' as unknown as boolean }} />
          <span className="group-label">
            <strong>
              <IndexedText text={row.original.department} />
            </strong>{' '}
            <IndexedText className="group-count" text={`${row.original.userCount} users`} />
          </span>
        </button>
      ) : (
        <IndexedText text={row.original.department} />
      ),
  },
  {
    accessorKey: 'username',
    header: 'User',
    size: 220,
    meta: {
      fixed: true,
      sticky: true,
      findText: (row: Row<GroupNode>) =>
        row.original.rowType === 'department' ? 'Department Summary' : `@${row.original.username} ${row.original.fullName}`,
    } as ColumnMeta<GroupNode>,
    cell: ({ row }) =>
      row.original.rowType === 'department' ? (
        <IndexedText text="Department Summary" />
      ) : (
        <IndexedText text={`@${row.original.username} ${row.original.fullName}`} />
      ),
  },
  {
    accessorKey: 'email',
    header: 'Email',
    size: 240,
    meta: { findText: (row: Row<GroupNode>) => row.original.email } as ColumnMeta<GroupNode>,
    cell: ({ row }) => (row.original.email ? <IndexedText text={row.original.email} /> : null),
  },
  {
    accessorKey: 'role',
    header: 'Role',
    size: 160,
    meta: { findText: (row: Row<GroupNode>) => row.original.role } as ColumnMeta<GroupNode>,
    cell: ({ row }) => (row.original.role ? <IndexedText text={row.original.role} /> : null),
  },
  {
    accessorKey: 'city',
    header: 'City',
    size: 140,
    meta: { findText: (row: Row<GroupNode>) => row.original.city } as ColumnMeta<GroupNode>,
    cell: ({ row }) => (row.original.city ? <IndexedText text={row.original.city} /> : null),
  },
  {
    accessorKey: 'company',
    header: 'Company',
    size: 180,
    meta: { findText: (row: Row<GroupNode>) => row.original.company } as ColumnMeta<GroupNode>,
    cell: ({ row }) => (row.original.company ? <IndexedText text={row.original.company} /> : null),
  },
]

describe('VirtualGridTable with native find', () => {
  let root: Root | undefined
  let el: HTMLDivElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('matchMedia', (query: string) => {
      const maxMatch = /max-width:\s*(\d+)px/.exec(query)
      const matches = maxMatch ? mockViewportWidth <= Number(maxMatch[1]) : false
      return { matches, media: query, addEventListener() {}, removeEventListener() {} }
    })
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
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => mockViewportHeight })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => mockViewportWidth })
    Element.prototype.getBoundingClientRect = () => ({
      width: mockViewportWidth,
      height: mockViewportHeight,
      top: 0,
      left: 0,
      right: mockViewportWidth,
      bottom: mockViewportHeight,
      x: 0,
      y: 0,
      toJSON() {},
    })
  })

  afterEach(() => {
    mockViewportWidth = 1000
    mockViewportHeight = 640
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

  it('holds the cell text of the rows that are not real, in the order of the table, 64 rows per chunk by default', () => {
    const find = withFind(people(250))
    expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(4)
    expect(find().rowsPerChunk).toBe(64)
    expect(lines(3)[0]).toEqual(['name192', `${(192 * 7) % 50} pts`, 'Riga'])
    expect(lines(3)[57]).toEqual(['name249', `${(249 * 7) % 50} pts`, 'Oslo'])
  })

  it('draws the rows near the view as real rows, and takes their text out of the index', () => {
    withFind(people(250))
    const rows = realRows()
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]).toBe(0)
    expect(rows).toEqual([...rows].sort((a, b) => a - b))
    expect(el.querySelector('[data-row="0"]')?.textContent).toContain('name0')
    expect(chunk(0).textContent!.replace(/\t/g, '')).toBe('\n'.repeat(63)) // only the tabs stay
  })

  it('puts the first chunk below the header and respects custom rowHeight', () => {
    withFind(people(130), { rowHeight: 60 })
    expect(chunk(0).style.top).toBe('60px')
    expect(chunk(1).style.top).toBe(`${60 + 64 * 60}px`)
    expect(el.querySelector<HTMLElement>('.header-row')!.style.height).toBe('60px')
    expect(el.querySelector<HTMLElement>('[data-row="0"]')!.style.height).toBe('60px')
  })

  it('draws no index when native find is off, scopes narrow-width class to nativeFind, and indexes card mode when nativeFind is on', () => {
    render(table(people(10), { nativeFind: false }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
    expect(el.querySelector('.table-inner')!.classList.contains('is-native-find')).toBe(false)
    expect(el.querySelector<HTMLElement>('.table-inner')!.style.width).toBe('max(440px, 100%)')
    act(() => root!.unmount())
    el.remove()

    render(table(people(10), { nativeFind: false, displayMode: 'card' }))
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
    act(() => root!.unmount())
    el.remove()

    render(table(people(10), { nativeFind: true }))
    expect(el.querySelector('.table-inner')!.classList.contains('is-native-find')).toBe(true)
    act(() => root!.unmount())
    el.remove()

    let cardFind: NativeFind | null = null
    render(table(people(20), { displayMode: 'card', nativeFind: true, onFind: (f) => (cardFind = f) }))
    expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(3) // 20 rows at 8 cards per chunk
    expect(auditNativeFind(cardFind!, 'name19')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], extra: [], corrupt: [] })
  })

  it('handles zero rows without error', () => {
    const find = withFind([])
    expect(find().chunkCount).toBe(0)
    expect(realRows()).toEqual([])
    expect(auditNativeFind(find(), 'name0')).toMatchObject({ expected: 0, total: 0, missing: [], duplicates: [], corrupt: [] })
  })

  describe('exact audit: each row text lies in exactly one place', () => {
    const queries = ['name1', 'name249', 'pts', 'Oslo', 'Riga', 'zzz', 'name2', '7 pts']

    it('holds at the start, after a hit, and after moving between hits', async () => {
      const find = withFind(people(250))
      const check = (when: string) => {
        for (const q of queries) {
          const a = auditNativeFind(find(), q)
          expect(a.missing, `${when} ${q}`).toEqual([])
          expect(a.duplicates, `${when} ${q}`).toEqual([])
          expect(a.corrupt, `${when} ${q}`).toEqual([])
          expect(a.other, `${when} ${q}`).toEqual([])
          expect(a.total, `${when} ${q}`).toBe(a.expectedOccurrences)
        }
      }
      check('start')
      await hitAndSettle(3)
      check('hit 3')
      await hitAndSettle(1)
      check('hit 1')
      await hitAndSettle(2)
      check('hit 2')
      act(() => find().reset())
      check('reset')
    }, 15_000)

    it('holds for the text of the real cells: the real cell shows the text that the index holds', async () => {
      withFind(people(250))
      await hitAndSettle(2)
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
        const a = auditNativeFind(find!, q)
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
      expect(auditNativeFind(find!, 'r0c14')).toMatchObject({ total: 1, realMatches: 1, missing: [], duplicates: [], corrupt: [] })
    })

    it('emits a gap track and gap element when a column between sticky columns scrolls out', async () => {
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
      await settle()
      const headerRow = el.querySelector<HTMLElement>('.header-row')!
      const tracks = headerRow.style.gridTemplateColumns.trim().split(/\s+/)
      // Every CSS grid track has a matching direct child element in the header row.
      expect(headerRow.children.length).toBe(tracks.length)
      expect(headerRow.style.gridTemplateColumns).toContain('200px')
      // Confirm .table-inner retains full column width on narrow viewport.
      expect(el.querySelector<HTMLElement>('.table-inner')!.style.width).toBe(`max(${colCount * 200}px, 100%)`)
    })

    it('applies horizontal auto-scroll immediately when switching between off, right, and left on the same mount', () => {
      mockViewportWidth = 400
      render(
        <VirtualGridTable<WideRow>
          tableId="wide-autoscroll"
          data={wideData(20)}
          columns={wideCols}
          displayMode="table"
          autoScrollX="off"
          nativeFind
        />,
      )
      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      Object.defineProperty(wrap, 'scrollWidth', { configurable: true, get: () => 3000 })
      Object.defineProperty(wrap, 'clientWidth', { configurable: true, get: () => 400 })
      const calls: number[] = []
      wrap.scrollTo = ((arg: ScrollToOptions | number) => {
        const left = typeof arg === 'number' ? arg : (arg.left ?? 0)
        calls.push(left)
        wrap.scrollLeft = left
      }) as typeof wrap.scrollTo

      act(() => {
        root!.render(
          <VirtualGridTable<WideRow>
            tableId="wide-autoscroll"
            data={wideData(20)}
            columns={wideCols}
            displayMode="table"
            autoScrollX="right"
            autoScrollXTrigger={1}
            nativeFind
          />,
        )
      })
      expect(wrap.scrollLeft).toBe(2600)

      act(() => {
        root!.render(
          <VirtualGridTable<WideRow>
            tableId="wide-autoscroll"
            data={wideData(20)}
            columns={wideCols}
            displayMode="table"
            autoScrollX="left"
            autoScrollXTrigger={2}
            nativeFind
          />,
        )
      })
      expect(wrap.scrollLeft).toBe(0)

      // Re-triggering the same direction applies again after manual scrolling.
      wrap.scrollLeft = 900
      act(() => {
        root!.render(
          <VirtualGridTable<WideRow>
            tableId="wide-autoscroll"
            data={wideData(20)}
            columns={wideCols}
            displayMode="table"
            autoScrollX="left"
            autoScrollXTrigger={3}
            nativeFind
          />,
        )
      })
      expect(wrap.scrollLeft).toBe(0)
      expect(calls).toEqual([2600, 0, 0])
    })
  })

  describe('DOM budget: virtual rows', () => {
    it('draws at most the rows in view, the spare rows and the band of the last hit, at 5000 rows', async () => {
      withFind(people(5000))
      const start = realRows().length
      expect(start).toBeLessThanOrEqual(64)
      await hitAndSettle(40)
      expect(realRows().length).toBeLessThanOrEqual(start + 64) // the band of the hit
      expect(realRows().length).toBeLessThanOrEqual(128)
      await hitAndSettle(18)
      expect(realRows().length).toBeLessThanOrEqual(start + 64) // the old hit is released
      expect(el.querySelectorAll('[data-row]').length).toBeLessThanOrEqual(128)
    })

    it('does the same at 100000 rows with 1563 chunks', async () => {
      const find = withFind(people(100_000))
      expect(realRows().length).toBeLessThanOrEqual(64)
      await vi.waitFor(() => expect(find()).not.toBeNull(), { timeout: 20_000 }) // built in slices
      await hitAndSettle(1400)
      expect(realRows().length).toBeLessThanOrEqual(128)
      expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(1563)
    })
  })

  describe('H1: narrow-screen card view virtualisation and native find', () => {
    it('flattens departments and user cards at 390px with bounded DOM and working native Find chunks', async () => {
      mockViewportWidth = 390
      const grouped = buildGroupedDataset([
        { name: 'Engineering', count: 180 },
        { name: 'Product', count: 95 },
        { name: 'Sales', count: 85 },
      ])
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<GroupNode>
          tableId="narrow-cards"
          data={grouped}
          columns={groupColumns}
          displayMode="auto"
          getRowId={(row) => row.id}
          getSubRows={(row) => row.subRows}
          isSubheaderRow={(row) => row.original.rowType === 'department'}
          canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
          defaultExpanded
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      // Auto mode selects card view at 390px.
      expect(el.querySelector('.card-wrap')).not.toBeNull()
      expect(el.querySelector('.table-wrap')).toBeNull()

      // Total expanded rows = 3 departments + 360 users = 363 rows.
      expect(find).not.toBeNull()
      expect(find!.rowCount).toBe(363)

      // Mounted user cards and fields stay strictly bounded (never mounting all 180 users of Engineering).
      const mountedCards = el.querySelectorAll('.card-virtual-item')
      const mountedUserCards = el.querySelectorAll('.card-subcard')
      const mountedFields = el.querySelectorAll('.card-field')
      expect(mountedCards.length).toBeGreaterThan(0)
      expect(mountedCards.length).toBeLessThanOrEqual(16)
      expect(mountedUserCards.length).toBeLessThanOrEqual(16)
      expect(mountedFields.length).toBeLessThanOrEqual(120)

      // Native Find chunks cover all 363 expanded rows.
      const chunks = el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')
      expect(chunks.length).toBe(Math.ceil(363 / find!.rowsPerChunk))

      // Exact audit for visible group, far group, and far user card.
      for (const q of ['Engineering 180 users', 'Sales 85 users', 'member360@sales.example.com', 'Northwind Labs']) {
        const a = auditNativeFind(find!, q)
        expect([a.missing, a.duplicates, a.extra, a.corrupt, a.other], q).toEqual([[], [], [], [], []])
        expect(a.total, q).toBe(a.expectedOccurrences)
      }

      // Revealing a far hidden chunk mounts only that card band synchronously.
      const lastBand = find!.chunkCount - 1
      await hitAndSettle(lastBand)
      expect(el.querySelector('[data-row="362"]')?.textContent).toContain('member360@sales.example.com')
      expect(el.querySelectorAll('.card-virtual-item').length).toBeLessThanOrEqual(24)
      const afterAudit = auditNativeFind(find!, 'member360@sales.example.com')
      expect(afterAudit).toMatchObject({ expected: 1, total: 1, realMatches: 1, missing: [], duplicates: [], extra: [], corrupt: [] })
    })

    it('preserves icon-only action buttons and accessible field names in card mode when nativeFind is enabled', () => {
      const onEdit = vi.fn()
      const cardCols: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: 'Name',
          size: 200,
          meta: { findText: (row) => row.original.name } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.name} />,
        },
        {
          id: 'actions',
          header: 'Actions',
          size: 100,
          meta: { findText: () => '' } as ColumnMeta<Person>,
          cell: ({ row }) => (
            <button type="button" className="icon-edit-btn" aria-label={`Edit ${row.original.name}`} onClick={() => onEdit(row.original.id)}>
              <svg aria-hidden="true" width="16" height="16" />
            </button>
          ),
        },
      ]
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<Person>
          tableId="card-actions"
          data={people(4)}
          columns={cardCols}
          displayMode="card"
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const firstCard = el.querySelector<HTMLElement>('[data-row="0"]')!
      expect(firstCard).not.toBeNull()

      // Icon-only Actions button must remain rendered and operable even though its indexed search text is empty.
      const editBtn = firstCard.querySelector<HTMLButtonElement>('button[aria-label="Edit name0"]')
      expect(editBtn).not.toBeNull()
      act(() => {
        editBtn!.click()
      })
      expect(onEdit).toHaveBeenCalledWith(0)

      // Field labels must never use `inert`, and each card field must keep an accessible group name without duplicating searchable text.
      const fields = Array.from(firstCard.querySelectorAll<HTMLElement>('.card-field'))
      expect(fields).toHaveLength(2)
      expect(fields.map((f) => f.getAttribute('role'))).toEqual(['group', 'group'])
      expect(fields.map((f) => f.getAttribute('aria-label'))).toEqual(['Name', 'Actions'])
      for (const label of Array.from(firstCard.querySelectorAll<HTMLElement>('.card-field-label'))) {
        expect(label.hasAttribute('inert')).toBe(false)
        expect(label.textContent).toBe('')
      }
      expect(firstCard.querySelectorAll<HTMLElement>('.card-field-label')[0].getAttribute('data-label')).toBe('Name')
      expect(firstCard.querySelectorAll<HTMLElement>('.card-field-label')[1].getAttribute('data-label')).toBe('Actions')

      // Native Find audit finds row values once and never duplicates column header labels.
      expect(auditNativeFind(find!, 'name0')).toMatchObject({ expected: 1, total: 1, realMatches: 1, missing: [], duplicates: [], other: [] })
      expect(auditNativeFind(find!, 'Name')).toMatchObject({ expected: 4, total: 4, duplicates: [], other: [], extra: [] })
      expect(auditNativeFind(find!, 'Actions')).toMatchObject({ expected: 0, total: 0, other: [], extra: [] })
    })

    it('extracts plain text for card aria-label and data-label from function headers without leaking function source', () => {
      const fnHeaderCols: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: () => <span>Full name</span>,
          size: 200,
          meta: { findText: (row) => row.original.name } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.name} />,
        },
        {
          accessorKey: 'city',
          header: () => (
            <>
              <span>Home</span> <strong>city</strong>
            </>
          ),
          size: 160,
          meta: { findText: (row) => row.original.city } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.city} />,
        },
        {
          id: 'fallbackId',
          accessorFn: (row) => `${row.score}`,
          header: () => <svg aria-hidden="true" />,
          size: 100,
          meta: { findText: (row) => `${row.original.score}` } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={`${row.original.score}`} />,
        },
      ]

      render(
        <VirtualGridTable<Person>
          tableId="card-fn-headers"
          data={people(2)}
          columns={fnHeaderCols}
          displayMode="card"
          nativeFind
        />,
      )

      const firstCard = el.querySelector<HTMLElement>('[data-row="0"]')!
      const fields = Array.from(firstCard.querySelectorAll<HTMLElement>('.card-field'))
      const labels = Array.from(firstCard.querySelectorAll<HTMLElement>('.card-field-label'))
      expect(fields.map((f) => f.getAttribute('aria-label'))).toEqual(['Full name', 'Home city', 'fallbackId'])
      expect(labels.map((l) => l.getAttribute('data-label'))).toEqual(['Full name', 'Home city', 'fallbackId'])
      for (const value of [...fields.map((f) => f.getAttribute('aria-label') ?? ''), ...labels.map((l) => l.getAttribute('data-label') ?? '')]) {
        expect(value).not.toContain('=>')
        expect(value).not.toContain('function')
      }
    })

    it('renders stateful function headers in an isolated probe so swapping to a string header on the same mounted grid never throws hook errors', () => {
      function StatefulNameHeader() {
        const [label] = useState('Full name')
        return <span>{label}</span>
      }

      function UpdatedNameHeader() {
        const [label] = useState('Updated full name')
        return <span>{label}</span>
      }

      const makeCols = (header: ColumnDef<Person>['header']): ColumnDef<Person>[] => [
        {
          accessorKey: 'name',
          header,
          size: 200,
          meta: { findText: (row) => row.original.name } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.name} />,
        },
        {
          accessorKey: 'city',
          header: 'City',
          size: 160,
          meta: { findText: (row) => row.original.city } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.city} />,
        },
      ]

      const dataset = people(3)
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<Person>
          tableId="card-hook-header-swap"
          data={dataset}
          columns={makeCols(StatefulNameHeader)}
          displayMode="card"
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const firstCard = () => el.querySelector<HTMLElement>('[data-row="0"]')!
      expect(firstCard().querySelector<HTMLElement>('.card-field')!.getAttribute('aria-label')).toBe('Full name')
      expect(firstCard().querySelector<HTMLElement>('.card-field-label')!.getAttribute('data-label')).toBe('Full name')

      const probe = el.querySelector<HTMLElement>('.header-label-probe')!
      expect(probe).not.toBeNull()
      expect(probe.style.display).toBe('none')
      expect(probe.getAttribute('aria-hidden')).toBe('true')
      expect(probe.hasAttribute('inert')).toBe(true)
      expect(auditNativeFind(find!, 'Full name')).toMatchObject({ expected: 0, total: 0, other: [] })

      // Swap from stateful function header to plain string header on the same mounted grid.
      expect(() => {
        act(() => {
          root!.render(
            <VirtualGridTable<Person>
              tableId="card-hook-header-swap"
              data={dataset}
              columns={makeCols('Full name')}
              displayMode="card"
              nativeFind
              onFind={(f) => (find = f)}
            />,
          )
        })
      }).not.toThrow()

      expect(firstCard().querySelector<HTMLElement>('.card-field')!.getAttribute('aria-label')).toBe('Full name')
      expect(firstCard().querySelector<HTMLElement>('.card-field-label')!.getAttribute('data-label')).toBe('Full name')
      expect(el.querySelector('.header-label-probe')).toBeNull()

      // Swap back from string header to another stateful function header on the same mounted grid.
      expect(() => {
        act(() => {
          root!.render(
            <VirtualGridTable<Person>
              tableId="card-hook-header-swap"
              data={dataset}
              columns={makeCols(UpdatedNameHeader)}
              displayMode="card"
              nativeFind
              onFind={(f) => (find = f)}
            />,
          )
        })
      }).not.toThrow()

      expect(firstCard().querySelector<HTMLElement>('.card-field')!.getAttribute('aria-label')).toBe('Updated full name')
      expect(firstCard().querySelector<HTMLElement>('.card-field-label')!.getAttribute('data-label')).toBe('Updated full name')
      expect(auditNativeFind(find!, 'Updated full name')).toMatchObject({ expected: 0, total: 0, other: [] })
    })

    it('mounts a function header only once in table mode without a hidden probe duplicate ID', () => {
      let headerMounts = 0
      function ReviewNameHeader() {
        useState(() => {
          headerMounts += 1
          return null
        })
        return <span id="review-name">Name</span>
      }

      const tableFnCols: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: ReviewNameHeader,
          size: 200,
          meta: { findText: (row) => row.original.name } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.name} />,
        },
        {
          accessorKey: 'city',
          header: 'City',
          size: 140,
          meta: { findText: (row) => row.original.city } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.city} />,
        },
      ]

      render(
        <VirtualGridTable<Person>
          tableId="table-fn-header-single-mount"
          data={people(3)}
          columns={tableFnCols}
          displayMode="table"
          nativeFind
        />,
      )

      expect(headerMounts).toBe(1)
      expect(el.querySelector('.header-label-probe')).toBeNull()
      expect(el.querySelectorAll('#review-name')).toHaveLength(1)
      const headerNode = document.getElementById('review-name')
      expect(headerNode).not.toBeNull()
      expect(headerNode!.closest('.header-label')).not.toBeNull()
      expect(el.querySelector<HTMLElement>('.th')!.getAttribute('title')).toBe('Name')
      expect(el.querySelector<HTMLElement>('.resize-handle')!.getAttribute('aria-label')).toBe('Resize Name column')
    })
  })

  describe('H3: sticky group label searchability and interactivity', () => {
    it('keeps exactly one searchable sticky group label at scroll 0, scroll 1, and past source band, and toggles on click', async () => {
      // Inject the real sticky-overlay CSS rules so getComputedStyle validates visibility in jsdom.
      const style = document.createElement('style')
      style.textContent = `
        .source-under-sticky-overlay .sticky-col::after { opacity: 0; }
        .department-sticky-overlay [inert] { pointer-events: none; }
      `
      document.head.append(style)

      try {
        const grouped = buildGroupedDataset([
          { name: 'Engineering', count: 140 },
          { name: 'Sales', count: 40 },
        ])
        let find: NativeFind | null = null
        render(
          <VirtualGridTable<GroupNode>
            tableId="sticky-h3"
            data={grouped}
            columns={groupColumns}
            displayMode="table"
            getRowId={(row) => row.id}
            getSubRows={(row) => row.subRows}
            isSubheaderRow={(row) => row.original.rowType === 'department'}
            canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
            defaultExpanded
            nativeFind
            onFind={(f) => (find = f)}
          />,
        )

        const phrase = 'Engineering 140 users'
        const wrap = el.querySelector<HTMLElement>('.table-wrap')!

        // Scroll offset 0: no overlay, source row is visible and searchable once.
        expect(el.querySelector('.department-sticky-overlay')).toBeNull()
        expect(auditNativeFind(find!, phrase)).toMatchObject({
          expected: 1,
          expectedOccurrences: 1,
          findable: 1,
          total: 1,
          realMatches: 1,
          missing: [],
          duplicates: [],
          extra: [],
          other: [],
          corrupt: [],
        })

        // Scroll offset 1: overlay appears, source band 0 is still real and visible (never visibility: hidden),
        // overlay toggle is clickable (not inert), and audit finds exactly 1 searchable occurrence.
        act(() => {
          wrap.scrollTop = 1
          wrap.dispatchEvent(new Event('scroll'))
        })
        await settle()

        const overlayAt1 = el.querySelector<HTMLElement>('.department-sticky-overlay')
        expect(overlayAt1).not.toBeNull()
        expect(overlayAt1!.hasAttribute('inert')).toBe(false)

        const sourceDeptCell = el.querySelector<HTMLElement>('[data-row="0"] .td.sticky-col')!
        expect(window.getComputedStyle(sourceDeptCell).visibility).not.toBe('hidden')

        const toggleAt1 = overlayAt1!.querySelector<HTMLButtonElement>('.group-toggle')!
        expect(toggleAt1).not.toBeNull()
        expect(toggleAt1.closest('[inert]')).toBeNull()

        expect(auditNativeFind(find!, phrase)).toMatchObject({
          expected: 1,
          expectedOccurrences: 1,
          findable: 1,
          total: 1,
          realMatches: 1,
          missing: [],
          duplicates: [],
          extra: [],
          other: [],
          corrupt: [],
        })
        expect(auditNativeFind(find!, 'Department Summary')).toMatchObject({
          expected: 2,
          expectedOccurrences: 2,
          total: 2,
          missing: [],
          duplicates: [],
          other: [],
        })

        // Scroll past source band 0 (rowHeight=46, 64 rows per chunk = 2944px; scrollTop=4600 puts view in band 1+).
        act(() => {
          wrap.scrollTop = 4600
          wrap.dispatchEvent(new Event('scroll'))
        })
        await settle()

        expect(find!.realBands.has(0)).toBe(false)
        const overlayPast = el.querySelector<HTMLElement>('.department-sticky-overlay')!
        expect(overlayPast).not.toBeNull()
        expect(overlayPast.textContent).toContain('Engineering')
        expect(auditNativeFind(find!, phrase)).toMatchObject({
          expected: 1,
          expectedOccurrences: 1,
          findable: 1,
          total: 1,
          realMatches: 0,
          missing: [],
          duplicates: [],
          extra: [],
          other: [],
          corrupt: [],
        })

        // Clicking the sticky overlay toggle collapses Engineering.
        const togglePast = overlayPast.querySelector<HTMLButtonElement>('.group-toggle')!
        expect(togglePast.closest('[inert]')).toBeNull()
        act(() => {
          togglePast.click()
        })
        await settle()

        // Engineering's 140 user rows are now collapsed (only 2 departments + 40 Sales users = 42 rows).
        expect(find!.rowCount).toBe(42)
        expect(auditNativeFind(find!, phrase)).toMatchObject({
          expected: 1,
          total: 1,
          missing: [],
          duplicates: [],
          other: [],
        })
      } finally {
        style.remove()
      }
    })

    it('keeps a plain-text sticky group toggle button searchable once at 1px scroll and clickable', async () => {
      const plainToggleColumns: ColumnDef<GroupNode>[] = [
        {
          accessorKey: 'department',
          header: 'Department',
          size: 260,
          meta: {
            fixed: true,
            sticky: true,
            findText: (row: Row<GroupNode>) =>
              row.original.rowType === 'department' ? `Direct control phrase ${row.original.department}` : row.original.department,
          } as ColumnMeta<GroupNode>,
          cell: ({ row }) =>
            row.original.rowType === 'department' ? (
              <button
                type="button"
                className="plain-group-toggle"
                aria-expanded={row.getIsExpanded()}
                onClick={row.getToggleExpandedHandler()}
              >
                {`Direct control phrase ${row.original.department}`}
              </button>
            ) : (
              <IndexedText text={row.original.department} />
            ),
        },
        {
          accessorKey: 'username',
          header: 'User',
          size: 200,
          meta: { findText: (row: Row<GroupNode>) => row.original.username } as ColumnMeta<GroupNode>,
          cell: ({ row }) => (row.original.username ? <IndexedText text={row.original.username} /> : null),
        },
      ]

      const grouped = buildGroupedDataset([
        { name: 'Engineering', count: 140 },
        { name: 'Sales', count: 20 },
      ])
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<GroupNode>
          tableId="sticky-plain-text"
          data={grouped}
          columns={plainToggleColumns}
          displayMode="table"
          getRowId={(row) => row.id}
          getSubRows={(row) => row.subRows}
          isSubheaderRow={(row) => row.original.rowType === 'department'}
          canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
          defaultExpanded
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      act(() => {
        wrap.scrollTop = 1
        wrap.dispatchEvent(new Event('scroll'))
      })
      await settle()

      const overlay = el.querySelector<HTMLElement>('.department-sticky-overlay')!
      expect(overlay).not.toBeNull()
      const toggleBtn = overlay.querySelector<HTMLButtonElement>('.plain-group-toggle')!
      expect(toggleBtn).not.toBeNull()
      expect(toggleBtn.closest('[inert]')).toBeNull()
      expect(toggleBtn.getAttribute('aria-label')).toBe('Direct control phrase Engineering')
      const mirrorSpan = toggleBtn.querySelector<HTMLSpanElement>('[data-sp-overlay-text]')
      expect(mirrorSpan).not.toBeNull()
      expect(mirrorSpan!.hasAttribute('inert')).toBe(true)
      expect(mirrorSpan!.style.pointerEvents).toBe('none')

      expect(auditNativeFind(find!, 'Direct control phrase Engineering')).toMatchObject({
        expected: 1,
        expectedOccurrences: 1,
        findable: 1,
        total: 1,
        realMatches: 1,
        missing: [],
        duplicates: [],
        extra: [],
        other: [],
        corrupt: [],
      })

      // Clicking the plain-text overlay button collapses Engineering without DOM reconciliation errors.
      act(() => {
        toggleBtn.click()
      })
      await settle()
      expect(find!.rowCount).toBe(22)
      expect(auditNativeFind(find!, 'Direct control phrase Engineering')).toMatchObject({
        expected: 1,
        total: 1,
        missing: [],
        duplicates: [],
        other: [],
      })
    })

    it('keeps 1 audit match and updates aria-label when a sticky plain-text button updates its own state', async () => {
      function StatefulStickyButton({ department }: { department: string }) {
        const [open, setOpen] = useState(false)
        return (
          <button type="button" className="stateful-sticky-btn" onClick={() => setOpen((v) => !v)}>
            {open ? `${department} (open)` : department}
          </button>
        )
      }

      const statefulCols: ColumnDef<GroupNode>[] = [
        {
          accessorKey: 'department',
          header: 'Department',
          size: 260,
          meta: {
            fixed: true,
            sticky: true,
            findText: (row: Row<GroupNode>) =>
              row.original.rowType === 'department' ? row.original.department : 'Member row',
          } as ColumnMeta<GroupNode>,
          cell: ({ row }) =>
            row.original.rowType === 'department' ? (
              <StatefulStickyButton department={row.original.department} />
            ) : (
              <IndexedText text="Member row" />
            ),
        },
        {
          accessorKey: 'username',
          header: 'User',
          size: 200,
          meta: { findText: (row: Row<GroupNode>) => (row.original.rowType === 'department' ? '' : `user-${row.original.id}`) } as ColumnMeta<GroupNode>,
          cell: ({ row }) => (row.original.rowType === 'department' ? null : <IndexedText text={`user-${row.original.id}`} />),
        },
      ]

      const grouped = buildGroupedDataset([
        { name: 'Engineering', count: 140 },
        { name: 'Sales', count: 20 },
      ])
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<GroupNode>
          tableId="sticky-stateful-btn"
          data={grouped}
          columns={statefulCols}
          displayMode="table"
          getRowId={(row) => row.id}
          getSubRows={(row) => row.subRows}
          isSubheaderRow={(row) => row.original.rowType === 'department'}
          canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
          defaultExpanded
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      act(() => {
        wrap.scrollTop = 1
        wrap.dispatchEvent(new Event('scroll'))
      })
      await settle()

      const overlay = el.querySelector<HTMLElement>('.department-sticky-overlay')!
      expect(overlay).not.toBeNull()
      const btn = overlay.querySelector<HTMLButtonElement>('.stateful-sticky-btn')!
      expect(btn.getAttribute('aria-label')).toBe('Engineering')
      expect(auditNativeFind(find!, 'Engineering')).toMatchObject({
        expected: 1,
        expectedOccurrences: 1,
        total: 1,
        realMatches: 1,
        missing: [],
        duplicates: [],
        other: [],
      })

      // Click updates only StatefulStickyButton's own React state without re-rendering VirtualGridTable.
      act(() => {
        btn.click()
      })
      await settle()

      expect(btn.getAttribute('aria-label')).toBe('Engineering (open)')
      const mirror = btn.querySelector<HTMLSpanElement>('[data-sp-overlay-text]')!
      expect(mirror).not.toBeNull()
      expect(mirror.hasAttribute('inert')).toBe(true)
      expect(mirror.textContent).toBe('Engineering (open)')
      expect(auditNativeFind(find!, 'Engineering')).toMatchObject({
        expected: 1,
        expectedOccurrences: 1,
        total: 1,
        realMatches: 1,
        missing: [],
        duplicates: [],
        other: [],
      })
      expect(auditNativeFind(find!, 'Engineering (open)')).toMatchObject({
        expected: 0,
        total: 0,
        other: [],
      })
    })

    it('preserves an explicit aria-label set by React on a sticky plain-text button after click', async () => {
      function ExplicitLabelStickyButton({ department }: { department: string }) {
        const [open, setOpen] = useState(false)
        return (
          <button
            type="button"
            className="explicit-label-sticky-btn"
            aria-label={open ? 'Collapse department' : undefined}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? `${department} (open)` : department}
          </button>
        )
      }

      const explicitCols: ColumnDef<GroupNode>[] = [
        {
          accessorKey: 'department',
          header: 'Department',
          size: 260,
          meta: {
            fixed: true,
            sticky: true,
            findText: (row: Row<GroupNode>) =>
              row.original.rowType === 'department' ? row.original.department : 'Member row',
          } as ColumnMeta<GroupNode>,
          cell: ({ row }) =>
            row.original.rowType === 'department' ? (
              <ExplicitLabelStickyButton department={row.original.department} />
            ) : (
              <IndexedText text="Member row" />
            ),
        },
        {
          accessorKey: 'username',
          header: 'User',
          size: 200,
          meta: { findText: (row: Row<GroupNode>) => (row.original.rowType === 'department' ? '' : `user-${row.original.id}`) } as ColumnMeta<GroupNode>,
          cell: ({ row }) => (row.original.rowType === 'department' ? null : <IndexedText text={`user-${row.original.id}`} />),
        },
      ]

      const grouped = buildGroupedDataset([
        { name: 'Engineering', count: 140 },
        { name: 'Sales', count: 20 },
      ])
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<GroupNode>
          tableId="sticky-explicit-aria-label"
          data={grouped}
          columns={explicitCols}
          displayMode="table"
          getRowId={(row) => row.id}
          getSubRows={(row) => row.subRows}
          isSubheaderRow={(row) => row.original.rowType === 'department'}
          canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
          defaultExpanded
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      act(() => {
        wrap.scrollTop = 1
        wrap.dispatchEvent(new Event('scroll'))
      })
      await settle()

      const overlay = el.querySelector<HTMLElement>('.department-sticky-overlay')!
      expect(overlay).not.toBeNull()
      const btn = overlay.querySelector<HTMLButtonElement>('.explicit-label-sticky-btn')!
      expect(btn.getAttribute('aria-label')).toBe('Engineering')
      expect(btn.getAttribute('data-sp-auto-aria-label')).toBe('Engineering')

      // Click sets explicit aria-label="Collapse department" and text "Engineering (open)".
      act(() => {
        btn.click()
      })
      await settle()

      expect(btn.getAttribute('aria-label')).toBe('Collapse department')
      expect(btn.hasAttribute('data-sp-auto-aria-label')).toBe(false)
      const mirror = btn.querySelector<HTMLSpanElement>('[data-sp-overlay-text]')!
      expect(mirror).not.toBeNull()
      expect(mirror.hasAttribute('inert')).toBe(true)
      expect(mirror.textContent).toBe('Engineering (open)')
      expect(auditNativeFind(find!, 'Engineering')).toMatchObject({
        expected: 1,
        expectedOccurrences: 1,
        total: 1,
        realMatches: 1,
        missing: [],
        duplicates: [],
        other: [],
      })

      // Clicking again removes the explicit aria-label prop, so the automatic label resumes.
      act(() => {
        btn.click()
      })
      await settle()

      expect(btn.getAttribute('aria-label')).toBe('Engineering')
      expect(btn.getAttribute('data-sp-auto-aria-label')).toBe('Engineering')
    })

    it('preserves an explicit aria-label equal to the previous generated label when sticky button text changes', async () => {
      function EqualExplicitLabelStickyButton({ department }: { department: string }) {
        const [open, setOpen] = useState(false)
        return (
          <button
            type="button"
            className="equal-explicit-label-sticky-btn"
            aria-label={open ? department : undefined}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? `${department} (open)` : department}
          </button>
        )
      }

      const equalCols: ColumnDef<GroupNode>[] = [
        {
          accessorKey: 'department',
          header: 'Department',
          size: 260,
          meta: {
            fixed: true,
            sticky: true,
            findText: (row: Row<GroupNode>) =>
              row.original.rowType === 'department' ? row.original.department : 'Member row',
          } as ColumnMeta<GroupNode>,
          cell: ({ row }) =>
            row.original.rowType === 'department' ? (
              <EqualExplicitLabelStickyButton department={row.original.department} />
            ) : (
              <IndexedText text="Member row" />
            ),
        },
        {
          accessorKey: 'username',
          header: 'User',
          size: 200,
          meta: { findText: (row: Row<GroupNode>) => (row.original.rowType === 'department' ? '' : `user-${row.original.id}`) } as ColumnMeta<GroupNode>,
          cell: ({ row }) => (row.original.rowType === 'department' ? null : <IndexedText text={`user-${row.original.id}`} />),
        },
      ]

      const grouped = buildGroupedDataset([
        { name: 'Engineering', count: 140 },
        { name: 'Sales', count: 20 },
      ])
      render(
        <VirtualGridTable<GroupNode>
          tableId="sticky-equal-explicit-aria-label"
          data={grouped}
          columns={equalCols}
          displayMode="table"
          getRowId={(row) => row.id}
          getSubRows={(row) => row.subRows}
          isSubheaderRow={(row) => row.original.rowType === 'department'}
          canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
          defaultExpanded
          nativeFind
        />,
      )

      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      act(() => {
        wrap.scrollTop = 1
        wrap.dispatchEvent(new Event('scroll'))
      })
      await settle()

      const overlay = el.querySelector<HTMLElement>('.department-sticky-overlay')!
      expect(overlay).not.toBeNull()
      const btn = overlay.querySelector<HTMLButtonElement>('.equal-explicit-label-sticky-btn')!
      expect(btn.getAttribute('aria-label')).toBe('Engineering')
      expect(btn.getAttribute('data-sp-auto-aria-label')).toBe('Engineering')

      // Click sets explicit aria-label="Engineering" (same string as generated label) and text "Engineering (open)".
      act(() => {
        btn.click()
      })
      await settle()

      expect(btn.getAttribute('aria-label')).toBe('Engineering')
      expect(btn.hasAttribute('data-sp-auto-aria-label')).toBe(false)
      const mirror = btn.querySelector<HTMLSpanElement>('[data-sp-overlay-text]')!
      expect(mirror).not.toBeNull()
      expect(mirror.textContent).toBe('Engineering (open)')

      // Clicking again removes explicit aria-label so automatic labelling resumes.
      act(() => {
        btn.click()
      })
      await settle()

      expect(btn.getAttribute('aria-label')).toBe('Engineering')
      expect(btn.getAttribute('data-sp-auto-aria-label')).toBe('Engineering')
    })
  })

  describe('beforematch swaps the hit band into real rows', () => {
    it('draws the rows of the band and clears the index copy synchronously on beforematch', async () => {
      withFind(people(5000))
      expect(el.querySelector('[data-row="2561"]')).toBeNull()
      expect(chunk(40).textContent?.split('\n')[1]).toContain('name2561')
      hit(40)
      expect(el.querySelector('[data-row="2561"]')?.textContent).toContain('name2561')
      expect(chunk(40).textContent).toBe('\n'.repeat(63)) // the text left the index immediately
      await settle()
      expect(chunk(40).getAttribute('hidden')).toBe('until-found')
    })

    it('places the real band after its chunk on forward hits and before its chunk on backward hits', async () => {
      withFind(people(5000))
      await hitAndSettle(40)
      const orderOf = (band: number) => {
        const order: string[] = []
        for (const e of el.querySelector('.table-inner')!.children) {
          const k = e.getAttribute('data-sp-chunk')
          if (k !== null && Number(k) >= band - 1 && Number(k) <= band + 1) order.push(`c${k}`)
          else if (e.getAttribute('data-sp-rows') === String(band)) order.push(`rows${band}`)
        }
        return order
      }
      expect(orderOf(40)).toEqual(['c39', 'c40', 'rows40', 'c41'])
      await hitAndSettle(39)
      expect(orderOf(39)).toEqual(['c38', 'rows39', 'c39', 'c40'])
    })

    it('keeps the band real for the next hit on a real row, and releases it when another band is hit', async () => {
      const find = withFind(people(5000))
      await hitAndSettle(40)
      await hitAndSettle(40) // Next on the same band (no change)
      expect([...find().realBands]).toContain(40)
      await hitAndSettle(45)
      expect([...find().realBands]).not.toContain(40)
      expect([...find().realBands]).toContain(45)
      expect(chunk(40).textContent?.split('\n')[0]).toContain('name2560')
    })
  })

  describe('render count, caching, and UI events', () => {
    it('draws only the real rows for a hit: no cell of an index row', async () => {
      withFind(people(5000))
      cellRenders = 0
      await hitAndSettle(50)
      // one render pass of the visible band and the hit band: well below the 5000 rows of the data
      expect(cellRenders).toBeLessThanOrEqual(160)
    })

    it('reuses findCellCache across sorts without recomputing findText for unchanged row objects', () => {
      let findTextCalls = 0
      const countedCols: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: 'Name',
          size: 200,
          meta: {
            fixed: true,
            findText: (row: Row<Person>) => {
              findTextCalls++
              return row.original.name
            },
          } as ColumnMeta<Person>,
          cell: ({ row }) => <IndexedText text={row.original.name} />,
        },
        { accessorKey: 'score', header: 'Score', size: 100 },
      ]
      const dataset = people(200)
      render(
        <VirtualGridTable<Person>
          tableId="cache-sort"
          data={dataset}
          columns={countedCols}
          displayMode="table"
          sorting={[]}
          onSortingChange={() => {}}
          nativeFind
        />,
      )
      expect(findTextCalls).toBe(200)

      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="cache-sort"
            data={dataset}
            columns={countedCols}
            displayMode="table"
            sorting={[{ id: 'score', desc: true }]}
            onSortingChange={() => {}}
            nativeFind
          />,
        )
      })
      // Sorting copies TanStack Row wrappers, but row.original stays identical so findCellCache hits 100%.
      expect(findTextCalls).toBe(200)
    })

    it('invalidates findCellCache when filtering shifts row.index for stable record objects', () => {
      type IndexedRec = { id: string }
      const stableRecords: IndexedRec[] = Array.from({ length: 220 }, (_, i) => ({ id: `record-${i}` }))
      const indexedCols: ColumnDef<IndexedRec>[] = [
        {
          id: 'label',
          header: 'Label',
          size: 240,
          meta: {
            findText: (row: Row<IndexedRec>) => `${row.original.id} index ${row.index}`,
          } as ColumnMeta<IndexedRec>,
          cell: ({ row }) => <IndexedText text={`${row.original.id} index ${row.index}`} />,
        },
      ]
      let find: NativeFind | null = null
      render(
        <VirtualGridTable<IndexedRec>
          tableId="cache-filter-index"
          data={stableRecords}
          columns={indexedCols}
          getRowId={(r) => r.id}
          displayMode="table"
          rowsPerChunk={64}
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      expect(lines(2)[1]).toEqual(['record-129 index 129'])
      expect(auditNativeFind(find!, 'record-129 index 129')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], corrupt: [] })

      // Drop the first record while keeping the exact same object references for records 1..219.
      const filtered = stableRecords.slice(1)
      act(() => {
        root!.render(
          <VirtualGridTable<IndexedRec>
            tableId="cache-filter-index"
            data={filtered}
            columns={indexedCols}
            getRowId={(r) => r.id}
            displayMode="table"
            rowsPerChunk={64}
            nativeFind
            onFind={(f) => (find = f)}
          />,
        )
      })

      expect(lines(2)[0]).toEqual(['record-129 index 128'])
      expect(auditNativeFind(find!, 'record-129 index 128')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], corrupt: [] })
      expect(auditNativeFind(find!, 'record-129 index 129')).toMatchObject({ expected: 0, total: 0, missing: [], duplicates: [], corrupt: [] })
    })

    it('does not build the index again for a hit, hover, resize hover, scroll, or parent render with inline onFind', async () => {
      let builds = 0
      const data = people(250)
      render(table(data, { onFind: (f) => { if (f) builds++ } }))
      expect(builds).toBe(1)
      await hitAndSettle(2)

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
      await settle()
      act(() => root!.render(table(data, { onFind: (f) => { if (f) builds++ } })))
      expect(builds).toBe(1)
    })
  })

  it('builds the index again, in the new order, after a sort', () => {
    const sorted: SortingState = [{ id: 'score', desc: true }]
    render(table(people(250), { sorting: [] }))
    const before = lines(2)[0][0]
    act(() => root!.render(table(people(250), { sorting: sorted, onSortingChange: () => {} })))
    expect(lines(2)[0][0]).not.toBe(before)
    const scores = [1, 2, 3].flatMap((k) => lines(k).map((l) => Number(l[1].split(' ')[0])))
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
  })

  it('handles sorting and shrinking data below the pinned band while pin is active', async () => {
    let find: NativeFind | null = null
    render(table(people(250), { onFind: (f) => (find = f) }))
    await hitAndSettle(3)
    expect(el.querySelector('[data-row="192"]')).not.toBeNull()

    // Shrink to 5 rows while pin === 3 is active.
    act(() =>
      root!.render(
        table(people(5), {
          sorting: [{ id: 'score', desc: true }],
          onSortingChange: () => {},
          onFind: (f) => (find = f),
        }),
      ),
    )
    await settle()
    expect(find!.chunkCount).toBe(1)
    expect(realRows()).toEqual([0, 1, 2, 3, 4])
    expect(el.querySelector('[data-row="192"]')).toBeNull()
    expect(auditNativeFind(find!, 'pts')).toMatchObject({ expected: 5, total: 5, missing: [], duplicates: [], corrupt: [] })
  })

  it('builds the index again for a filter or new data', () => {
    let find: NativeFind | null = null
    const onFind = (f: NativeFind | null) => (find = f)
    render(table(people(250), { onFind }))
    expect(find!.chunkCount).toBe(4)
    act(() => root!.render(table(people(250).filter((p) => p.city === 'Oslo'), { onFind })))
    expect(find!.chunkCount).toBe(2) // 125 rows left
    expect(lines(1).every((l) => l[2] === 'Oslo' || l[0] === '')).toBe(true)
    act(() => root!.render(table(people(30, 1000), { onFind })))
    expect(realRows().length).toBeLessThanOrEqual(30)
    expect(el.querySelector('[data-row="0"]')?.textContent).toContain('name1000')
  })

  it('stays exact after a sort and a hit', async () => {
    let find: NativeFind | null = null
    render(table(people(250), { sorting: [{ id: 'score', desc: true }], onSortingChange: () => {}, onFind: (f) => (find = f) }))
    await hitAndSettle(3)
    for (const q of ['name2', 'pts', '49 pts', 'Oslo']) {
      const a = auditNativeFind(find!, q)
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
    expect(auditNativeFind(find!, 'group closed')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [] })
    expect(auditNativeFind(find!, 'group open')).toMatchObject({ expected: 0, total: 0 })

    // Toggle expanded state on row 0: findCellCache must not serve stale "closed" text.
    act(() => {
      el.querySelector<HTMLButtonElement>('[data-row="0"] .toggle')!.click()
    })
    expect(el.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')).toHaveLength(3) // 151 rows at 64 rows per chunk
    expect(auditNativeFind(find!, 'group open')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [] })
    expect(auditNativeFind(find!, 'group closed')).toMatchObject({ expected: 0, total: 0 })
  })

  it('has no column in the index and creates no per-row chunks when all columns are real', () => {
    withFind(people(30))
    expect(el.querySelector('[data-row="1"]')?.querySelectorAll('.td')).toHaveLength(3)
    expect(el.querySelectorAll('[data-sp-row]')).toHaveLength(0)
  })

  describe('skeleton loaders and fast-scroll backdrop', () => {
    const assertSkeletonSubtreeInertAndTextFree = (container: Element) => {
      const elements = [container, ...Array.from(container.querySelectorAll('*'))]
      expect(elements.length).toBeGreaterThan(1)
      for (const node of elements) {
        expect(node.getAttribute('aria-hidden'), node.className).toBe('true')
        expect(node.hasAttribute('inert'), node.className).toBe(true)
        for (const child of Array.from(node.childNodes)) {
          expect(child.nodeType).not.toBe(Node.TEXT_NODE)
        }
      }
      expect(container.textContent).toBe('')
    }

    it('renders bounded inert text-free skeleton rows in table mode when isLoading is true', () => {
      const shapedColumns: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: 'Name',
          size: 220,
          meta: { fixed: true, sticky: true, skeleton: 'user' } as ColumnMeta<Person>,
        },
        {
          accessorKey: 'score',
          header: 'Score',
          size: 110,
          meta: { numeric: true } as ColumnMeta<Person>,
        },
        {
          accessorKey: 'city',
          header: 'Status',
          size: 140,
          meta: { skeleton: 'pill' } as ColumnMeta<Person>,
        },
      ]

      render(
        <VirtualGridTable<Person>
          tableId="loading-table"
          data={[]}
          columns={shapedColumns}
          displayMode="table"
          isLoading
          nativeFind
        />,
      )

      // Header stays visible while loading skeleton rows fill the viewport.
      const headerRow = el.querySelector<HTMLElement>('.header-row')!
      expect(headerRow).not.toBeNull()
      const loadingHost = el.querySelector<HTMLElement>('[data-skeleton-loading="true"]')!
      expect(loadingHost).not.toBeNull()
      assertSkeletonSubtreeInertAndTextFree(loadingHost)

      const skeletonRows = loadingHost.querySelectorAll<HTMLElement>('[data-skeleton-row="true"]')
      expect(skeletonRows.length).toBeGreaterThanOrEqual(8)
      expect(skeletonRows.length).toBeLessThanOrEqual(28)
      expect(skeletonRows[0].style.gridTemplateColumns).toBe(headerRow.style.gridTemplateColumns)
      expect(loadingHost.querySelector('.skeleton-avatar')).not.toBeNull()
      expect(loadingHost.querySelector('.skeleton-pill')).not.toBeNull()
      expect(loadingHost.querySelector('.skeleton-bar-numeric')).not.toBeNull()
      // No real rows or backdrop double layer while loading.
      expect(el.querySelectorAll('[data-row]')).toHaveLength(0)
      expect(el.querySelector('[data-skeleton-backdrop]')).toBeNull()

      // Custom skeletonRowCount overrides the default viewport count.
      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="loading-table"
            data={[]}
            columns={shapedColumns}
            displayMode="table"
            isLoading
            skeletonRowCount={5}
            nativeFind
          />,
        )
      })
      expect(el.querySelectorAll('[data-skeleton-loading="true"] [data-skeleton-row="true"]')).toHaveLength(5)
    })

    it('renders bounded inert text-free skeleton cards in card mode when isLoading is true', () => {
      const cardColumns: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: 'Name',
          size: 200,
          meta: { skeleton: 'user' } as ColumnMeta<Person>,
        },
        {
          accessorKey: 'score',
          header: 'Score',
          size: 100,
          meta: { numeric: true } as ColumnMeta<Person>,
        },
        {
          accessorKey: 'city',
          header: 'Status',
          size: 140,
          meta: { skeleton: 'pill' } as ColumnMeta<Person>,
        },
      ]
      render(
        <VirtualGridTable<Person>
          tableId="loading-cards"
          data={[]}
          columns={cardColumns}
          displayMode="card"
          isLoading
          nativeFind
        />,
      )

      expect(el.querySelector('.card-wrap')?.getAttribute('aria-busy')).toBe('true')
      const loadingHost = el.querySelector<HTMLElement>('[data-skeleton-loading="true"]')!
      expect(loadingHost).not.toBeNull()
      assertSkeletonSubtreeInertAndTextFree(loadingHost)

      const skeletonCards = loadingHost.querySelectorAll<HTMLElement>('[data-skeleton-card="true"]')
      expect(skeletonCards.length).toBeGreaterThanOrEqual(4)
      expect(skeletonCards.length).toBeLessThanOrEqual(120)
      expect(loadingHost.querySelector('.skeleton-card-user')).not.toBeNull()
      expect(loadingHost.querySelector('.skeleton-card-avatar')).not.toBeNull()
      expect(loadingHost.querySelector('.skeleton-bar-primary')).not.toBeNull()
      expect(loadingHost.querySelector('.skeleton-bar-secondary')).not.toBeNull()
      expect(loadingHost.querySelector('.skeleton-card-pill')).not.toBeNull()
      expect(el.querySelectorAll('[data-row]')).toHaveLength(0)
      expect(el.querySelector('[data-skeleton-backdrop]')).toBeNull()

      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="loading-cards"
            data={[]}
            columns={cardColumns}
            displayMode="card"
            isLoading
            skeletonRowCount={3}
            nativeFind
          />,
        )
      })
      expect(el.querySelectorAll('[data-skeleton-loading="true"] [data-skeleton-card="true"]')).toHaveLength(3)
    })

    it('renders skeleton rows or cards for unloaded row indices via isRowLoaded while keeping native Find exact', () => {
      const dataset = people(40)
      const isRowLoaded = (index: number) => index % 2 === 0
      let find: NativeFind | null = null

      render(
        <VirtualGridTable<Person>
          tableId="partial-loaded-table"
          data={dataset}
          columns={columns}
          displayMode="table"
          isRowLoaded={isRowLoaded}
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const loadedRow = el.querySelector<HTMLElement>('[data-row="0"]')!
      const unloadedRow = el.querySelector<HTMLElement>('[data-skeleton-index="1"]')!
      expect(loadedRow).not.toBeNull()
      expect(loadedRow.hasAttribute('data-skeleton-row')).toBe(false)
      expect(loadedRow.textContent).toContain('name0')

      expect(unloadedRow).not.toBeNull()
      expect(unloadedRow.hasAttribute('data-row')).toBe(false)
      expect(unloadedRow.getAttribute('data-skeleton-row')).toBe('true')
      assertSkeletonSubtreeInertAndTextFree(unloadedRow)

      // Loaded row matches once; unloaded row (index 7, no substring collisions) produces zero matches and zero audit errors.
      const unloadedRow7 = el.querySelector<HTMLElement>('[data-skeleton-index="7"]')!
      expect(unloadedRow7.hasAttribute('data-row')).toBe(false)
      expect(unloadedRow7.getAttribute('data-skeleton-row')).toBe('true')
      expect(auditNativeFind(find!, 'name0')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], extra: [], corrupt: [], other: [] })
      expect(auditNativeFind(find!, 'name7')).toMatchObject({ expected: 0, total: 0, missing: [], duplicates: [], extra: [], corrupt: [], other: [] })
      expect(auditNativeFind(find!, 'name1')).toMatchObject({ expected: 5, total: 5, missing: [], duplicates: [], extra: [], corrupt: [], other: [] })

      // Verify card mode supports isRowLoaded in the same way.
      act(() => root!.unmount())
      el.remove()

      let cardFind: NativeFind | null = null
      render(
        <VirtualGridTable<Person>
          tableId="partial-loaded-cards"
          data={dataset}
          columns={columns}
          displayMode="card"
          isRowLoaded={isRowLoaded}
          nativeFind
          onFind={(f) => (cardFind = f)}
        />,
      )

      const loadedCard = el.querySelector<HTMLElement>('[data-row="0"]')!
      const unloadedCard = el.querySelector<HTMLElement>('[data-skeleton-index="1"]')!
      expect(loadedCard.hasAttribute('data-skeleton-card')).toBe(false)
      expect(loadedCard.textContent).toContain('name0')
      expect(unloadedCard.hasAttribute('data-row')).toBe(false)
      expect(unloadedCard.getAttribute('data-skeleton-card')).toBe('true')
      assertSkeletonSubtreeInertAndTextFree(unloadedCard)
      expect(auditNativeFind(cardFind!, 'name0')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], extra: [], corrupt: [], other: [] })
      expect(auditNativeFind(cardFind!, 'name7')).toMatchObject({ expected: 0, total: 0, missing: [], duplicates: [], extra: [], corrupt: [], other: [] })
      expect(auditNativeFind(cardFind!, 'name1')).toMatchObject({ expected: 5, total: 5, missing: [], duplicates: [], extra: [], corrupt: [], other: [] })
    })

    it('renders a viewport-bounded inert fast-scroll skeleton backdrop in table and card modes without affecting audit counts', () => {
      const find = withFind(people(5000))

      const tableBackdrop = el.querySelector<HTMLElement>('[data-skeleton-backdrop="table"]')!
      expect(tableBackdrop).not.toBeNull()
      assertSkeletonSubtreeInertAndTextFree(tableBackdrop)

      const backdropRows = tableBackdrop.querySelectorAll('[data-skeleton-row="true"]')
      expect(backdropRows.length).toBeGreaterThanOrEqual(16)
      expect(backdropRows.length).toBeLessThanOrEqual(120)

      for (const q of ['name0', 'name4999', 'Oslo', 'pts']) {
        const audit = auditNativeFind(find(), q)
        expect([audit.missing, audit.duplicates, audit.extra, audit.other, audit.corrupt], q).toEqual([[], [], [], [], []])
        expect(audit.total, q).toBe(audit.expectedOccurrences)
      }

      act(() => root!.unmount())
      el.remove()

      let cardFind: NativeFind | null = null
      render(
        <VirtualGridTable<Person>
          tableId="card-backdrop-test"
          data={people(400)}
          columns={columns}
          displayMode="card"
          nativeFind
          onFind={(f) => (cardFind = f)}
        />,
      )

      const cardBackdrop = el.querySelector<HTMLElement>('[data-skeleton-backdrop="card"]')!
      expect(cardBackdrop).not.toBeNull()
      assertSkeletonSubtreeInertAndTextFree(cardBackdrop)

      const backdropCards = cardBackdrop.querySelectorAll('[data-skeleton-card="true"]')
      expect(backdropCards.length).toBeGreaterThanOrEqual(6)
      expect(backdropCards.length).toBeLessThanOrEqual(120)

      const cardAudit = auditNativeFind(cardFind!, 'name399')
      expect(cardAudit).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], extra: [], other: [], corrupt: [] })
    })

    it('clears inert and aria-busy when card mode transitions from isLoading to ready and keeps buttons and native Find active', () => {
      const clicked: string[] = []
      const interactiveColumns: ColumnDef<Person>[] = [
        {
          accessorKey: 'name',
          header: 'Name',
          size: 200,
          meta: { skeleton: 'user', findText: (row) => row.original.name } as ColumnMeta<Person>,
          cell: ({ row }) => (
            <button type="button" className="card-action-btn" onClick={() => clicked.push(row.original.name)}>
              <IndexedText text={row.original.name} />
            </button>
          ),
        },
        {
          accessorKey: 'city',
          header: 'City',
          size: 140,
        },
      ]
      const dataset: Person[] = [
        { id: 0, name: 'UniqueCardAlpha', city: 'Oslo', score: 10 },
        { id: 1, name: 'UniqueCardBravo', city: 'Riga', score: 20 },
      ]
      let find: NativeFind | null = null

      render(
        <VirtualGridTable<Person>
          tableId="card-loading-to-ready"
          data={[]}
          columns={interactiveColumns}
          displayMode="card"
          isLoading
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      const cardWrap = el.querySelector<HTMLElement>('.card-wrap')!
      expect(cardWrap.getAttribute('aria-busy')).toBe('true')
      expect(el.querySelector('[data-skeleton-loading="true"]')?.hasAttribute('inert')).toBe(true)

      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="card-loading-to-ready"
            data={dataset}
            columns={interactiveColumns}
            displayMode="card"
            isLoading={false}
            nativeFind
            onFind={(f) => (find = f)}
          />,
        )
      })

      expect(cardWrap.hasAttribute('aria-busy')).toBe(false)
      const liveHost = el.querySelector<HTMLElement>('.card-groups-virtual')!
      expect(liveHost).not.toBeNull()
      expect(liveHost.hasAttribute('inert')).toBe(false)
      expect(liveHost.closest('[inert]')).toBeNull()

      const actionBtn = el.querySelector<HTMLButtonElement>('[data-row="0"] .card-action-btn')!
      expect(actionBtn).not.toBeNull()
      expect(actionBtn.closest('[inert]')).toBeNull()
      act(() => {
        actionBtn.click()
      })
      expect(clicked).toEqual(['UniqueCardAlpha'])

      expect(find).not.toBeNull()
      expect(auditNativeFind(find!, 'UniqueCardAlpha')).toMatchObject({
        expected: 1,
        expectedOccurrences: 1,
        findable: 1,
        total: 1,
        realMatches: 1,
        missing: [],
        duplicates: [],
        extra: [],
        other: [],
        corrupt: [],
      })
      expect(auditNativeFind(find!, 'UniqueCardBravo')).toMatchObject({
        expected: 1,
        expectedOccurrences: 1,
        findable: 1,
        total: 1,
        missing: [],
        duplicates: [],
        extra: [],
        other: [],
        corrupt: [],
      })
    })

    it('sets aria-busy on table-wrap while isLoading is true and clears it when ready', () => {
      const dataset = people(10)
      render(
        <VirtualGridTable<Person>
          tableId="table-aria-busy"
          data={[]}
          columns={columns}
          displayMode="table"
          isLoading
          nativeFind
        />,
      )

      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      expect(wrap.getAttribute('aria-busy')).toBe('true')

      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="table-aria-busy"
            data={dataset}
            columns={columns}
            displayMode="table"
            isLoading={false}
            nativeFind
          />,
        )
      })

      expect(wrap.hasAttribute('aria-busy')).toBe(false)
    })

    it('mounts a fresh non-inert row and card when isRowLoaded flips from false to true in both nativeFind modes', () => {
      const dataset: Person[] = [
        { id: 0, name: 'RowZeroLoaded', city: 'Oslo', score: 10 },
        { id: 1, name: 'RowOneArrived', city: 'Riga', score: 20 },
        { id: 2, name: 'RowTwoLoaded', city: 'Oslo', score: 30 },
      ]

      for (const mode of ['table', 'card'] as const) {
        for (const useNativeFind of [false, true]) {
          let find: NativeFind | null = null
          const clicked: string[] = []
          const testColumns: ColumnDef<Person>[] = [
            {
              accessorKey: 'name',
              header: 'Name',
              size: 200,
              meta: { findText: (row) => row.original.name } as ColumnMeta<Person>,
              cell: ({ row }) => (
                <button type="button" className="row-btn" onClick={() => clicked.push(row.original.name)}>
                  <IndexedText text={row.original.name} />
                </button>
              ),
            },
            { accessorKey: 'city', header: 'City', size: 140 },
          ]

          const initiallyLoaded = (index: number) => index !== 1
          render(
            <VirtualGridTable<Person>
              tableId={`flip-${mode}-${useNativeFind}`}
              data={dataset}
              columns={testColumns}
              displayMode={mode}
              isRowLoaded={initiallyLoaded}
              nativeFind={useNativeFind}
              onFind={(f) => (find = f)}
            />,
          )

          const skeletonEl = el.querySelector<HTMLElement>('[data-skeleton-index="1"]')!
          expect(skeletonEl).not.toBeNull()
          expect(skeletonEl.hasAttribute('inert')).toBe(true)
          expect(el.querySelector('[data-row="1"]')).toBeNull()
          if (useNativeFind) {
            expect(auditNativeFind(find!, 'RowOneArrived')).toMatchObject({ expected: 0, total: 0, missing: [], extra: [], corrupt: [] })
          }

          // Flip row 1 from unloaded to loaded with a new callback reference while row 1 stays mounted.
          const allLoaded = () => true
          act(() => {
            root!.render(
              <VirtualGridTable<Person>
                tableId={`flip-${mode}-${useNativeFind}`}
                data={dataset}
                columns={testColumns}
                displayMode={mode}
                isRowLoaded={allLoaded}
                nativeFind={useNativeFind}
                onFind={(f) => (find = f)}
              />,
            )
          })

          const liveEl = el.querySelector<HTMLElement>('[data-row="1"]')!
          expect(liveEl).not.toBeNull()
          expect(liveEl).not.toBe(skeletonEl)
          expect(liveEl.hasAttribute('inert')).toBe(false)
          expect(liveEl.closest('[inert]')).toBeNull()
          expect(liveEl.querySelectorAll('[inert]')).toHaveLength(0)

          const btn = liveEl.querySelector<HTMLButtonElement>('.row-btn')!
          expect(btn).not.toBeNull()
          expect(btn.closest('[inert]')).toBeNull()
          act(() => {
            btn.click()
          })
          expect(clicked).toEqual(['RowOneArrived'])

          if (useNativeFind) {
            expect(auditNativeFind(find!, 'RowOneArrived')).toMatchObject({
              expected: 1,
              expectedOccurrences: 1,
              findable: 1,
              total: 1,
              realMatches: 1,
              missing: [],
              duplicates: [],
              extra: [],
              other: [],
              corrupt: [],
            })
          }

          act(() => root!.unmount())
          el.remove()
        }
      }
    })

    it('suppresses the sticky group overlay while the active group row is unloaded and reveals it once loaded', async () => {
      const grouped = buildGroupedDataset([
        { name: 'Engineering', count: 40 },
        { name: 'Sales', count: 20 },
      ])
      const groupUnloaded = (index: number) => index !== 0

      render(
        <VirtualGridTable<GroupNode>
          tableId="sticky-unloaded-group"
          data={grouped}
          columns={groupColumns}
          displayMode="table"
          getRowId={(row) => row.id}
          getSubRows={(row) => row.subRows}
          isSubheaderRow={(row) => row.original.rowType === 'department'}
          canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
          defaultExpanded
          isRowLoaded={groupUnloaded}
          nativeFind
        />,
      )

      const wrap = el.querySelector<HTMLElement>('.table-wrap')!
      act(() => {
        wrap.scrollTop = 120
        wrap.dispatchEvent(new Event('scroll'))
      })
      await settle()

      // Active group row 0 is unloaded, so the sticky overlay must not expose its data or toggle.
      expect(el.querySelector('.department-sticky-overlay')).toBeNull()

      // Once row 0 loads, the sticky overlay appears immediately while scrolled past row 0.
      const allLoaded = () => true
      act(() => {
        root!.render(
          <VirtualGridTable<GroupNode>
            tableId="sticky-unloaded-group"
            data={grouped}
            columns={groupColumns}
            displayMode="table"
            getRowId={(row) => row.id}
            getSubRows={(row) => row.subRows}
            isSubheaderRow={(row) => row.original.rowType === 'department'}
            canSubheaderStick={(row) => row.original.rowType === 'department' && row.getIsExpanded()}
            defaultExpanded
            isRowLoaded={allLoaded}
            nativeFind
          />,
        )
      })

      const overlay = el.querySelector<HTMLElement>('.department-sticky-overlay')
      expect(overlay).not.toBeNull()
      expect(overlay!.textContent).toContain('Engineering')
      expect(overlay!.querySelector('.group-toggle')?.closest('[inert]')).toBeNull()
    })

    it('keeps unloaded skeleton rows free of text nodes and [data-sp-chunk] descendants in wide tables with omitted columns', () => {
      mockViewportWidth = 400
      const colCount = 12
      const wideCols: ColumnDef<WideRow>[] = Array.from({ length: colCount }, (_, c) => ({
        id: `c${c}`,
        header: `Col ${c}`,
        size: 180,
        meta: {
          fixed: true,
          sticky: c === 0,
          findText: (row) => row.original.cols[c],
        } as ColumnMeta<WideRow>,
        cell: ({ row }) => <IndexedText text={row.original.cols[c]} />,
      }))
      const wideRows: WideRow[] = Array.from({ length: 20 }, (_, r) => ({
        id: r,
        cols: Array.from({ length: colCount }, (_, c) => `w${r}col${c}end`),
      }))
      let find: NativeFind | null = null
      const isRowLoaded = (index: number) => index !== 1

      render(
        <VirtualGridTable<WideRow>
          tableId="wide-unloaded-skeleton"
          data={wideRows}
          columns={wideCols}
          displayMode="table"
          isRowLoaded={isRowLoaded}
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      // Confirm horizontal virtualisation actually omits columns in this viewport.
      expect(el.querySelectorAll('[data-row="0"] .td').length).toBeLessThan(colCount)

      // Unloaded row 1 must have no data-row, zero [data-sp-chunk] descendants, and zero text nodes.
      expect(el.querySelector('[data-row="1"]')).toBeNull()
      const unloadedSkeleton = el.querySelector<HTMLElement>('[data-skeleton-index="1"]')!
      expect(unloadedSkeleton).not.toBeNull()
      expect(unloadedSkeleton.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
      assertSkeletonSubtreeInertAndTextFree(unloadedSkeleton)

      // Loaded row omitted column is findable once; unloaded row omitted column produces zero matches.
      expect(auditNativeFind(find!, 'w0col11end')).toMatchObject({
        expected: 1,
        total: 1,
        missing: [],
        duplicates: [],
        extra: [],
        other: [],
        corrupt: [],
      })
      expect(auditNativeFind(find!, 'w1col11end')).toMatchObject({
        expected: 0,
        total: 0,
        missing: [],
        duplicates: [],
        extra: [],
        other: [],
        corrupt: [],
      })
    })

    it('covers a tall 1,000 px viewport with 20 px rows for default loading and backdrop skeleton counts', () => {
      mockViewportHeight = 1000
      const dataset = people(200)

      render(
        <VirtualGridTable<Person>
          tableId="tall-viewport-loading"
          data={[]}
          columns={columns}
          displayMode="table"
          rowHeight={20}
          isLoading
          nativeFind
        />,
      )

      const loadingRows = el.querySelectorAll('[data-skeleton-loading="true"] [data-skeleton-row="true"]')
      // 1,000 px viewport minus 20 px header = 980 px body -> ceil(980 / 20) + 1 = 50 rows (full coverage).
      expect(loadingRows.length).toBeGreaterThanOrEqual(50)

      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="tall-viewport-loading"
            data={dataset}
            columns={columns}
            displayMode="table"
            rowHeight={20}
            isLoading={false}
            nativeFind
          />,
        )
      })

      const backdropRows = el.querySelectorAll('[data-skeleton-backdrop="table"] [data-skeleton-row="true"]')
      expect(backdropRows.length).toBeGreaterThanOrEqual(50)

      // Tall wide card viewport covers >= 1,000 px with short 1-row cards (56.88 px card + 10 px gap + 25.6 px padding).
      act(() => root!.unmount())
      el.remove()
      mockViewportWidth = 1400
      const shortCardHeight = 56.88
      const cardGap = 10
      const cardStackOuterPadding = 25.6
      const stackHeight = (count: number) => count * shortCardHeight + Math.max(0, count - 1) * cardGap + cardStackOuterPadding
      render(
        <VirtualGridTable<Person>
          tableId="tall-viewport-cards"
          data={[]}
          columns={columns}
          displayMode="card"
          isLoading
          nativeFind
        />,
      )
      const loadingCards = el.querySelectorAll('[data-skeleton-loading="true"] [data-skeleton-card="true"]')
      expect(stackHeight(loadingCards.length)).toBeGreaterThanOrEqual(1000)

      act(() => {
        root!.render(
          <VirtualGridTable<Person>
            tableId="tall-viewport-cards"
            data={dataset}
            columns={columns}
            displayMode="card"
            isLoading={false}
            nativeFind
          />,
        )
      })
      const backdropCards = el.querySelectorAll('[data-skeleton-backdrop="card"] [data-skeleton-card="true"]')
      expect(stackHeight(backdropCards.length)).toBeGreaterThanOrEqual(1000)

      // 4K tall viewport (1,400 x 2,160 px) also leaves zero bottom gap.
      act(() => root!.unmount())
      el.remove()
      mockViewportHeight = 2160
      mockViewportWidth = 1400
      render(
        <VirtualGridTable<Person>
          tableId="tall-4k-viewport-cards"
          data={[]}
          columns={columns}
          displayMode="card"
          isLoading
          nativeFind
        />,
      )
      const loadingCards4k = el.querySelectorAll('[data-skeleton-loading="true"] [data-skeleton-card="true"]')
      expect(stackHeight(loadingCards4k.length)).toBeGreaterThanOrEqual(2160)
    })

    it('keeps loaded neighbour omitted columns in ascending DOM row order when a middle row is unloaded', () => {
      mockViewportWidth = 400
      const colCount = 12
      const wideCols: ColumnDef<WideRow>[] = Array.from({ length: colCount }, (_, c) => ({
        id: `c${c}`,
        header: `Col ${c}`,
        size: 180,
        meta: {
          fixed: true,
          sticky: c === 0,
          findText: (row) => row.original.cols[c],
        } as ColumnMeta<WideRow>,
        cell: ({ row }) => <IndexedText text={row.original.cols[c]} />,
      }))
      const wideRows: WideRow[] = Array.from({ length: 10 }, (_, r) => ({
        id: r,
        cols: Array.from({ length: colCount }, (_, c) => {
          if (r === 0 && c === 0) return 'w0col0 SHARED_TERM'
          if (r === 2 && c === 11) return 'w2col11 SHARED_TERM'
          return `w${r}col${c}end`
        }),
      }))
      let find: NativeFind | null = null
      const isRowLoaded = (index: number) => index !== 1

      render(
        <VirtualGridTable<WideRow>
          tableId="wide-unloaded-order"
          data={wideRows}
          columns={wideCols}
          displayMode="table"
          isRowLoaded={isRowLoaded}
          nativeFind
          onFind={(f) => (find = f)}
        />,
      )

      // Confirm columns are omitted horizontally in this viewport.
      expect(el.querySelectorAll('[data-row="0"] .td').length).toBeLessThan(colCount)

      // Shared band 0 chunk must stay empty of omitted text so row 2 omitted text does not jump before row 0.
      const bandChunk0 = el.querySelector<HTMLElement>('[data-sp-chunk="0"]:not([data-sp-row])')!
      expect(bandChunk0).not.toBeNull()
      expect(bandChunk0.textContent?.trim()).toBe('')

      // Loaded rows 0 and 2 keep their omitted runs inside their own [data-row] elements.
      const row0 = el.querySelector<HTMLElement>('[data-row="0"]')!
      const row2 = el.querySelector<HTMLElement>('[data-row="2"]')!
      const row0Run = row0.querySelector<HTMLElement>('[data-sp-row="0"]')!
      const row2Run = row2.querySelector<HTMLElement>('[data-sp-row="2"]')!
      expect(row0Run).not.toBeNull()
      expect(row2Run).not.toBeNull()
      expect(row0Run.textContent).toContain('w0col11end')
      expect(row2Run.textContent).toContain('w2col11 SHARED_TERM')

      // Unloaded row 1 skeleton remains clean.
      const unloadedSkeleton = el.querySelector<HTMLElement>('[data-skeleton-index="1"]')!
      expect(unloadedSkeleton.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)

      // Document order of SHARED_TERM matches must be row 0 visible cell before row 2 omitted run.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const matchNodes: Text[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node as Text).data.includes('SHARED_TERM')) {
          matchNodes.push(node as Text)
        }
      }
      expect(matchNodes).toHaveLength(2)
      expect(row0.contains(matchNodes[0])).toBe(true)
      expect(row2Run.contains(matchNodes[1])).toBe(true)
      expect(matchNodes[0].compareDocumentPosition(matchNodes[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      expect(auditNativeFind(find!, 'SHARED_TERM')).toMatchObject({
        expected: 2,
        total: 2,
        missing: [],
        duplicates: [],
        extra: [],
        other: [],
        corrupt: [],
      })
    })

    it('uses disjoint React keys so live id "skeleton-7" and unloaded id "7" never collide in card or table mode', () => {
      type StringIdRow = { id: string; name: string; city: string; score: number }
      const rowsData: StringIdRow[] = [
        { id: 'skeleton-7', name: 'Live Row', city: 'London', score: 91 },
        { id: '7', name: 'Unloaded Row', city: 'Bangkok', score: 42 },
      ]
      const stringIdCols: ColumnDef<StringIdRow>[] = [
        { accessorKey: 'name', header: 'Name', size: 180, cell: ({ row }) => <IndexedText text={row.original.name} /> },
        { accessorKey: 'city', header: 'City', size: 140, cell: ({ row }) => <IndexedText text={row.original.city} /> },
        {
          accessorKey: 'score',
          header: 'Score',
          size: 100,
          meta: { numeric: true } as ColumnMeta<StringIdRow>,
          cell: ({ row }) => <IndexedText text={String(row.original.score)} />,
        },
      ]
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        render(
          <VirtualGridTable<StringIdRow>
            tableId="disjoint-card-keys"
            data={rowsData}
            columns={stringIdCols}
            getRowId={(row) => row.id}
            displayMode="card"
            isRowLoaded={(index) => index !== 1}
            nativeFind
          />,
        )

        expect(el.querySelector('[data-row="0"]')?.textContent).toContain('Live Row')
        expect(el.querySelector('[data-skeleton-index="1"]')).not.toBeNull()

        act(() => {
          root!.render(
            <VirtualGridTable<StringIdRow>
              tableId="disjoint-table-keys"
              data={rowsData}
              columns={stringIdCols}
              getRowId={(row) => row.id}
              displayMode="table"
              isRowLoaded={(index) => index !== 1}
              nativeFind
            />,
          )
        })

        expect(el.querySelector('[data-row="0"]')?.textContent).toContain('Live Row')
        expect(el.querySelector('[data-skeleton-index="1"]')).not.toBeNull()

        const keyWarnings = errorSpy.mock.calls.filter((args) =>
          args.some((arg) => typeof arg === 'string' && arg.toLowerCase().includes('same key')),
        )
        expect(keyWarnings).toHaveLength(0)
      } finally {
        errorSpy.mockRestore()
      }
    })

    it('pins sticky skeleton cells with position: sticky and matching sticky left offsets across loading, unloaded, and backdrop rows', async () => {
      const fsSpecifier = 'node:fs'
      const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
        readFileSync: (path: string, encoding: 'utf8') => string
      }
      const stylesCss = fsMod.readFileSync('src/components/virtual-grid.css', 'utf8')
      const stickyColMatch = /\.sticky-col\s*\{([^}]*)\}/.exec(stylesCss)
      const skeletonTdMatch = /\.skeleton-td\s*\{([^}]*)\}/.exec(stylesCss)
      const stickySkeletonMatch = /\.skeleton-td\.sticky-col\s*\{([^}]*)\}/.exec(stylesCss)
      expect(stickyColMatch).not.toBeNull()
      expect(skeletonTdMatch).not.toBeNull()
      expect(stickySkeletonMatch).not.toBeNull()
      expect(stickySkeletonMatch!.index).toBeGreaterThan(skeletonTdMatch!.index)
      expect(stickySkeletonMatch![1]).toMatch(/position:\s*sticky\b/)
      expect(stickySkeletonMatch![1]).toMatch(/inset-inline-start:\s*var\(--sticky-left/)

      const styleEl = document.createElement('style')
      styleEl.textContent = `${stickyColMatch![0]}\n${skeletonTdMatch![0]}\n${stickySkeletonMatch![0]}`
      document.head.append(styleEl)

      try {
        const stickyColumns: ColumnDef<Person>[] = [
          { accessorKey: 'name', header: 'Name', size: 180, meta: { fixed: true, sticky: true } as ColumnMeta<Person> },
          { accessorKey: 'city', header: 'City', size: 140, meta: { fixed: true, sticky: true } as ColumnMeta<Person> },
          { accessorKey: 'score', header: 'Score', size: 120, meta: { numeric: true } as ColumnMeta<Person> },
        ]

        // Loading skeleton rows match header sticky offsets and compute position: sticky.
        render(
          <VirtualGridTable<Person>
            tableId="sticky-skeleton-offsets"
            data={[]}
            columns={stickyColumns}
            displayMode="table"
            edgeGutter={12}
            isLoading
            nativeFind
          />,
        )
        const headerStickyLefts = [...el.querySelectorAll<HTMLElement>('.header-row .th.sticky-col')].map((cell) =>
          cell.style.getPropertyValue('--sticky-left'),
        )
        expect(headerStickyLefts).toEqual(['12px', '192px'])

        const loadingStickyCells = [
          ...el.querySelectorAll<HTMLElement>('[data-skeleton-loading="true"] [data-skeleton-row="true"]:first-child .skeleton-td.sticky-col'),
        ]
        expect(loadingStickyCells.map((cell) => cell.style.getPropertyValue('--sticky-left'))).toEqual(headerStickyLefts)
        for (const cell of loadingStickyCells) {
          expect(window.getComputedStyle(cell).position).toBe('sticky')
        }

        // Unloaded rows and backdrop rows match header sticky offsets and compute position: sticky too.
        act(() => {
          root!.render(
            <VirtualGridTable<Person>
              tableId="sticky-skeleton-offsets"
              data={people(10)}
              columns={stickyColumns}
              displayMode="table"
              edgeGutter={12}
              isLoading={false}
              isRowLoaded={(index) => index !== 1}
              nativeFind
            />,
          )
        })

        const unloadedStickyCells = [...el.querySelectorAll<HTMLElement>('[data-skeleton-index="1"] .skeleton-td.sticky-col')]
        expect(unloadedStickyCells.map((cell) => cell.style.getPropertyValue('--sticky-left'))).toEqual(headerStickyLefts)
        for (const cell of unloadedStickyCells) {
          expect(window.getComputedStyle(cell).position).toBe('sticky')
        }

        const backdropStickyCells = [
          ...el.querySelectorAll<HTMLElement>('[data-skeleton-backdrop="table"] [data-skeleton-row="true"]:first-child .skeleton-td.sticky-col'),
        ]
        expect(backdropStickyCells.map((cell) => cell.style.getPropertyValue('--sticky-left'))).toEqual(headerStickyLefts)
        for (const cell of backdropStickyCells) {
          expect(window.getComputedStyle(cell).position).toBe('sticky')
        }
      } finally {
        styleEl.remove()
      }
    })
  })
})
