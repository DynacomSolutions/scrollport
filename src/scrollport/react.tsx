import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import {
  DEFAULT_ROWS_PER_CHUNK,
  chunkCount,
  chunkOfRow,
  createNativeFind,
  indexTexts,
  bandHostOf,
  placeBandHost,
  rowsOfChunk,
  type BandHosts,
  type NativeFind,
  type NativeFindBase,
  type NativeFindSource,
  type PreparedIndex,
} from './core'
import { INERT_ATTR, useBrowserLayoutEffect, watchFastScroll } from './platform'
import './scrollport.css'

declare const process: { env: { NODE_ENV?: string } }

const IS_DEV = (() => {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
})()

/** Rebuilds in a row with a new accessor and the same rows, before the development warning. */
const UNSTABLE_ACCESSOR_BUILDS = 3

type HookOwned = 'host' | 'onReveal' | 'onActiveRow' | 'onReset' | 'bandHosts' | 'prepared'

/** Where the rows of a band go. The elements stay the same when the index is built again. */
export type BandTargets = { hostOf: (band: number) => HTMLElement }

export type UseFindIndexOptions = Omit<NativeFindBase, HookOwned> &
  NativeFindSource & {
    /** Build the index. Default true. Use false while the host is not in the page. */
    enabled?: boolean
    /** The bands that are in view, plus spare bands. Pass a stable array (`useMemo`). The hook makes these real. */
    viewBands: readonly number[]
    /** The columns that the real rows of `viewBands` draw (a table that draws only the columns in view). Pass a stable array. Default: all. */
    realCells?: readonly number[] | null
    /**
     * Make the index text in slices of about this many ms, so that a large index does not block input. The index is ready
     * after the last slice. Ctrl+F or Cmd+F finishes it at once. Default 0: build it in one task.
     */
    sliceMs?: number
    /** Called before the rows of a hit band are drawn, in the same synchronous update. */
    onWillReveal?: (band: number) => void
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
 * in view, `viewBands`, and the band of the last find hit), `pin`, the band of the last hit (`-1`: none), `releasePin`, and
 * `targets`. The band `pin` draws all columns. Draw the bands with `BandPortals`, and pass `targets` to keep the rows (and
 * the focus in them) in place while the index is built again.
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
    collapseSpaces = false,
    sliceMs = 0,
    onWillReveal,
    onFind,
  } = options
  const per = rowsPerChunk ?? DEFAULT_ROWS_PER_CHUNK
  const maxChunks = validateGeometry(rowCount, rowHeight, per, rowTop ?? 0, sparseMaxChunks)

  const refTarget = isRefObject(host)
  const [refHost, setRefHost] = useState<HTMLElement | null>(null)
  useBrowserLayoutEffect(() => {
    if (!refTarget) return
    const current = host.current
    if (current !== refHost) setRefHost(current)
  })
  const hostEl = refTarget ? refHost : host

  // Model generation token: changes synchronously when any index-building input changes so stale pins discard immediately.
  const model = useMemo(
    () => ({ hostEl, enabled, rowCount, rowHeight, rowTop, getRowText, getRowCells, rowsPerChunk: per, sparseMaxChunks, collapseSpaces }),
    [hostEl, enabled, rowCount, rowHeight, rowTop, getRowText, getRowCells, per, sparseMaxChunks, collapseSpaces],
  )

  const [findState, setFindState] = useState<{ core: NativeFind; model: object } | null>(null)
  const [pinState, setPinState] = useState<{ band: number; model: object } | null>(null)
  const onFindRef = useRef(onFind)
  onFindRef.current = onFind
  const onWillRevealRef = useRef(onWillReveal)
  onWillRevealRef.current = onWillReveal
  const sliceMsRef = useRef(sliceMs)
  sliceMsRef.current = sliceMs

  // The band hosts live as long as the host element, not as long as one index.
  const bandTop = (band: number) => (rowTop ?? 0) + band * per * rowHeight
  const bandTopRef = useRef(bandTop)
  bandTopRef.current = bandTop
  const store = useMemo(() => {
    if (!enabled || !hostEl) return null
    const hosts: BandHosts = new Map()
    const hostOf = (band: number) => hosts.get(band) ?? bandHostOf(hostEl.ownerDocument, hosts, band, bandTopRef.current(band))
    return { hosts, targets: { hostOf } satisfies BandTargets }
  }, [enabled, hostEl])
  useEffect(() => {
    if (!store) return
    return () => {
      for (const el of store.hosts.values()) el.remove()
    }
  }, [store])

  const lastSourceRef = useRef<{ model: typeof model; streak: number } | null>(null)
  const warnUnstableAccessor = () => {
    const prev = lastSourceRef.current
    const streak = prev && prev.model !== model && isSameData(prev.model, model) ? prev.streak + 1 : 0
    lastSourceRef.current = { model, streak }
    if (streak === UNSTABLE_ACCESSOR_BUILDS) {
      console.warn(
        'Scrollport: getRowText or getRowCells is a new function on each render, so the find index is built again each time. ' +
          'Keep the function stable, for example with useCallback.',
      )
    }
  }

  useEffect(() => {
    if (!model.enabled || !model.hostEl || (!model.getRowText && !model.getRowCells)) {
      setFindState((prev) => (prev ? null : prev))
      setPinState((prev) => (prev ? null : prev))
      return
    }
    const target = model.hostEl
    const rows: NativeFindSource = model.getRowCells ? { getRowCells: model.getRowCells } : { getRowText: model.getRowText! }
    const source = { ...rows, rowCount: model.rowCount, rowsPerChunk: model.rowsPerChunk, collapseSpaces: model.collapseSpaces }
    if (IS_DEV) warnUnstableAccessor()

    let core: NativeFind | null = null
    const build = (prepared?: PreparedIndex) => {
      core = createNativeFind({
        ...source,
        host: target,
        rowHeight: model.rowHeight,
        rowTop: model.rowTop,
        sparseMaxChunks: model.sparseMaxChunks,
        bandHosts: store?.hosts,
        prepared,
        // The browser is about to show a match in a hidden chunk. Draw the real rows now, before it scrolls to the match.
        onReveal: (band) =>
          flushSync(() => {
            onWillRevealRef.current?.(band)
            setPinState({ band, model })
          }),
        onReset: () => setPinState((prev) => (prev && prev.model === model ? null : prev)),
      })
      setFindState({ core, model })
      setPinState((prev) => (prev && prev.model !== model ? null : prev))
      onFindRef.current?.(core)
    }

    let stopSlices = () => {}
    if (sliceMsRef.current > 0) stopSlices = buildInSlices(target, indexTexts(source), sliceMsRef.current, build)
    else build()
    return () => {
      stopSlices()
      if (!core) return
      core.destroy()
      onFindRef.current?.(null)
    }
  }, [model, store]) // eslint-disable-line react-hooks/exhaustive-deps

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
  useBrowserLayoutEffect(() => {
    // No index owns the band hosts yet: put them in the page here, in band order.
    if (!find && store && hostEl) for (const k of realBands) placeBandHost(hostEl, store.hosts, k, bandTop(k))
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

  const releasePin = useCallback(() => setPinState(null), [])
  return { find, realBands, pin: activePin, releasePin, targets: store?.targets ?? null }
}

type AccessorModel = Pick<NativeFindBase, 'rowCount' | 'rowHeight' | 'rowTop' | 'rowsPerChunk'> & {
  hostEl: HTMLElement | null
  getRowText?: (row: number) => string
  getRowCells?: (row: number) => readonly string[]
}

/** Two models that differ only in the identity of the accessor: the first, middle and last row read the same. */
function isSameData(a: AccessorModel, b: AccessorModel): boolean {
  if (a.hostEl !== b.hostEl || a.rowCount !== b.rowCount || a.rowHeight !== b.rowHeight || a.rowTop !== b.rowTop) return false
  if (a.rowCount === 0 || a.rowsPerChunk !== b.rowsPerChunk) return false
  if (a.getRowText === b.getRowText && a.getRowCells === b.getRowCells) return false
  const read = (m: AccessorModel, row: number) => (m.getRowCells ? m.getRowCells(row).join('\t') : m.getRowText?.(row))
  try {
    return [0, a.rowCount >> 1, a.rowCount - 1].every((row) => read(a, row) === read(b, row))
  } catch {
    return false // the old accessor may read rows that are gone
  }
}

/** Run `work` in slices of `sliceMs`, then call `done`. Ctrl+F or Cmd+F finishes it at once. Returns a cancel function. */
function buildInSlices(
  host: HTMLElement,
  work: Generator<void, string[], void>,
  sliceMs: number,
  done: (prepared: PreparedIndex) => void,
): () => void {
  const win = host.ownerDocument.defaultView as Window
  let ms = 0
  let timer = 0
  const cancel = () => {
    win.clearTimeout(timer)
    win.removeEventListener('keydown', onKey, true)
  }
  const run = (budget: number) => {
    const start = win.performance.now()
    let step = work.next()
    while (!step.done && win.performance.now() - start < budget) step = work.next()
    ms += win.performance.now() - start
    if (step.done) {
      cancel()
      done({ texts: step.value, ms })
    } else {
      timer = win.setTimeout(run, 0, sliceMs)
    }
  }
  const onKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
      win.clearTimeout(timer)
      run(Infinity)
    }
  }
  win.addEventListener('keydown', onKey, true)
  run(sliceMs)
  return cancel
}

/**
 * Draws the rows of each real band into the band host of the core (a portal). `render(band, firstRow, endRow)` returns
 * the rows. Before a host element exists, the band is drawn in its own box in place, so that the first paint is not empty.
 * With `targets` from `useFindIndex`, the rows stay mounted while the index is built again.
 */
export function BandPortals({
  find,
  targets,
  bands,
  render,
  rowCount,
  rowHeight,
  rowTop = 0,
  rowsPerChunk = DEFAULT_ROWS_PER_CHUNK,
}: {
  find: NativeFind | null
  targets?: BandTargets | null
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
        if (targets) return createPortal(render(k, first, end), targets.hostOf(k), String(k))
        if (find && k < find.chunkCount) return createPortal(render(k, first, end), find.bandHost(k), String(k))
        return (
          <div
            key={k}
            data-sp-band-fallback={k}
            style={{ position: 'absolute', insetInlineStart: 0, top: rowTop + first * rowHeight, minWidth: '100%', width: 'max-content', zIndex: 1 }}
          >
            {render(k, first, end)}
          </div>
        )
      })}
    </>
  )
}

type View = { first: number; end: number }

export type UseNativeFindOptions = Omit<NativeFindBase, HookOwned | 'rowTop'> &
  NativeFindSource & {
    /** The columns that the real rows of visible bands draw. Pass a stable array. Default: all. */
    realCells?: readonly number[] | null
    /** Rows to draw above and below the rows in view. Default 4. */
    overscan?: number
    /** See `UseFindIndexOptions`. */
    sliceMs?: number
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
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
    resize?.observe(scroller)
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', schedule)
      resize?.disconnect()
    }
  }, [scrollerEl, rowCount, rowHeight, overscan])

  const viewBands = useMemo(() => bandsOfRows(view.first, view.end - 1, rowCount, per), [view.first, view.end, rowCount, per])
  const { find, realBands, pin, targets } = useFindIndex(hostEl, { ...options, viewBands })
  return { scrollerRef, hostRef, find, realBands, pin, targets, rowsPerChunk: per }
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
  /** Name of the table for assistive technology. */
  ariaLabel?: string
  /** Called with the core object when it is ready, and with `null` when it is gone. */
  onFind?: (find: NativeFind | null) => void
  /** Render a viewport-bounded shimmering skeleton backdrop behind virtual rows during fast scrolling. Default true. */
  skeletonBackdrop?: boolean
}

const GRID_SKELETON_MIN_ROWS = 12
const GRID_SKELETON_MAX_ROWS = 120
const GRID_SKELETON_WIDTHS = [68, 52, 76, 60, 82, 48, 72, 58] as const
/** Above this row count the index text is made in slices, so that it does not block input. */
const SLICE_ROWS = 10_000
const SLICE_MS = 12

/** The slice budget for a row count. Small lists build at once. */
export const sliceMsFor = (rowCount: number): number => (rowCount > SLICE_ROWS ? SLICE_MS : 0)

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
    ariaLabel,
    onFind,
    skeletonBackdrop = true,
  } = props
  const indent = 8
  const f = useNativeFind({ rowCount, rowHeight, getRowCells: getRow, sliceMs: sliceMsFor(rowCount), onFind })
  const [viewportHeight, setViewportHeight] = useState(640)

  useEffect(() => {
    const scroller = f.scrollerRef.current
    return scroller ? watchFastScroll(scroller) : undefined
  }, [f.scrollerRef])

  useBrowserLayoutEffect(() => {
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
      <div
        ref={f.hostRef}
        className="sp-host"
        role="table"
        aria-label={ariaLabel}
        aria-rowcount={rowCount}
        aria-colcount={columns}
        style={{ height: rowCount * rowHeight, minWidth: columns * columnWidth + indent }}
      >
        {backdropRowCount > 0 ? (
          <div className="sp-skeleton-track" data-skeleton-backdrop="grid" aria-hidden="true" {...INERT_ATTR}>
            <div className="sp-skeleton-sticky" aria-hidden="true" {...INERT_ATTR}>
              {Array.from({ length: backdropRowCount }, (_, r) => (
                <div
                  key={r}
                  data-skeleton-row="true"
                  className={`sp-skeleton-row${r % 2 ? ' sp-skeleton-row-odd' : ''}`}
                  style={{ height: rowHeight }}
                  aria-hidden="true"
                  {...INERT_ATTR}
                >
                  {Array.from({ length: columns }, (_, c) => (
                    <span
                      key={c}
                      className="sp-skeleton-cell"
                      style={{ width: columnWidth, paddingInlineStart: c === 0 ? indent : 0 }}
                      aria-hidden="true"
                      {...INERT_ATTR}
                    >
                      <span
                        className="sp-skeleton-bar"
                        style={{ width: `${GRID_SKELETON_WIDTHS[(r * 7 + c * 3) % GRID_SKELETON_WIDTHS.length]}%` }}
                        aria-hidden="true"
                        {...INERT_ATTR}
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
          targets={f.targets}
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
                  role="row"
                  aria-rowindex={i + 1}
                  className={`sp-row${i % 2 ? ' sp-row-odd' : ''}`}
                  style={{ height: rowHeight, lineHeight: `${rowHeight - 1}px` }}
                >
                  {getRow(i).map((cell, c) => (
                    <span key={c} role="cell" aria-colindex={c + 1} className="sp-cell" style={{ width: columnWidth, paddingInlineStart: c === 0 ? indent : 0 }}>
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
