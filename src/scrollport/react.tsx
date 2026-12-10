import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  DEFAULT_ROWS_PER_CHUNK,
  chunkCount,
  chunkOfRow,
  createNativeFind,
  rowsOfChunk,
  type NativeFind,
  type NativeFindBase,
  type NativeFindSource,
} from './core'
import './scrollport.css'

export type UseFindIndexOptions = Omit<NativeFindBase, 'host' | 'onReveal' | 'onActiveRow' | 'onReset'> &
  NativeFindSource & {
    /** Build the index. Default true. Use false while the host is not in the page. */
    enabled?: boolean
    /** The bands that are in view, plus spare bands. Pass a stable array (`useMemo`). The hook makes these real. */
    viewBands: readonly number[]
    /** The columns that the real rows of `viewBands` draw (a table that draws only the columns in view). Pass a stable array. Default: all. */
    realCells?: readonly number[] | null
    /** Called with the core object when it is ready, and with `null` when it is gone. */
    onFind?: (find: NativeFind | null) => void
  }

export type HostTarget = RefObject<HTMLElement | null> | HTMLElement | null

function isRefObject(host: HostTarget): host is RefObject<HTMLElement | null> {
  return host !== null && typeof host === 'object' && 'current' in host
}

function validateGeometry(rowCount: number, rowHeight: number, rowsPerChunk: number, rowTop = 0, sparseMaxChunks?: number): number {
  const maxChunks = chunkCount(rowCount, rowsPerChunk)
  if (!Number.isFinite(rowHeight) || rowHeight <= 0) {
    throw new RangeError('rowHeight must be a positive finite number')
  }
  if (!Number.isFinite(rowTop)) {
    throw new RangeError('rowTop must be a finite number')
  }
  if (sparseMaxChunks !== undefined && (!Number.isSafeInteger(sparseMaxChunks) || sparseMaxChunks < 0)) {
    throw new RangeError('sparseMaxChunks must be a non-negative safe integer')
  }
  return maxChunks
}

/** The bands of the rows `first` to `last` (both included), as a list. */
export function bandsOfRows(first: number, last: number, rowCount: number, rowsPerChunk: number): number[] {
  const maxChunks = chunkCount(rowCount, rowsPerChunk)
  if (rowCount === 0 || !Number.isFinite(first) || !Number.isFinite(last) || last < first || last < 0 || first >= rowCount) {
    return []
  }
  const a = chunkOfRow(Math.max(0, first), rowsPerChunk)
  const b = Math.min(chunkOfRow(Math.min(rowCount - 1, last), rowsPerChunk), maxChunks - 1)
  const out: number[] = []
  for (let k = a; k <= b; k++) out.push(k)
  return out
}

/**
 * Builds the native find index inside a host element that you render, and removes it again. The index is built again
 * when the host element, row count, geometry, or an accessor changes (sort, filter, new data).
 *
 * Accepts either a `RefObject<HTMLElement | null>` (tracks `.current` element replacement automatically) or a direct
 * `HTMLElement | null` from a callback ref.
 *
 * Returns the core object (`null` until the index is built), `realBands`, the bands that you draw as real rows (the bands
 * in view, `viewBands`, and the band of the last find hit), and `pin`, the band of the last hit (`-1`: none). The band
 * `pin` draws all columns. Draw band `k` with `BandPortals`.
 */
export function useFindIndex(host: HostTarget, options: UseFindIndexOptions) {
  const {
    rowCount,
    rowHeight,
    rowTop,
    getRowText,
    getRowCells,
    rowsPerChunk,
    sparseMaxChunks,
    enabled = true,
    viewBands,
    realCells = null,
    onFind,
  } = options
  const per = rowsPerChunk ?? DEFAULT_ROWS_PER_CHUNK
  const maxChunks = validateGeometry(rowCount, rowHeight, per, rowTop ?? 0, sparseMaxChunks)

  const refTarget = isRefObject(host)
  const [refHost, setRefHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!refTarget) return
    const current = host.current
    if (current !== refHost) setRefHost(current)
  })
  const hostEl = refTarget ? refHost : host

  // Model generation token: changes synchronously when any index-building input changes so stale pins discard immediately.
  const model = useMemo(
    () => ({ hostEl, enabled, rowCount, rowHeight, rowTop, getRowText, getRowCells, rowsPerChunk: per, sparseMaxChunks }),
    [hostEl, enabled, rowCount, rowHeight, rowTop, getRowText, getRowCells, per, sparseMaxChunks],
  )

  const [findState, setFindState] = useState<{ core: NativeFind; model: object } | null>(null)
  const [pinState, setPinState] = useState<{ band: number; model: object } | null>(null)
  const onFindRef = useRef(onFind)
  onFindRef.current = onFind

  useEffect(() => {
    if (!model.enabled || !model.hostEl || (!model.getRowText && !model.getRowCells)) {
      setFindState((prev) => (prev ? null : prev))
      setPinState((prev) => (prev ? null : prev))
      return
    }
    const source: NativeFindSource = model.getRowCells ? { getRowCells: model.getRowCells } : { getRowText: model.getRowText! }
    const core = createNativeFind({
      ...source,
      host: model.hostEl,
      rowCount: model.rowCount,
      rowHeight: model.rowHeight,
      rowTop: model.rowTop,
      rowsPerChunk: model.rowsPerChunk,
      sparseMaxChunks: model.sparseMaxChunks,
      // The browser is about to show a match in a hidden chunk. Draw the real rows now, before it scrolls to the match.
      onReveal: (band) => flushSync(() => setPinState({ band, model })),
      onReset: () => setPinState((prev) => (prev && prev.model === model ? null : prev)),
    })
    setFindState({ core, model })
    setPinState((prev) => (prev && prev.model !== model ? null : prev))
    onFindRef.current?.(core)
    return () => {
      core.destroy()
      onFindRef.current?.(null)
    }
  }, [model])

  const find = findState && findState.model === model ? findState.core : null
  const activePin =
    pinState && pinState.model === model && Number.isSafeInteger(pinState.band) && pinState.band >= 0 && pinState.band < maxChunks
      ? pinState.band
      : -1

  const realBands = useMemo(() => {
    const set = new Set<number>()
    for (const k of viewBands) if (Number.isSafeInteger(k) && k >= 0 && k < maxChunks) set.add(k)
    if (activePin >= 0) set.add(activePin)
    return [...set].sort((a, b) => a - b)
  }, [viewBands, activePin, maxChunks])

  const lastSyncRef = useRef<{
    find: NativeFind | null
    realBands: readonly number[]
    realCells: readonly number[] | null
    activePin: number
  } | null>(null)

  // Sync the real bands with the index in the same commit as the DOM update, and resync partial rows after any redraw that replaces a `[data-row]` element.
  useLayoutEffect(() => {
    const prev = lastSyncRef.current
    const changed =
      !prev ||
      prev.find !== find ||
      prev.realBands !== realBands ||
      prev.realCells !== realCells ||
      prev.activePin !== activePin
    if (!changed && (!find || realCells == null)) return
    lastSyncRef.current = { find, realBands, realCells, activePin }
    // The band of the last hit draws all columns: the match may lie in a column that the view does not draw.
    find?.setRealBands(realBands, realCells, activePin >= 0 ? [activePin] : [])
  })

  return { find, realBands, pin: activePin }
}

/**
 * Draws the rows of each real band into the band host of the core (a portal). `render(band, firstRow, endRow)` returns
 * the rows. Before the core exists, the band is drawn in its own box in place, so that the first paint is not empty.
 */
export function BandPortals({
  find,
  bands,
  render,
  rowCount,
  rowHeight,
  rowTop = 0,
  rowsPerChunk = DEFAULT_ROWS_PER_CHUNK,
}: {
  find: NativeFind | null
  bands: readonly number[]
  render: (band: number, first: number, end: number) => ReactNode
  rowCount: number
  rowHeight: number
  rowTop?: number
  rowsPerChunk?: number
}) {
  const maxChunks = validateGeometry(rowCount, rowHeight, rowsPerChunk, rowTop)
  return (
    <>
      {bands.map((k) => {
        if (!Number.isSafeInteger(k) || k < 0 || k >= maxChunks) return null
        const [first, end] = rowsOfChunk(k, rowCount, rowsPerChunk)
        if (first >= end) return null
        if (find && k < find.chunkCount) return createPortal(render(k, first, end), find.bandHost(k), String(k))
        return (
          <div
            key={k}
            data-sp-band-fallback={k}
            style={{ position: 'absolute', left: 0, top: rowTop + first * rowHeight, minWidth: '100%', width: 'max-content', zIndex: 1 }}
          >
            {render(k, first, end)}
          </div>
        )
      })}
    </>
  )
}

type View = { first: number; end: number }

export type UseNativeFindOptions = Omit<NativeFindBase, 'host' | 'onReveal' | 'onActiveRow' | 'onReset' | 'rowTop'> &
  NativeFindSource & {
    /** The columns that the real rows of visible bands draw. Pass a stable array. Default: all. */
    realCells?: readonly number[] | null
    /** Rows to draw above and below the rows in view. Default 4. */
    overscan?: number
    /** Called with the core object when it is ready, and with `null` when it is gone. */
    onFind?: (find: NativeFind | null) => void
  }

function useObservedRef<T extends HTMLElement>(): [RefObject<T>, T | null] {
  const [el, setEl] = useState<T | null>(null)
  const valueRef = useRef<T | null>(null)
  const ref = useMemo(() => {
    const obj = { current: null as T | null }
    Object.defineProperty(obj, 'current', {
      enumerable: true,
      configurable: true,
      get: () => valueRef.current,
      set: (next: T | null) => {
        if (valueRef.current !== next) {
          valueRef.current = next
          setEl(next)
        }
      },
    })
    return obj as RefObject<T>
  }, [])
  return [ref, el]
}

/**
 * Connects a scroller and a host element to the core, for a grid that draws its own rows. Pass a stable `getRowText`
 * or `getRowCells` (for example from `useCallback`): the index is built again when it changes. Returns the core object,
 * the bands to draw, and the pinned hit band (`-1` when none).
 */
export function useNativeFind(options: UseNativeFindOptions) {
  const { rowCount, rowHeight, overscan = 4 } = options
  const per = options.rowsPerChunk ?? DEFAULT_ROWS_PER_CHUNK
  validateGeometry(rowCount, rowHeight, per, 0, options.sparseMaxChunks)
  if (!Number.isSafeInteger(overscan) || overscan < 0) {
    throw new RangeError('overscan must be a non-negative safe integer')
  }

  const [scrollerRef, scrollerEl] = useObservedRef<HTMLDivElement>()
  const [hostRef, hostEl] = useObservedRef<HTMLDivElement>()
  const [view, setView] = useState<View>({ first: 0, end: Math.min(rowCount, 40) })

  // The rows in view, plus a few spare rows. The scroller is an external system, so this is an effect.
  useEffect(() => {
    const scroller = scrollerEl
    if (!scroller) return
    let frame = 0
    const measure = () => {
      frame = 0
      const first = Math.max(0, Math.floor(scroller.scrollTop / rowHeight) - overscan)
      const end = Math.min(rowCount, Math.floor((scroller.scrollTop + scroller.clientHeight) / rowHeight) + 1 + overscan)
      setView((v) => (v.first === first && v.end === end ? v : { first, end }))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    scroller.addEventListener('scroll', schedule, { passive: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(scroller)
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', schedule)
      resize.disconnect()
    }
  }, [scrollerEl, rowCount, rowHeight, overscan])

  const viewBands = useMemo(() => bandsOfRows(view.first, view.end - 1, rowCount, per), [view.first, view.end, rowCount, per])
  const { find, realBands, pin } = useFindIndex(hostEl, { ...options, viewBands })
  return { scrollerRef, hostRef, find, realBands, pin, rowsPerChunk: per }
}

export type NativeFindGridProps = {
  rowCount: number
  /** Number of cells in a row. */
  columns: number
  /** Cells of one row, as text. Pass a stable function (for example from `useCallback`). */
  getRow: (row: number) => readonly string[]
  rowHeight?: number
  columnWidth?: number
  height?: CSSProperties['height']
  id?: string
  className?: string
  /** Called with the core object when it is ready, and with `null` when it is gone. */
  onFind?: (find: NativeFind | null) => void
  /** Render a viewport-bounded shimmering skeleton backdrop behind virtual rows during fast scrolling. Default true. */
  skeletonBackdrop?: boolean
}

const GRID_SKELETON_MIN_ROWS = 12
const GRID_SKELETON_MAX_ROWS = 28
const GRID_SKELETON_WIDTHS = [68, 52, 76, 60, 82, 48, 72, 58] as const

/**
 * A virtual grid with native find. The rows near the view are real cells that the find bar matches. The text of all
 * other rows is the hidden index.
 */
export function NativeFindGrid(props: NativeFindGridProps) {
  const {
    rowCount,
    columns,
    getRow,
    rowHeight = 32,
    columnWidth = 120,
    height = 'min(960px, 60vh)',
    id,
    className,
    onFind,
    skeletonBackdrop = true,
  } = props
  const indent = 8
  const f = useNativeFind({ rowCount, rowHeight, getRowCells: getRow, onFind })
  const [viewportHeight, setViewportHeight] = useState(640)
  const setInertRef = useCallback((el: HTMLElement | null) => {
    if (el) {
      el.setAttribute('inert', '')
    }
  }, [])

  useLayoutEffect(() => {
    const scroller = f.scrollerRef.current
    if (!scroller) return
    const measure = () => {
      const measured = Math.round(scroller.clientHeight || scroller.offsetHeight || scroller.getBoundingClientRect().height)
      if (measured > 0) {
        setViewportHeight((prev) => (prev === measured ? prev : measured))
      }
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [f.scrollerRef])

  const backdropRowCount =
    skeletonBackdrop && rowCount > 0
      ? Math.min(rowCount, Math.min(GRID_SKELETON_MAX_ROWS, Math.max(GRID_SKELETON_MIN_ROWS, Math.ceil(viewportHeight / rowHeight) + 2)))
      : 0

  return (
    <div ref={f.scrollerRef} id={id} className={`sp-grid${className ? ` ${className}` : ''}`} style={{ height }}>
      <div ref={f.hostRef} className="sp-host" style={{ height: rowCount * rowHeight, minWidth: columns * columnWidth + indent }}>
        {backdropRowCount > 0 ? (
          <div className="sp-skeleton-track" data-skeleton-backdrop="grid" aria-hidden="true" ref={setInertRef}>
            <div className="sp-skeleton-sticky" aria-hidden="true" ref={setInertRef}>
              {Array.from({ length: backdropRowCount }, (_, r) => (
                <div
                  key={r}
                  data-skeleton-row="true"
                  className={`sp-skeleton-row${r % 2 ? ' sp-skeleton-row-odd' : ''}`}
                  style={{ height: rowHeight }}
                  aria-hidden="true"
                  ref={setInertRef}
                >
                  {Array.from({ length: columns }, (_, c) => (
                    <span
                      key={c}
                      className="sp-skeleton-cell"
                      style={{ width: columnWidth, paddingLeft: c === 0 ? indent : 0 }}
                      aria-hidden="true"
                      ref={setInertRef}
                    >
                      <span
                        className="sp-skeleton-bar"
                        style={{ width: `${GRID_SKELETON_WIDTHS[(r * 7 + c * 3) % GRID_SKELETON_WIDTHS.length]}%` }}
                        aria-hidden="true"
                        ref={setInertRef}
                      />
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <BandPortals
          find={f.find}
          bands={f.realBands}
          rowCount={rowCount}
          rowHeight={rowHeight}
          rowsPerChunk={f.rowsPerChunk}
          render={(_band, first, end) => {
            const rows: ReactNode[] = []
            for (let i = first; i < end; i++) {
              rows.push(
                <div
                  key={i}
                  data-row={i}
                  className={`sp-row${i % 2 ? ' sp-row-odd' : ''}`}
                  style={{ height: rowHeight, lineHeight: `${rowHeight - 1}px` }}
                >
                  {getRow(i).map((cell, c) => (
                    <span key={c} className="sp-cell" style={{ width: columnWidth, paddingLeft: c === 0 ? indent : 0 }}>
                      {cell}
                    </span>
                  ))}
                </div>,
              )
            }
            return rows
          }}
        />
      </div>
    </div>
  )
}

/**
 * Text of a table cell that the find bar matches. It is a plain element: the row is real, so the find bar matches this
 * text and highlights it where you see it. The index holds the text of rows that are not real, never of real rows.
 */
export function IndexedText({ text, className, as: Tag = 'span' }: { text: string; className?: string; as?: 'span' | 'strong' | 'mark' }) {
  return <Tag className={className}>{text}</Tag>
}
