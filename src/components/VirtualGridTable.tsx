import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type ExpandedState,
  type OnChangeFn,
  type Row,
  type SortingState,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { DEFAULT_ROWS_PER_CHUNK, type NativeFind } from '../scrollport/core'
import { BandPortals, bandsOfRows, useFindIndex } from '../scrollport/react'

const CARD_ROWS_PER_CHUNK = 8
const CARD_ESTIMATE_HEIGHT = 280
const CARD_GROUP_ESTIMATE_HEIGHT = 160
const CARD_GAP = 10

export type ColumnMeta<TData extends object = object> = {
  fixed?: boolean
  minPx?: number
  numeric?: boolean
  sticky?: boolean
  /**
   * The text that the cell shows, for native find. Needed for a cell that draws more than the plain value (a formatted
   * number, a name with a handle). Without it the index holds `String(row.getValue(columnId))`.
   */
  findText?: (row: Row<TData>) => string
}

export type TableDisplayMode = 'table' | 'card' | 'auto'

export type VirtualGridTableProps<TData extends object> = {
  tableId: string
  data: TData[]
  columns: ColumnDef<TData>[]
  getRowId?: (originalRow: TData, index: number, parent?: Row<TData>) => string
  getSubRows?: (row: TData) => TData[] | undefined
  storageKey?: string
  rowHeight?: number
  edgeGutter?: number
  isSubheaderRow?: (row: Row<TData>) => boolean
  canSubheaderStick?: (row: Row<TData>) => boolean
  autoExpandedRowIds?: string[]
  displayMode?: TableDisplayMode
  mobileBreakpoint?: number
  sorting?: SortingState
  onSortingChange?: OnChangeFn<SortingState>
  autoScrollX?: 'left' | 'right' | 'off'
  /** Increment to re-apply the current horizontal auto-scroll direction on the same mount. */
  autoScrollXTrigger?: number
  /**
   * Native find: the browser find bar (Ctrl+F) finds text in every expanded row of the table or card view, including
   * rows that are not drawn. In table mode, rows near the view draw the visible and sticky columns as real cells, while
   * the hidden index holds the remaining columns; the pinned match band draws all columns so native find can scroll to
   * any cell. In card mode, department headers and user cards form one flattened virtualised sequence with bounded DOM.
   * Draw cell text with `IndexedText` (a plain element), and give `meta.findText` to every column whose cell shows more
   * than the plain value, matching the cell text exactly. Columns use their pixel `size` (no flexible tracks).
   */
  nativeFind?: boolean
  /** Override the hidden index chunk size (defaults to 64 in table mode and 8 in card mode). */
  rowsPerChunk?: number
  /** Called with the find index when it is ready and with `null` when it is gone. */
  onFind?: (find: NativeFind | null) => void
  /** Start with every group row expanded when the user has no saved state. */
  defaultExpanded?: boolean
}

type ScrollDerivedState = {
  isScrolledY: boolean
  lastLeftStickyIndex: number
  activeStickySubheaderIndex: number
  showStickySubheaderOverlay: boolean
}

type CachedRowCells = {
  id: string
  state: number
  cells: readonly string[]
}

const INITIAL_SCROLL_DERIVED: ScrollDerivedState = {
  isScrolledY: false,
  lastLeftStickyIndex: -1,
  activeStickySubheaderIndex: -1,
  showStickySubheaderOverlay: false,
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]'

function findLastSubheaderAtOrAbove(
  subheaders: readonly { index: number }[],
  scrollTop: number,
  rowHeight: number,
): { index: number } | null {
  let lo = 0
  let hi = subheaders.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (subheaders[mid].index * rowHeight <= scrollTop) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best >= 0 ? subheaders[best] : null
}

function computeScrollDerived(
  scrollLeft: number,
  scrollTop: number,
  stickyIndices: readonly number[],
  stickyActiveThresholdByIndex: ReadonlyMap<number, number>,
  stickableSubheaders: readonly { index: number }[],
  rowHeight: number,
): ScrollDerivedState {
  let lastLeftStickyIndex = -1
  for (let i = stickyIndices.length - 1; i >= 0; i -= 1) {
    const idx = stickyIndices[i]
    if (scrollLeft > (stickyActiveThresholdByIndex.get(idx) ?? Number.POSITIVE_INFINITY)) {
      lastLeftStickyIndex = idx
      break
    }
  }

  const active = findLastSubheaderAtOrAbove(stickableSubheaders, scrollTop, rowHeight)
  const activeStickySubheaderIndex = active ? active.index : -1
  const showStickySubheaderOverlay = active !== null && scrollTop > active.index * rowHeight

  return {
    isScrolledY: scrollTop > 0,
    lastLeftStickyIndex,
    activeStickySubheaderIndex,
    showStickySubheaderOverlay,
  }
}

export function VirtualGridTable<TData extends object>({
  tableId,
  data,
  columns,
  getRowId,
  getSubRows,
  storageKey,
  rowHeight = 46,
  edgeGutter = 0,
  isSubheaderRow,
  canSubheaderStick,
  autoExpandedRowIds,
  displayMode = 'auto',
  mobileBreakpoint = 900,
  sorting: controlledSorting,
  onSortingChange,
  autoScrollX = 'off',
  autoScrollXTrigger = 0,
  nativeFind = false,
  rowsPerChunk,
  onFind,
  defaultExpanded = false,
}: VirtualGridTableProps<TData>) {
  const effectiveStorageKey = storageKey ?? `table.${tableId}.column-sizing`
  const expandedStorageKey = `table.${tableId}.expanded`
  const [expanded, setExpanded] = useState<ExpandedState>(() => {
    try {
      const raw = window.localStorage.getItem(expandedStorageKey)
      if (!raw) {
        return defaultExpanded ? true : {}
      }
      const parsed = JSON.parse(raw)
      if (parsed === true) {
        return true
      }
      return typeof parsed === 'object' && parsed !== null ? (parsed as ExpandedState) : {}
    } catch {
      return {}
    }
  })
  const [scrollDerived, setScrollDerived] = useState<ScrollDerivedState>(INITIAL_SCROLL_DERIVED)
  const [hoveredResizeColumnId, setHoveredResizeColumnId] = useState<string | null>(null)
  const [hoveredSortColumnId, setHoveredSortColumnId] = useState<string | null>(null)
  const [isShiftPressed, setIsShiftPressed] = useState(false)
  const [sorting, setSorting] = useState<SortingState>([])
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(() => {
    try {
      const raw = window.localStorage.getItem(effectiveStorageKey)
      if (!raw) {
        return {}
      }
      const parsed = JSON.parse(raw)
      return typeof parsed === 'object' && parsed !== null ? (parsed as ColumnSizingState) : {}
    } catch {
      return {}
    }
  })

  const tableContainerRef = useRef<HTMLDivElement>(null)
  const tableInnerRef = useRef<HTMLDivElement>(null)
  const stickyOverlayRef = useRef<HTMLDivElement>(null)
  const [isMobileViewport, setIsMobileViewport] = useState(() => window.matchMedia(`(max-width: ${mobileBreakpoint}px)`).matches)
  const effectiveSorting = controlledSorting ?? sorting
  const effectiveExpanded = useMemo<ExpandedState>(() => {
    if (!autoExpandedRowIds || autoExpandedRowIds.length === 0) {
      return expanded
    }
    if (expanded === true) {
      return true
    }
    const base = expanded ?? {}
    const next: Record<string, boolean> = { ...base }
    for (const rowId of autoExpandedRowIds) {
      next[rowId] = true
    }
    return next
  }, [autoExpandedRowIds, expanded])

  const table = useReactTable({
    data,
    columns,
    state: { expanded: effectiveExpanded, columnSizing, sorting: effectiveSorting },
    onExpandedChange: setExpanded,
    onColumnSizingChange: setColumnSizing,
    onSortingChange: onSortingChange ?? setSorting,
    getRowId,
    getSubRows,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableColumnResizing: true,
    enableSorting: true,
    enableMultiSort: true,
    // Native find: a resize changes the widths when the mouse is released, so the real rows are not drawn again for each pixel.
    columnResizeMode: nativeFind ? 'onEnd' : 'onChange',
    defaultColumn: {
      minSize: 90,
      size: 140,
      maxSize: 560,
    },
  })

  useEffect(() => {
    try {
      window.localStorage.setItem(effectiveStorageKey, JSON.stringify(columnSizing))
    } catch {
      // Ignore storage errors when localStorage is unavailable or full.
    }
  }, [columnSizing, effectiveStorageKey])

  useEffect(() => {
    try {
      window.localStorage.setItem(expandedStorageKey, JSON.stringify(expanded))
    } catch {
      // Ignore storage errors when localStorage is unavailable or full.
    }
  }, [expanded, expandedStorageKey])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Shift') {
        setIsShiftPressed(true)
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') {
        setIsShiftPressed(false)
      }
    }
    const onBlur = () => {
      setIsShiftPressed(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  useEffect(() => {
    const media = window.matchMedia(`(max-width: ${mobileBreakpoint}px)`)
    const onChange = () => {
      setIsMobileViewport(media.matches)
    }
    onChange()
    media.addEventListener('change', onChange)
    return () => {
      media.removeEventListener('change', onChange)
    }
  }, [mobileBreakpoint])

  const rows = table.getRowModel().rows
  const visibleColumns = table.getVisibleLeafColumns()
  const resolvedDisplayMode: Exclude<TableDisplayMode, 'auto'> = displayMode === 'auto' ? (isMobileViewport ? 'card' : 'table') : displayMode
  const isTableMode = resolvedDisplayMode === 'table'
  const isCardMode = resolvedDisplayMode === 'card'
  const resizingColumnId = visibleColumns.find((column) => column.getIsResizing())?.id ?? null
  const highlightedResizeColumnId = resizingColumnId ?? hoveredResizeColumnId

  const { colStarts, totalColWidth, stickyLeftById, stickyIndices, stickyActiveThresholdByIndex } = useMemo(() => {
    const starts: number[] = []
    let runningStart = 0
    const leftById = new Map<string, number>()
    let stickyRunningLeft = 0
    const indices: number[] = []

    for (let i = 0; i < visibleColumns.length; i += 1) {
      const column = visibleColumns[i]
      starts.push(runningStart)
      const size = column.getSize()
      runningStart += size
      const meta = (column.columnDef.meta ?? {}) as ColumnMeta
      if (meta.sticky) {
        leftById.set(column.id, stickyRunningLeft)
        stickyRunningLeft += size
        indices.push(i)
      }
    }

    const thresholds = new Map<number, number>()
    for (const index of indices) {
      const column = visibleColumns[index]
      const stickyLeft = leftById.get(column.id) ?? edgeGutter
      const naturalLeft = edgeGutter + (starts[index] ?? 0)
      thresholds.set(index, Math.max(0, naturalLeft - stickyLeft))
    }

    return {
      colStarts: starts,
      totalColWidth: runningStart,
      stickyLeftById: leftById,
      stickyIndices: indices,
      stickyActiveThresholdByIndex: thresholds,
    }
  }, [visibleColumns, columnSizing, edgeGutter])

  const stickableSubheaders = useMemo(() => {
    if (!isSubheaderRow || !isTableMode) {
      return [] as { row: Row<TData>; index: number }[]
    }
    const list: { row: Row<TData>; index: number }[] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      if (isSubheaderRow(row) && (canSubheaderStick ? canSubheaderStick(row) : true)) {
        list.push({ row, index: i })
      }
    }
    return list
  }, [rows, isSubheaderRow, canSubheaderStick, isTableMode])

  useEffect(() => {
    if (!isTableMode) {
      setScrollDerived((prev) => (prev === INITIAL_SCROLL_DERIVED ? prev : INITIAL_SCROLL_DERIVED))
      return
    }
    const scrollEl = tableContainerRef.current
    if (!scrollEl) {
      return
    }

    let frame = 0
    const measure = () => {
      frame = 0
      const next = computeScrollDerived(
        scrollEl.scrollLeft,
        scrollEl.scrollTop,
        stickyIndices,
        stickyActiveThresholdByIndex,
        stickableSubheaders,
        rowHeight,
      )
      setScrollDerived((prev) =>
        prev.isScrolledY === next.isScrolledY &&
        prev.lastLeftStickyIndex === next.lastLeftStickyIndex &&
        prev.activeStickySubheaderIndex === next.activeStickySubheaderIndex &&
        prev.showStickySubheaderOverlay === next.showStickySubheaderOverlay
          ? prev
          : next,
      )
    }

    const onScroll = () => {
      if (!frame) {
        frame = requestAnimationFrame(measure)
      }
    }

    measure()
    scrollEl.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scrollEl.removeEventListener('scroll', onScroll)
    }
  }, [isTableMode, stickyIndices, stickyActiveThresholdByIndex, stickableSubheaders, rowHeight])

  const findEnabled = nativeFind
  const columnVirtualizer = useVirtualizer({
    enabled: isTableMode,
    horizontal: true,
    count: visibleColumns.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: (index) => visibleColumns[index]?.getSize() ?? 140,
    overscan: 4,
  })

  const rowVirtualizer = useVirtualizer({
    enabled: isTableMode,
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => rowHeight,
    // Native find swaps rows in bands (and draws all columns for the pinned hit band), so keep overscan small.
    overscan: findEnabled ? 2 : 12,
  })

  const cardItemVirtualizer = useVirtualizer({
    enabled: isCardMode,
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: (index) => {
      const row = rows[index]
      if (!row) {
        return CARD_ESTIMATE_HEIGHT
      }
      return isSubheaderRow && isSubheaderRow(row) ? CARD_GROUP_ESTIMATE_HEIGHT : CARD_ESTIMATE_HEIGHT
    },
    gap: CARD_GAP,
    overscan: 2,
  })

  const virtualColumns = isTableMode ? columnVirtualizer.getVirtualItems() : []
  const virtualRows = isTableMode ? rowVirtualizer.getVirtualItems() : []
  const virtualCardItems = isCardMode ? cardItemVirtualizer.getVirtualItems() : []

  const { isScrolledY, lastLeftStickyIndex, activeStickySubheaderIndex, showStickySubheaderOverlay } = scrollDerived
  const activeStickySubheaderRow =
    isTableMode && activeStickySubheaderIndex >= 0 && activeStickySubheaderIndex < rows.length
      ? rows[activeStickySubheaderIndex]
      : null
  const activeStickySubheaderId = activeStickySubheaderRow?.id ?? null
  const activeStickySubheaderExpanded = activeStickySubheaderRow?.getIsExpanded() ?? false
  const hasActiveStickySubheader = showStickySubheaderOverlay && activeStickySubheaderRow !== null

  const renderIndices = useMemo(() => {
    const set = new Set<number>(stickyIndices)
    for (const item of virtualColumns) {
      set.add(item.index)
    }
    return Array.from(set).sort((a, b) => a - b)
  }, [stickyIndices, virtualColumns])

  // Native find. The index holds the text of every expanded row of the row model, in the order that the table shows it.
  // Cell texts are cached per underlying row record and expansion/depth state, so sorts and unrelated toggles reuse them.
  const findCellCache = useMemo(() => new WeakMap<TData, CachedRowCells>(), [columns, visibleColumns])
  const getRowCells = useCallback(
    (index: number): readonly string[] => {
      const row = rows[index]
      const original = row.original
      const state = (row.depth << 2) | (row.getCanExpand() ? (row.getIsExpanded() ? 1 : 2) : 0)
      const cached = findCellCache.get(original)
      if (cached && cached.id === row.id && cached.state === state) {
        return cached.cells
      }
      const cells = visibleColumns.map((column) => {
        const meta = (column.columnDef.meta ?? {}) as ColumnMeta<TData>
        return meta.findText ? meta.findText(row) : String(row.getValue(column.id) ?? '')
      })
      findCellCache.set(original, { id: row.id, state, cells })
      return cells
    },
    [rows, visibleColumns, findCellCache],
  )

  const headerHeight = table.getHeaderGroups().length * rowHeight
  const activeFindPerChunk = rowsPerChunk ?? (isCardMode ? CARD_ROWS_PER_CHUNK : DEFAULT_ROWS_PER_CHUNK)
  const activeRowHeight = isCardMode ? CARD_ESTIMATE_HEIGHT : rowHeight
  const activeRowTop = isCardMode ? 0 : headerHeight
  const activeVirtualItems = isCardMode ? virtualCardItems : virtualRows
  const viewFirst = activeVirtualItems.length ? activeVirtualItems[0].index : 0
  const viewLast = activeVirtualItems.length ? activeVirtualItems[activeVirtualItems.length - 1].index : -1
  const viewBands = useMemo(
    () => bandsOfRows(viewFirst, viewLast, rows.length, activeFindPerChunk),
    [viewFirst, viewLast, rows.length, activeFindPerChunk],
  )
  // In table mode, real rows in view draw visible and sticky columns while the index keeps omitted columns.
  // In card mode, every mounted card draws all populated columns, so realCells is null.
  const allColumnsRendered = isCardMode || renderIndices.length === visibleColumns.length
  const renderKey = allColumnsRendered ? '' : renderIndices.join(',')
  const realCells = useMemo(
    () => (findEnabled && isTableMode && !allColumnsRendered ? renderIndices : null),
    [findEnabled, isTableMode, allColumnsRendered, renderKey], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const { find: findCore, realBands, pin } = useFindIndex(tableInnerRef, {
    enabled: findEnabled,
    realCells,
    rowCount: rows.length,
    rowHeight: activeRowHeight,
    rowTop: activeRowTop,
    getRowCells,
    rowsPerChunk: activeFindPerChunk,
    viewBands,
    onFind,
  })

  // Keep the sticky overlay interactive (buttons stay clickable) while marking its duplicate text nodes inert for native Find.
  useLayoutEffect(() => {
    const overlayEl = stickyOverlayRef.current
    if (!overlayEl) {
      return
    }
    const tds = overlayEl.querySelectorAll<HTMLElement>('.td')
    if (!findEnabled) {
      for (const td of tds) {
        td.removeAttribute('inert')
        for (const el of td.querySelectorAll<HTMLElement>('[data-sp-overlay-inert]')) {
          el.removeAttribute('inert')
          el.removeAttribute('data-sp-overlay-inert')
        }
      }
      return
    }
    for (const td of tds) {
      const interactives = td.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)
      if (interactives.length === 0) {
        td.setAttribute('inert', '')
        continue
      }
      td.removeAttribute('inert')
      for (const control of interactives) {
        control.removeAttribute('inert')
        if (!control.getAttribute('aria-label')) {
          const text = control.textContent?.replace(/\s+/g, ' ').trim()
          if (text) {
            control.setAttribute('aria-label', text)
          }
        }
        for (const child of Array.from(control.children)) {
          const childEl = child as HTMLElement
          if (!childEl.matches(INTERACTIVE_SELECTOR) && !childEl.querySelector(INTERACTIVE_SELECTOR)) {
            childEl.setAttribute('inert', '')
            childEl.setAttribute('data-sp-overlay-inert', '')
          }
        }
      }
    }
  }, [findEnabled, hasActiveStickySubheader, activeStickySubheaderId, activeStickySubheaderExpanded, renderKey, visibleColumns])

  const topSpacer = !findEnabled && isTableMode && virtualRows.length > 0 ? virtualRows[0].start : 0
  const bottomSpacer =
    !findEnabled && isTableMode && virtualRows.length > 0 ? rowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end : 0

  const trackForIndex = useCallback(
    (index: number): string => {
      const column = visibleColumns[index]
      const meta = (column.columnDef.meta ?? {}) as ColumnMeta
      const size = column.getSize()
      const minPx = Math.max(meta.minPx ?? column.columnDef.minSize ?? 90, 70)
      const wasResized = Object.prototype.hasOwnProperty.call(columnSizing, column.id)

      if (meta.fixed || wasResized || nativeFind) {
        return `${size}px`
      }

      return `minmax(${minPx}px, 1fr)`
    },
    [visibleColumns, columnSizing, nativeFind],
  )

  // The grid of a row that draws the columns `indices`. A column that is not drawn leaves space: a gap track of its width keeps
  // the drawn columns on their places (a column between two drawn columns, for example under the sticky columns).
  const layoutOf = useCallback(
    (indices: readonly number[]) => {
      const colEnd = (index: number) => colStarts[index] + (visibleColumns[index]?.getSize() ?? 0)
      const gapBefore = (position: number): number =>
        position === 0 ? 0 : Math.max(0, colStarts[indices[position]] - colEnd(indices[position - 1]))
      const first = indices[0] ?? 0
      const last = indices[indices.length - 1] ?? -1
      const leftPad = colStarts[first] ?? 0
      const rightPad = last >= 0 ? totalColWidth - colEnd(last) : 0
      const tracks = indices.flatMap((index, position) => {
        const gap = gapBefore(position)
        return gap > 0 ? [`${gap}px`, trackForIndex(index)] : [trackForIndex(index)]
      })
      return {
        gridTemplateColumns: `${edgeGutter}px ${leftPad}px ${tracks.join(' ')} ${rightPad}px ${edgeGutter}px`,
        renderCells: (render: (index: number) => ReactNode): ReactNode[] =>
          indices.flatMap((index, position) =>
            gapBefore(position) > 0 ? [<div key={`gap-${index}`} aria-hidden="true" />, render(index)] : [render(index)],
          ),
      }
    },
    [colStarts, visibleColumns, totalColWidth, edgeGutter, trackForIndex],
  )

  const viewLayout = useMemo(() => layoutOf(renderIndices), [layoutOf, renderIndices])
  const { gridTemplateColumns, renderCells } = viewLayout
  // The band of the last find hit draws every column: the match may lie in a column that the view does not draw.
  const allIndices = useMemo(() => visibleColumns.map((_, index) => index), [visibleColumns])
  const fullLayout = useMemo(() => (findEnabled && isTableMode && pin >= 0 ? layoutOf(allIndices) : null), [findEnabled, isTableMode, pin, layoutOf, allIndices])

  const stickyStyle = (stickyLeft: number): CSSProperties =>
    ({ '--sticky-left': `${edgeGutter + stickyLeft}px` }) as CSSProperties

  useEffect(() => {
    if (resolvedDisplayMode !== 'table' || autoScrollX === 'off') {
      return
    }
    const scrollEl = tableContainerRef.current
    if (!scrollEl) {
      return
    }
    const targetLeft = autoScrollX === 'left' ? 0 : Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth)
    if (typeof scrollEl.scrollTo === 'function') {
      scrollEl.scrollTo({ left: targetLeft })
    } else {
      scrollEl.scrollLeft = targetLeft
    }
  }, [autoScrollX, autoScrollXTrigger, resolvedDisplayMode])

  const renderBodyRow = (rowIndex: number, allColumns = false): ReactNode => {
    const layout = allColumns ? (fullLayout ?? layoutOf(allIndices)) : viewLayout
    const row = rows[rowIndex]
    const cells = row.getVisibleCells()
    const cellsByColumnId = new Map(cells.map((cell) => [cell.column.id, cell]))

    const rowIsSubheader = isSubheaderRow ? isSubheaderRow(row) : false
    const isSourceUnderStickyOverlay = showStickySubheaderOverlay && rowIsSubheader && row.id === activeStickySubheaderId

    return (
      <div
        key={row.id}
        data-row={rowIndex}
        className={`grid-row body-row${rowIsSubheader ? ' row-department' : ' row-user'}${
          isSourceUnderStickyOverlay ? ' source-under-sticky-overlay' : ''
        }${rowIndex === rows.length - 1 ? ' is-last-row' : ''}`}
        style={{ gridTemplateColumns: layout.gridTemplateColumns, height: rowHeight }}
      >
        <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" />
        <div aria-hidden="true" />

        {layout.renderCells((index) => {
          const column = visibleColumns[index]
          const cell = cellsByColumnId.get(column.id)
          const meta = (column.columnDef.meta ?? {}) as ColumnMeta
          const numericClass = meta.numeric ? ' cell-numeric' : ''
          const stickyClass = meta.sticky ? ' sticky-col' : ''
          const leftShadowClass = meta.sticky && index === lastLeftStickyIndex ? ' sticky-col-shadow-left' : ''
          const resizeHighlightClass = column.id === highlightedResizeColumnId ? ' col-resize-highlight' : ''
          const stickyLeft = stickyLeftById.get(column.id) ?? 0

          if (!cell) {
            return (
              <div
                key={`missing-${row.id}-${column.id}`}
                data-col={index}
                className={`td${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
                style={stickyStyle(stickyLeft)}
                aria-hidden="true"
              />
            )
          }

          return (
            <div
              key={cell.id}
              data-col={index}
              className={`td${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
              style={stickyStyle(stickyLeft)}
            >
              <span className="sticky-surface">{flexRender(cell.column.columnDef.cell, cell.getContext())}</span>
            </div>
          )
        })}

        <div aria-hidden="true" />
        <div className="edge-col edge-end sticky-edge sticky-edge-end" aria-hidden="true" />
      </div>
    )
  }

  if (isCardMode) {
    const hasActualValue = (row: Row<TData>, columnId: string): boolean => {
      const original = row.original as Record<string, unknown>
      if (!(columnId in original)) {
        return true
      }
      const value = original[columnId]
      if (value === null || value === undefined) {
        return false
      }
      if (typeof value === 'string') {
        return value.trim().length > 0
      }
      return true
    }

    const renderCardItem = (rowIndex: number, explicitStart?: number): ReactNode => {
      const row = rows[rowIndex]
      if (!row) {
        return null
      }
      const rowIsSubheader = isSubheaderRow ? isSubheaderRow(row) : false
      const cellsByColumnId = new Map(row.getVisibleCells().map((cell) => [cell.column.id, cell]))
      const rowCells = findEnabled ? getRowCells(rowIndex) : null
      const start =
        explicitStart ?? cardItemVirtualizer.measurementsCache[rowIndex]?.start ?? rowIndex * (CARD_ESTIMATE_HEIGHT + CARD_GAP)

      return (
        <article
          key={`card-${row.id}`}
          ref={cardItemVirtualizer.measureElement}
          data-index={rowIndex}
          data-row={rowIndex}
          className={`${rowIsSubheader ? 'card-group-card' : 'card-subcard'} card-virtual-item`}
          style={{ transform: `translateY(${start}px)` }}
        >
          <div className="card-details">
            {visibleColumns.map((column, colIndex) => {
              const cell = cellsByColumnId.get(column.id)
              if (!cell) {
                return null
              }
              const populated = rowCells ? rowCells[colIndex]?.trim().length > 0 : hasActualValue(row, column.id)
              if (!populated) {
                return null
              }
              const meta = (column.columnDef.meta ?? {}) as ColumnMeta

              return (
                <div
                  key={`${rowIsSubheader ? 'group' : 'sub'}-card-field-${cell.id}`}
                  className={`card-field${meta.numeric ? ' card-field-numeric' : ''}`}
                >
                  <span className="card-field-label" {...(findEnabled ? { inert: '' as unknown as boolean } : null)}>
                    {String(column.columnDef.header)}
                  </span>
                  <span className="card-field-value">{flexRender(cell.column.columnDef.cell, cell.getContext())}</span>
                </div>
              )
            })}
          </div>
        </article>
      )
    }

    const cardTotalHeight = Math.max(cardItemVirtualizer.getTotalSize(), rows.length > 0 ? activeRowHeight : 0)

    return (
      <div className="card-wrap" ref={tableContainerRef}>
        <div
          className={`card-groups-virtual${findEnabled ? ' is-native-find' : ''}`}
          ref={tableInnerRef}
          style={{ height: `${cardTotalHeight}px` }}
        >
          {findEnabled ? (
            <BandPortals
              find={findCore}
              bands={realBands}
              rowCount={rows.length}
              rowHeight={activeRowHeight}
              rowTop={0}
              rowsPerChunk={activeFindPerChunk}
              render={(_band, first, end) => Array.from({ length: end - first }, (_, j) => renderCardItem(first + j))}
            />
          ) : (
            virtualCardItems.map((virtualItem) => renderCardItem(virtualItem.index, virtualItem.start))
          )}
        </div>
      </div>
    )
  }

  const overlayCellsByColumnId =
    hasActiveStickySubheader && activeStickySubheaderRow
      ? new Map(activeStickySubheaderRow.getVisibleCells().map((cell) => [cell.column.id, cell]))
      : null

  return (
    <div className="table-wrap" ref={tableContainerRef}>
      <div
        className={`table-inner${findEnabled ? ' is-native-find' : ''}`}
        ref={tableInnerRef}
        style={
          {
            width: `max(${totalColWidth + edgeGutter * 2}px, 100%)`,
            '--row-height': `${rowHeight}px`,
            '--header-height': `${headerHeight}px`,
            ...(findEnabled ? { height: headerHeight + rows.length * rowHeight } : null),
          } as CSSProperties
        }
      >
        {table.getHeaderGroups().map((headerGroup) => (
          <div
            key={headerGroup.id}
            className={`grid-row header-row${isScrolledY ? ' is-vertically-sticky' : ''}${
              !hasActiveStickySubheader && isScrolledY ? ' top-sticky-shadow' : ''
            }`}
            style={{ gridTemplateColumns, height: rowHeight }}
          >
            <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" />
            <div aria-hidden="true" />

            {renderCells((index) => {
              const column = visibleColumns[index]
              const header = headerGroup.headers[column.getIndex()]
              const meta = (column.columnDef.meta ?? {}) as ColumnMeta
              const numericClass = meta.numeric ? ' cell-numeric' : ''
              const stickyClass = meta.sticky ? ' sticky-col' : ''
              const leftShadowClass = meta.sticky && index === lastLeftStickyIndex ? ' sticky-col-shadow-left' : ''
              const resizeHighlightClass = column.id === highlightedResizeColumnId ? ' col-resize-highlight' : ''
              const stickyLeft = stickyLeftById.get(column.id) ?? 0

              const sorted = header.column.getIsSorted()
              const sortSymbol = sorted === 'asc' ? '↑' : sorted === 'desc' ? '↓' : ''
              const isSortHovered = hoveredSortColumnId === column.id
              const hasOtherSort = effectiveSorting.some((entry) => entry.id !== column.id)
              const showPreviewSort = !sorted && isSortHovered
              const showShiftHint = showPreviewSort && hasOtherSort

              return (
                <div
                  key={header.id}
                  className={`th${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
                  title={String(column.columnDef.header)}
                  style={stickyStyle(stickyLeft)}
                >
                  <span className="sticky-surface">
                    <button
                      type="button"
                      className="header-sort-button"
                      onClick={header.column.getToggleSortingHandler()}
                      onMouseEnter={() => setHoveredSortColumnId(column.id)}
                      onMouseLeave={() => setHoveredSortColumnId(null)}
                      title={
                        showShiftHint
                          ? `Shift+Click to add ${String(column.columnDef.header)} to current sorting`
                          : sorted === 'asc'
                            ? `Sort ${String(column.columnDef.header)} descending`
                            : sorted === 'desc'
                              ? `Disable sorting for ${String(column.columnDef.header)}`
                              : `Sort ${String(column.columnDef.header)} ascending`
                      }
                    >
                      <span className="header-label">
                        {header.isPlaceholder ? null : flexRender(column.columnDef.header, header.getContext())}
                      </span>
                      <span className={`header-sort-indicator${sorted ? ' is-active' : ''}${showPreviewSort ? ' is-preview' : ''}`} aria-hidden="true">
                        {sortSymbol || (showPreviewSort ? '↑' : '')}
                      </span>
                      {showShiftHint ? (
                        <span className={`header-sort-shift-hint${isShiftPressed ? ' is-active' : ''}`} aria-hidden="true">
                          ⇧ Add sort
                        </span>
                      ) : null}
                    </button>
                    {header.column.getCanResize() ? (
                      <button
                        className={`resize-handle${header.column.getIsResizing() ? ' is-resizing' : ''}`}
                        onMouseEnter={() => setHoveredResizeColumnId(column.id)}
                        onMouseLeave={() => setHoveredResizeColumnId(null)}
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        onDoubleClick={() => header.column.resetSize()}
                        aria-label={`Resize ${String(column.columnDef.header)} column`}
                        type="button"
                      />
                    ) : null}
                  </span>
                </div>
              )
            })}

            <div aria-hidden="true" />
            <div className="edge-col edge-end sticky-edge sticky-edge-end" aria-hidden="true" />
          </div>
        ))}

        {hasActiveStickySubheader && activeStickySubheaderRow && overlayCellsByColumnId ? (
          // Keep interactive controls (such as group toggles) clickable while duplicate text is marked inert in useLayoutEffect.
          <div className="department-sticky-overlay" ref={stickyOverlayRef} style={{ top: headerHeight }}>
            <div className="grid-row body-row row-department is-vertically-sticky top-sticky-shadow" style={{ gridTemplateColumns, height: rowHeight }}>
              <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" />
              <div aria-hidden="true" />

              {renderCells((index) => {
                const column = visibleColumns[index]
                const cell = overlayCellsByColumnId.get(column.id)
                const meta = (column.columnDef.meta ?? {}) as ColumnMeta
                const numericClass = meta.numeric ? ' cell-numeric' : ''
                const stickyClass = meta.sticky ? ' sticky-col' : ''
                const leftShadowClass = meta.sticky && index === lastLeftStickyIndex ? ' sticky-col-shadow-left' : ''
                const resizeHighlightClass = column.id === highlightedResizeColumnId ? ' col-resize-highlight' : ''
                const stickyLeft = stickyLeftById.get(column.id) ?? 0

                if (!cell) {
                  return (
                    <div
                      key={`overlay-missing-${activeStickySubheaderRow.id}-${column.id}`}
                      className={`td${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
                      style={stickyStyle(stickyLeft)}
                      aria-hidden="true"
                    />
                  )
                }

                return (
                  <div
                    key={`overlay-${cell.id}`}
                    className={`td${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
                    style={stickyStyle(stickyLeft)}
                  >
                    <span className="sticky-surface">{flexRender(cell.column.columnDef.cell, cell.getContext())}</span>
                  </div>
                )
              })}

              <div aria-hidden="true" />
              <div className="edge-col edge-end sticky-edge sticky-edge-end" aria-hidden="true" />
            </div>
          </div>
        ) : null}

        {topSpacer > 0 ? <div style={{ height: `${topSpacer}px` }} aria-hidden="true" /> : null}

        {findEnabled ? (
          <BandPortals
            find={findCore}
            bands={realBands}
            rowCount={rows.length}
            rowHeight={rowHeight}
            rowTop={headerHeight}
            rowsPerChunk={activeFindPerChunk}
            render={(band, first, end) => Array.from({ length: end - first }, (_, j) => renderBodyRow(first + j, band === pin))}
          />
        ) : (
          virtualRows.map((virtualRow) => renderBodyRow(virtualRow.index))
        )}

        {bottomSpacer > 0 ? <div style={{ height: `${bottomSpacer}px` }} aria-hidden="true" /> : null}
      </div>

      <div className="footer-shadow-sentinel" aria-hidden="true" />
    </div>
  )
}
