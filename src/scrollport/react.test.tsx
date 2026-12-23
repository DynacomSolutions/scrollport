import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { auditNativeFind } from './audit'
import { Component, useCallback, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { BandPortals, IndexedText, NativeFindGrid, bandsOfRows, useFindIndex, useNativeFind } from './react'
import type { NativeFind } from './core'

const row = (i: number) => [`id${i}`, 'x']
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))

describe('NativeFindGrid', () => {
  let root: Root | undefined
  let el: HTMLDivElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  })

  afterEach(() => {
    act(() => root?.unmount())
    el.remove()
  })

  const render = (node: React.ReactNode) => {
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    act(() => root!.render(node))
  }
  const chunk = (k: number) => el.querySelector<HTMLElement>(`[data-sp-chunk="${k}"]:not([data-sp-row])`)!
  /** What the browser does for a find hit in a hidden chunk: show it, then fire beforematch. */
  const hit = (k: number) =>
    act(() => {
      chunk(k).removeAttribute('hidden')
      chunk(k).dispatchEvent(new Event('beforematch', { bubbles: true }))
    })
  const settle = () => act(async () => { await frame() })

  it('draws real rows near the view and holds the text of all other rows in the index', () => {
    let find: NativeFind | null = null
    render(<NativeFindGrid rowCount={500} columns={2} getRow={row} onFind={(f) => (find = f)} />)
    const real = el.querySelectorAll('.sp-row').length
    expect(real).toBeGreaterThan(0)
    expect(real).toBeLessThanOrEqual(64)
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(8)
    // a real row is not in the index, a far row is
    expect(chunk(0).textContent).toBe('\n'.repeat(63))
    expect(chunk(7).textContent?.split('\n')[51]).toBe('id499\tx')
    expect(el.querySelector('[data-row="3"]')?.textContent).toBe('id3x')
    // each row text is in exactly one place
    for (const q of ['id3', 'id499', 'id', 'x']) {
      const a = auditNativeFind(find!, q)
      expect(a.missing, q).toEqual([])
      expect(a.duplicates, q).toEqual([])
      expect(a.corrupt, q).toEqual([])
      expect(a.total, q).toBe(a.expectedOccurrences)
    }
  })

  it('passes getRowCells to the core so cell text with tabs stays in one column', () => {
    const tabRow = (i: number) => [`col\t${i}`, 'second']
    render(<NativeFindGrid rowCount={150} columns={2} getRow={tabRow} />)
    expect(chunk(2).textContent?.split('\n')[0]).toBe('col 128\tsecond')
  })

  it('draws the real rows of a band and clears its chunk synchronously on beforematch, then re-hides on next frame', async () => {
    let find: NativeFind | null = null
    render(<NativeFindGrid rowCount={500} columns={2} getRow={row} onFind={(f) => (find = f)} />)
    expect(el.querySelector('[data-row="256"]')).toBeNull()
    expect(chunk(4).textContent?.split('\n')[0]).toBe('id256\tx')
    hit(4)
    expect(el.querySelector('[data-row="256"]')?.textContent).toBe('id256x')
    expect(el.querySelector('[data-row="319"]')).not.toBeNull()
    expect(chunk(4).textContent).toBe('\n'.repeat(63))
    expect(find!.realBands.has(4)).toBe(true)

    await settle()
    expect(chunk(4).getAttribute('hidden')).toBe('until-found')
    const a = auditNativeFind(find!, 'id25')
    expect(a.duplicates).toEqual([])
    expect(a.missing).toEqual([])
    expect(a.total).toBe(a.expectedOccurrences)
  })

  it('removes the index when it unmounts', () => {
    let find: NativeFind | null = null
    render(<NativeFindGrid rowCount={500} columns={2} getRow={row} onFind={(f) => (find = f)} />)
    expect(find).not.toBeNull()
    act(() => root!.unmount())
    expect(find).toBeNull()
    expect(document.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-sp-rows]')).toHaveLength(0)
    root = undefined
  })

  it('renders a viewport-bounded inert text-free skeleton backdrop behind virtual rows without affecting audit counts', () => {
    let find: NativeFind | null = null
    render(<NativeFindGrid rowCount={10_000} columns={4} getRow={row} onFind={(f) => (find = f)} />)
    const backdrop = el.querySelector<HTMLElement>('[data-skeleton-backdrop="grid"]')!
    expect(backdrop).not.toBeNull()
    const skeletonRows = backdrop.querySelectorAll('[data-skeleton-row="true"]')
    expect(skeletonRows.length).toBeGreaterThanOrEqual(12)
    expect(skeletonRows.length).toBeLessThanOrEqual(120)

    for (const node of [backdrop, ...Array.from(backdrop.querySelectorAll('*'))]) {
      expect(node.getAttribute('aria-hidden')).toBe('true')
      expect(node.hasAttribute('inert')).toBe(true)
      for (const child of Array.from(node.childNodes)) {
        expect(child.nodeType).not.toBe(Node.TEXT_NODE)
      }
    }
    expect(backdrop.textContent).toBe('')

    const audit = auditNativeFind(find!, 'id9999')
    expect(audit).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], extra: [], other: [], corrupt: [] })

    act(() => root!.render(<NativeFindGrid rowCount={10_000} columns={4} getRow={row} skeletonBackdrop={false} onFind={(f) => (find = f)} />))
    expect(el.querySelector('[data-skeleton-backdrop="grid"]')).toBeNull()
  })

  it('scales the NativeFindGrid skeleton backdrop to cover a tall 1,000 px viewport with 20 px rows', () => {
    const prevClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 1000 })
    try {
      render(<NativeFindGrid rowCount={500} columns={4} rowHeight={20} getRow={row} />)
      const backdropRows = el.querySelectorAll('[data-skeleton-backdrop="grid"] [data-skeleton-row="true"]')
      expect(backdropRows.length).toBeGreaterThanOrEqual(50)
    } finally {
      if (prevClientHeight) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', prevClientHeight)
      } else {
        delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
      }
    }
  })

  describe('useNativeFind', () => {
    it('exposes pin and resets it on Escape, Ctrl+F, and Cmd+F in full mode', () => {
      let currentPin = -1
      function CustomGrid() {
        const getRowText = useCallback((i: number) => `item${i}\tvalue`, [])
        const f = useNativeFind({ rowCount: 100, rowHeight: 20, rowsPerChunk: 10, getRowText })
        currentPin = f.pin
        return (
          <div ref={f.scrollerRef} style={{ height: 200 }}>
            <div ref={f.hostRef} style={{ position: 'relative', height: 2000 }}>
              <BandPortals
                find={f.find}
                bands={f.realBands}
                rowCount={100}
                rowHeight={20}
                rowsPerChunk={f.rowsPerChunk}
                render={(_b, first, end) =>
                  Array.from({ length: end - first }, (_, j) => (
                    <div key={first + j} data-row={first + j}>
                      <span>{`item${first + j}`}</span>
                      <span>value</span>
                    </div>
                  ))
                }
              />
            </div>
          </div>
        )
      }
      render(<CustomGrid />)
      expect(currentPin).toBe(-1)
      hit(8)
      expect(currentPin).toBe(8)
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      })
      expect(currentPin).toBe(-1)

      hit(7)
      expect(currentPin).toBe(7)
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))
      })
      expect(currentPin).toBe(-1)

      hit(6)
      expect(currentPin).toBe(6)
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))
      })
      expect(currentPin).toBe(-1)
    })

    it('rejects invalid geometry without hanging', () => {
      const captured: unknown[] = []
      class Catch extends Component<{ children: ReactNode }, { failed: boolean }> {
        state = { failed: false }
        static getDerivedStateFromError(error: unknown) {
          captured.push(error)
          return { failed: true }
        }
        render() {
          return this.state.failed ? null : this.props.children
        }
      }
      function BadGrid({ rowsPerChunk, rowHeight, rowCount }: { rowsPerChunk: number; rowHeight: number; rowCount: number }) {
        const getRowText = useCallback((i: number) => `item${i}`, [])
        useNativeFind({ rowCount, rowHeight, rowsPerChunk, getRowText })
        return null
      }
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        render(
          <Catch>
            <BadGrid rowCount={10} rowHeight={20} rowsPerChunk={0} />
          </Catch>,
        )
        expect(captured[0]).toBeInstanceOf(RangeError)
        act(() => root!.unmount())
        el.remove()

        render(
          <Catch>
            <BadGrid rowCount={10} rowHeight={0} rowsPerChunk={10} />
          </Catch>,
        )
        expect(captured[1]).toBeInstanceOf(RangeError)
        act(() => root!.unmount())
        el.remove()

        render(
          <Catch>
            <BadGrid rowCount={-1} rowHeight={20} rowsPerChunk={10} />
          </Catch>,
        )
        expect(captured[2]).toBeInstanceOf(RangeError)
      } finally {
        errSpy.mockRestore()
      }
    })

    it('rebinds scroll and resize listeners when the scroller element is replaced by a key change', async () => {
      const observed: Element[] = []
      const origRO = globalThis.ResizeObserver
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe(target: Element) {
            observed.push(target)
          }
          disconnect() {}
          unobserve() {}
        },
      )
      try {
        let latestBands: readonly number[] = []
        function SwappableScrollerGrid({ scrollerKey }: { scrollerKey: string }) {
          const getRowText = useCallback((i: number) => `item${i}\tval`, [])
          const f = useNativeFind({ rowCount: 200, rowHeight: 20, rowsPerChunk: 10, getRowText })
          latestBands = f.realBands
          return (
            <div key={scrollerKey} data-scroller={scrollerKey} ref={f.scrollerRef} style={{ height: 200 }}>
              <div key={scrollerKey} data-host={scrollerKey} ref={f.hostRef} style={{ position: 'relative', height: 4000 }}>
                <BandPortals
                  find={f.find}
                  bands={f.realBands}
                  rowCount={200}
                  rowHeight={20}
                  rowsPerChunk={f.rowsPerChunk}
                  render={(_b, first, end) =>
                    Array.from({ length: end - first }, (_, j) => (
                      <div key={first + j} data-row={first + j}>
                        <span>{`item${first + j}`}</span>
                        <span>val</span>
                      </div>
                    ))
                  }
                />
              </div>
            </div>
          )
        }

        render(<SwappableScrollerGrid scrollerKey="s1" />)
        const scroller1 = el.querySelector<HTMLDivElement>('[data-scroller="s1"]')!
        expect(observed).toContain(scroller1)

        // Replace both keyed scroller and host while keeping the component mounted.
        act(() => root!.render(<SwappableScrollerGrid scrollerKey="s2" />))
        const scroller2 = el.querySelector<HTMLDivElement>('[data-scroller="s2"]')!
        expect(scroller2).not.toBeNull()
        expect(scroller2).not.toBe(scroller1)
        expect(observed).toContain(scroller2)

        // Scroll the replacement scroller to row 100 (scrollTop = 2000, clientHeight = 200).
        Object.defineProperty(scroller2, 'clientHeight', { configurable: true, value: 200 })
        act(() => {
          scroller2.scrollTop = 2000
          scroller2.dispatchEvent(new Event('scroll'))
        })
        await settle()

        expect(latestBands).toContain(10)
        expect(el.querySelector('[data-row="100"]')).not.toBeNull()
      } finally {
        vi.stubGlobal('ResizeObserver', origRO)
      }
    })

    it('rebinds scroll and ResizeObserver when a child component replaces the keyed scroller via its own state', async () => {
      const observed: Element[] = []
      const origRO = globalThis.ResizeObserver
      class TrackingRO {
        observe(target: Element) {
          observed.push(target)
        }
        unobserve() {}
        disconnect() {}
      }
      vi.stubGlobal('ResizeObserver', TrackingRO)

      try {
        let latestBands: readonly number[] = []
        let swapChildScroller: (() => void) | null = null

        function ChildScrollerShell({
          scrollerRef,
          hostRef,
          children,
        }: {
          scrollerRef: RefObject<HTMLDivElement>
          hostRef: RefObject<HTMLDivElement>
          children: ReactNode
        }) {
          const [childKey, setChildKey] = useState('c1')
          swapChildScroller = () => setChildKey('c2')
          return (
            <div key={childKey} data-scroller={childKey} ref={scrollerRef} style={{ height: 200 }}>
              <div ref={hostRef} style={{ position: 'relative', height: 200 * 20 }}>
                {children}
              </div>
            </div>
          )
        }

        function ParentUsingHook() {
          const getRowCells = useCallback((i: number) => [`r${i}`, 'val'], [])
          const f = useNativeFind({ rowCount: 200, rowHeight: 20, rowsPerChunk: 10, getRowCells })
          latestBands = f.realBands
          return (
            <ChildScrollerShell scrollerRef={f.scrollerRef} hostRef={f.hostRef}>
              <BandPortals
                find={f.find}
                bands={f.realBands}
                rowCount={200}
                rowHeight={20}
                rowsPerChunk={10}
                render={(_b, first, end) =>
                  Array.from({ length: end - first }, (_, j) => (
                    <div key={first + j} data-row={first + j}>
                      <span>{`r${first + j}`}</span>
                      <span>val</span>
                    </div>
                  ))
                }
              />
            </ChildScrollerShell>
          )
        }

        render(<ParentUsingHook />)
        const scroller1 = el.querySelector<HTMLDivElement>('[data-scroller="c1"]')!
        expect(observed).toContain(scroller1)

        // Swap the keyed scroller from inside the child's own state without re-rendering ParentUsingHook first.
        act(() => {
          swapChildScroller!()
        })
        await settle()

        const scroller2 = el.querySelector<HTMLDivElement>('[data-scroller="c2"]')!
        expect(scroller2).not.toBeNull()
        expect(scroller2).not.toBe(scroller1)
        expect(observed).toContain(scroller2)

        Object.defineProperty(scroller2, 'clientHeight', { configurable: true, value: 200 })
        act(() => {
          scroller2.scrollTop = 2000
          scroller2.dispatchEvent(new Event('scroll'))
        })
        await settle()

        expect(latestBands).toContain(10)
        expect(el.querySelector('[data-row="100"]')).not.toBeNull()
      } finally {
        vi.stubGlobal('ResizeObserver', origRO)
      }
    })
  })

  describe('useFindIndex (a table that draws its own rows)', () => {
    const cells = (order: readonly number[]) => (i: number) => [`id${order[i]}`, order[i] % 2 ? 'odd' : 'even']
    let renders = 0

    function Table({ order, enabled = true, onFind }: { order: readonly number[]; enabled?: boolean; onFind?: (f: NativeFind | null) => void }) {
      const host = useRef<HTMLDivElement>(null)
      const getRowCells = useCallback(cells(order), [order])
      const viewBands = useMemo(() => bandsOfRows(0, 15, order.length, 10), [order.length])
      const { find, realBands } = useFindIndex(host, { enabled, rowCount: order.length, rowHeight: 20, rowTop: 40, getRowCells, rowsPerChunk: 10, viewBands, onFind })
      renders++
      return (
        <div>
          <div ref={host} style={{ position: 'relative' }}>
            <div className="header">header</div>
            <BandPortals
              find={find}
              bands={realBands}
              rowCount={order.length}
              rowHeight={20}
              rowTop={40}
              rowsPerChunk={10}
              render={(_b, first, end) =>
                Array.from({ length: end - first }, (_, j) => (
                  <div key={first + j} data-row={first + j}>
                    <span>{getRowCells(first + j)[0]}</span>
                    <span>{getRowCells(first + j)[1]}</span>
                  </div>
                ))
              }
            />
          </div>
        </div>
      )
    }

    const order = (n: number) => Array.from({ length: n }, (_, i) => i)
    const lineOf = (k: number, rowIdx: number) => chunk(k).textContent!.split('\n')[rowIdx]

    it('builds the index inside the host, next to the rows that the table draws', () => {
      render(<Table order={order(50)} />)
      expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(5)
      expect(chunk(0).style.top).toBe('40px')
      expect(el.querySelector('.header')).not.toBeNull() // the rows of the table are not touched
      expect(el.querySelectorAll('[data-row]')).toHaveLength(20) // two bands in view
      expect(lineOf(0, 7)).toBe('') // real
      expect(lineOf(3, 7)).toBe('id37\todd') // in the index
    })

    it('puts the first paint in place before the index exists', () => {
      renders = 0
      render(<Table order={order(50)} />)
      expect(renders).toBeGreaterThan(0)
      expect(el.querySelectorAll('[data-row]').length).toBeGreaterThan(0)
    })

    it('builds the index again, with the new row order, when the rows change', () => {
      render(<Table order={order(50)} />)
      const reversed = order(50).reverse()
      act(() => root!.render(<Table order={reversed} />))
      expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(5) // the old chunks are gone
      expect(el.querySelector('[data-row="0"]')?.textContent).toBe('id49odd')
      expect(lineOf(3, 0)).toBe('id19\todd')
      const filtered = order(50).filter((n) => n % 10 === 0)
      act(() => root!.render(<Table order={filtered} />))
      expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(1)
    })

    it('does not build the index again when a parent passes a new inline onFind callback', () => {
      let builds = 0
      const o = order(50)
      render(<Table order={o} onFind={(f) => { if (f) builds++ }} />)
      expect(builds).toBe(1)
      act(() => root!.render(<Table order={o} onFind={(f) => { if (f) builds++ }} />))
      expect(builds).toBe(1)
    })

    it('reports each build and each removal through onFind', () => {
      const onFind = vi.fn()
      render(<Table order={order(50)} onFind={onFind} />)
      expect(onFind).toHaveBeenLastCalledWith(expect.objectContaining({ chunkCount: 5 }))
      act(() => root!.render(<Table order={order(250)} onFind={onFind} />))
      expect(onFind).toHaveBeenCalledWith(null)
      expect(onFind).toHaveBeenLastCalledWith(expect.objectContaining({ chunkCount: 25 }))
    })

    it('builds nothing while it is not enabled', () => {
      render(<Table order={order(50)} enabled={false} />)
      expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(0)
    })

    it('keeps the band of the last hit real until the next hit, and releases it on reset', () => {
      let find: NativeFind | null = null
      render(<Table order={order(100)} onFind={(f) => (find = f)} />)
      hit(8)
      hit(5)
      expect([...find!.realBands].sort((a, b) => a - b)).toEqual([0, 1, 5])
      expect(el.querySelector('[data-row="50"]')).not.toBeNull()
      expect(el.querySelector('[data-row="80"]')).toBeNull()
      expect(chunk(8).textContent?.split('\n')[0]).toBe('id80\teven') // the old hit is in the index again
      act(() => find!.reset())
      expect([...find!.realBands].sort((a, b) => a - b)).toEqual([0, 1])
    })

    it('guards stale pin when rowCount shrinks below the pinned band', () => {
      let find: NativeFind | null = null
      render(<Table order={order(250)} onFind={(f) => (find = f)} />)
      hit(20)
      expect(el.querySelector('[data-row="200"]')).not.toBeNull()
      // Shrink from 250 rows to 5 rows while pin === 20.
      act(() => root!.render(<Table order={order(5)} onFind={(f) => (find = f)} />))
      expect(find!.chunkCount).toBe(1)
      expect([...find!.realBands]).toEqual([0])
      expect(el.querySelectorAll('[data-row]')).toHaveLength(5)
      expect(el.querySelector('[data-row="200"]')).toBeNull()
    })

    it('discards stale pin immediately on the first render of a same-length reorder', () => {
      const seenPins: Array<{ tag: string; pin: number; bands: number[] }> = []
      function TrackedTable({ tag, order: rows }: { tag: string; order: readonly number[] }) {
        const host = useRef<HTMLDivElement>(null)
        const getRowCells = useCallback(cells(rows), [rows])
        const viewBands = useMemo(() => bandsOfRows(0, 15, rows.length, 10), [rows.length])
        const { find, realBands, pin } = useFindIndex(host, {
          rowCount: rows.length,
          rowHeight: 20,
          getRowCells,
          rowsPerChunk: 10,
          viewBands,
        })
        seenPins.push({ tag, pin, bands: [...realBands] })
        return (
          <div ref={host} style={{ position: 'relative' }}>
            <BandPortals
              find={find}
              bands={realBands}
              rowCount={rows.length}
              rowHeight={20}
              rowsPerChunk={10}
              render={(_b, first, end) =>
                Array.from({ length: end - first }, (_, j) => (
                  <div key={first + j} data-row={first + j}>
                    <span>{getRowCells(first + j)[0]}</span>
                    <span>{getRowCells(first + j)[1]}</span>
                  </div>
                ))
              }
            />
          </div>
        )
      }

      const initial = order(100)
      render(<TrackedTable tag="v1" order={initial} />)
      hit(8)
      expect(seenPins[seenPins.length - 1]).toEqual({ tag: 'v1', pin: 8, bands: [0, 1, 8] })

      // Same-length reorder: even the very first render of v2 must see pin === -1 and no band 8.
      seenPins.length = 0
      const reversed = [...initial].reverse()
      act(() => root!.render(<TrackedTable tag="v2" order={reversed} />))
      expect(seenPins.length).toBeGreaterThan(0)
      for (const entry of seenPins) {
        expect(entry.pin).toBe(-1)
        expect(entry.bands).toEqual([0, 1])
      }
      expect(el.querySelector('[data-row="80"]')).toBeNull()
    })

    it('rebuilds cleanly when the host element behind a ref is replaced or passed via a callback ref', () => {
      let find: NativeFind | null = null
      const rows = order(30)

      function SwappableRefHost({ hostKey }: { hostKey: string }) {
        const host = useRef<HTMLDivElement>(null)
        const getRowCells = useCallback(cells(rows), [])
        const viewBands = useMemo(() => [0], [])
        const state = useFindIndex(host, {
          rowCount: rows.length,
          rowHeight: 20,
          getRowCells,
          rowsPerChunk: 10,
          viewBands,
          onFind: (f) => (find = f),
        })
        return (
          <div key={hostKey} data-host={hostKey} ref={host} style={{ position: 'relative' }}>
            <BandPortals
              find={state.find}
              bands={state.realBands}
              rowCount={rows.length}
              rowHeight={20}
              rowsPerChunk={10}
              render={(_b, first, end) =>
                Array.from({ length: end - first }, (_, j) => (
                  <div key={first + j} data-row={first + j}>
                    <span>{getRowCells(first + j)[0]}</span>
                    <span>{getRowCells(first + j)[1]}</span>
                  </div>
                ))
              }
            />
          </div>
        )
      }

      render(<SwappableRefHost hostKey="a" />)
      expect(el.querySelector('[data-host="a"] [data-sp-chunk="2"]')).not.toBeNull()
      const firstCore = find
      expect(firstCore).not.toBeNull()

      // Replace the host element under the same RefObject.
      act(() => root!.render(<SwappableRefHost hostKey="b" />))
      expect(el.querySelector('[data-host="a"]')).toBeNull()
      expect(el.querySelector('[data-host="b"] [data-sp-chunk="2"]')).not.toBeNull()
      expect(find).not.toBeNull()
      expect(find).not.toBe(firstCore)
      expect(auditNativeFind(find!, 'id25')).toMatchObject({ total: 1, missing: [], duplicates: [], corrupt: [] })

      act(() => root!.unmount())
      el.remove()

      // Also verify direct HTMLElement target populated by a callback ref.
      function CallbackRefHost({ hostKey }: { hostKey: string }) {
        const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null)
        const getRowCells = useCallback(cells(rows), [])
        const viewBands = useMemo(() => [0], [])
        const state = useFindIndex(hostEl, {
          rowCount: rows.length,
          rowHeight: 20,
          getRowCells,
          rowsPerChunk: 10,
          viewBands,
          onFind: (f) => (find = f),
        })
        return (
          <div key={hostKey} data-host={hostKey} ref={setHostEl} style={{ position: 'relative' }}>
            <BandPortals
              find={state.find}
              bands={state.realBands}
              rowCount={rows.length}
              rowHeight={20}
              rowsPerChunk={10}
              render={(_b, first, end) =>
                Array.from({ length: end - first }, (_, j) => (
                  <div key={first + j} data-row={first + j}>
                    <span>{getRowCells(first + j)[0]}</span>
                    <span>{getRowCells(first + j)[1]}</span>
                  </div>
                ))
              }
            />
          </div>
        )
      }

      render(<CallbackRefHost hostKey="cb1" />)
      expect(el.querySelector('[data-host="cb1"] [data-sp-chunk="2"]')).not.toBeNull()
      act(() => root!.render(<CallbackRefHost hostKey="cb2" />))
      expect(el.querySelector('[data-host="cb2"] [data-sp-chunk="2"]')).not.toBeNull()
      expect(auditNativeFind(find!, 'id25')).toMatchObject({ total: 1, missing: [], duplicates: [], corrupt: [] })
    })

    it('reattaches omitted-column hidden runs when a React key change replaces a partial row under unchanged bands', () => {
      let find: NativeFind | null = null
      const stableCells = [0]
      const stableBands = [0]
      const getRowCells = () => ['visible-col0', 'omitted-col1']

      function PartialRowTable({ rowKey }: { rowKey: string }) {
        const host = useRef<HTMLDivElement>(null)
        const state = useFindIndex(host, {
          rowCount: 1,
          rowHeight: 20,
          rowsPerChunk: 10,
          getRowCells,
          viewBands: stableBands,
          realCells: stableCells,
          onFind: (f) => (find = f),
        })
        return (
          <div ref={host} style={{ position: 'relative' }}>
            <BandPortals
              find={state.find}
              bands={state.realBands}
              rowCount={1}
              rowHeight={20}
              rowsPerChunk={10}
              render={() => (
                <div key={rowKey} data-row={0}>
                  <span data-col={0}>visible-col0</span>
                </div>
              )}
            />
          </div>
        )
      }

      render(<PartialRowTable rowKey="r1" />)
      const rowBefore = el.querySelector<HTMLElement>('[data-row="0"]')!
      expect(rowBefore.querySelectorAll('[data-sp-row="0"]')).toHaveLength(1)
      expect(auditNativeFind(find!, 'omitted-col1')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], corrupt: [] })

      // Changing only the row key replaces the DOM element while bands and realCells stay identical.
      act(() => root!.render(<PartialRowTable rowKey="r2" />))
      const rowAfter = el.querySelector<HTMLElement>('[data-row="0"]')!
      expect(rowAfter).not.toBe(rowBefore)
      expect(rowAfter.querySelectorAll('[data-sp-row="0"]')).toHaveLength(1)
      expect(auditNativeFind(find!, 'omitted-col1')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], corrupt: [] })
    })

    it('reattaches omitted-column hidden runs when a child component changes a partial row key via its own state', async () => {
      let find: NativeFind | null = null
      let swapRowKey: (() => void) | null = null
      const stableCells = [0]
      const stableBands = [0]
      const getRowCells = () => ['visible-col0', 'omitted-col1']

      function StatefulRowChild() {
        const [rowKey, setRowKey] = useState('child-r1')
        swapRowKey = () => setRowKey('child-r2')
        return (
          <div key={rowKey} data-row={0}>
            <span data-col={0}>visible-col0</span>
          </div>
        )
      }

      function ParentWithHook() {
        const host = useRef<HTMLDivElement>(null)
        const state = useFindIndex(host, {
          rowCount: 1,
          rowHeight: 20,
          rowsPerChunk: 10,
          getRowCells,
          viewBands: stableBands,
          realCells: stableCells,
          onFind: (f) => (find = f),
        })
        return (
          <div ref={host} style={{ position: 'relative' }}>
            <BandPortals
              find={state.find}
              bands={state.realBands}
              rowCount={1}
              rowHeight={20}
              rowsPerChunk={10}
              render={() => <StatefulRowChild />}
            />
          </div>
        )
      }

      render(<ParentWithHook />)
      const rowBefore = el.querySelector<HTMLElement>('[data-row="0"]')!
      expect(rowBefore.querySelectorAll('[data-sp-row="0"]')).toHaveLength(1)
      expect(auditNativeFind(find!, 'omitted-col1')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], corrupt: [] })

      // Child replaces its own [data-row] key without re-rendering ParentWithHook.
      act(() => {
        swapRowKey!()
      })
      await settle()

      const rowAfter = el.querySelector<HTMLElement>('[data-row="0"]')!
      expect(rowAfter).not.toBe(rowBefore)
      expect(rowAfter.querySelectorAll('[data-sp-row="0"]')).toHaveLength(1)
      expect(auditNativeFind(find!, 'omitted-col1')).toMatchObject({ expected: 1, total: 1, missing: [], duplicates: [], corrupt: [] })
    })
  })

  describe('bandsOfRows', () => {
    it('lists the bands of a range of rows and guards invalid geometry without looping', () => {
      expect(bandsOfRows(0, 15, 100, 10)).toEqual([0, 1])
      expect(bandsOfRows(25, 40, 100, 10)).toEqual([2, 3, 4])
      expect(bandsOfRows(95, 300, 100, 10)).toEqual([9])
      expect(bandsOfRows(5, 2, 100, 10)).toEqual([])
      expect(bandsOfRows(0, 5, 0, 10)).toEqual([])
      expect(bandsOfRows(Number.NaN, 10, 100, 10)).toEqual([])
      expect(bandsOfRows(0, Number.POSITIVE_INFINITY, 100, 10)).toEqual([])
      expect(() => bandsOfRows(1, 5, 100, 0)).toThrow(RangeError)
      expect(() => bandsOfRows(1, 5, 100, -10)).toThrow(RangeError)
      expect(() => bandsOfRows(1, 5, 100, Number.NaN)).toThrow(RangeError)
      expect(() => bandsOfRows(1, 5, -1, 10)).toThrow(RangeError)
      expect(() => bandsOfRows(2 ** 53, 2 ** 53, 2 ** 53 + 4, 1)).toThrow(RangeError)
      expect(() => bandsOfRows(0, 1, 2 ** 53, 1)).toThrow(RangeError)
    })
  })

  describe('IndexedText', () => {
    it('is plain text that the find bar matches (the row is real)', () => {
      render(<IndexedText text="Ada" className="x" />)
      const span = el.querySelector('span')!
      expect(span.textContent).toBe('Ada')
      expect(span.hasAttribute('inert')).toBe(false)
      expect(span.className).toBe('x')
    })

    it('can be a mark or strong element', () => {
      render(<IndexedText text="Ada" as="mark" />)
      expect(el.querySelector('mark')).not.toBeNull()
    })
  })
})
