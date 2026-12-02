import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { useCallback, useMemo, useRef } from 'react'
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
    expect(real).toBeLessThan(60)
    expect(el.querySelectorAll('[data-sp-chunk]')).toHaveLength(50)
    // a real row is not in the index, a far row is
    expect(chunk(0).textContent).toBe('\n'.repeat(9))
    expect(chunk(49).textContent?.split('\n')[9]).toBe('id499\tx')
    expect(el.querySelector('[data-row="3"]')?.textContent).toBe('id3x')
    // each row text is in exactly one place
    for (const q of ['id3', 'id499', 'id', 'x']) {
      const a = find!.audit(q)
      expect(a.missing, q).toEqual([])
      expect(a.duplicates, q).toEqual([])
      expect(a.corrupt, q).toEqual([])
      expect(a.total, q).toBe(a.expectedOccurrences)
    }
  })

  it('passes getRowCells to the core so cell text with tabs stays in one column', () => {
    const tabRow = (i: number) => [`col\t${i}`, 'second']
    render(<NativeFindGrid rowCount={50} columns={2} getRow={tabRow} />)
    expect(chunk(4).textContent?.split('\n')[0]).toBe('col 40\tsecond')
  })

  it('draws the real rows of a band at once on beforematch, keeps chunk text during the event, and clears it on next frame', async () => {
    let find: NativeFind | null = null
    render(<NativeFindGrid rowCount={500} columns={2} getRow={row} onFind={(f) => (find = f)} />)
    expect(el.querySelector('[data-row="300"]')).toBeNull()
    expect(chunk(30).textContent?.split('\n')[0]).toBe('id300\tx')
    hit(30)
    expect(el.querySelector('[data-row="300"]')?.textContent).toBe('id300x')
    expect(el.querySelector('[data-row="309"]')).not.toBeNull()
    expect(chunk(30).textContent?.split('\n')[0]).toBe('id300\tx')
    expect(find!.realBands.has(30)).toBe(true)

    await settle()
    expect(chunk(30).textContent).toBe('\n'.repeat(9))
    expect(chunk(30).getAttribute('hidden')).toBe('until-found')
    const a = find!.audit('id30')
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

  describe('useNativeFind', () => {
    it('exposes pin and resets it on Escape in Chrome mode', () => {
      let currentPin = -1
      function CustomGrid() {
        const getRowText = useCallback((i: number) => `item${i}\tvalue`, [])
        const f = useNativeFind({ rowCount: 100, rowHeight: 20, getRowText })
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
  })

  describe('bandsOfRows', () => {
    it('lists the bands of a range of rows', () => {
      expect(bandsOfRows(0, 15, 100, 10)).toEqual([0, 1])
      expect(bandsOfRows(25, 40, 100, 10)).toEqual([2, 3, 4])
      expect(bandsOfRows(95, 300, 100, 10)).toEqual([9])
      expect(bandsOfRows(5, 2, 100, 10)).toEqual([])
      expect(bandsOfRows(0, 5, 0, 10)).toEqual([])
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
