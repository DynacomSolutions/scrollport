import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type Column,
  type ColumnDef,
  type OnChangeFn,
  type Row,
  type SortingState,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { DEFAULT_ROWS_PER_CHUNK, type NativeFind } from '../scrollport/core'
import { INERT_ATTR, useBrowserLayoutEffect, watchFastScroll } from '../scrollport/platform'
import { BandPortals, bandsOfRows, sliceMsFor, useFindIndex } from '../scrollport/react'
import { BodyRow } from './virtual-grid/BodyRow'
import { Card } from './virtual-grid/Card'
import { columnWidths, rowLayout } from './virtual-grid/columnLayout'
import { useMediaQuery, useViewport } from './virtual-grid/environment'
import { useExpansion } from './virtual-grid/expansion'
import { HeaderLabelProbe, resolveStaticHeaderLabel } from './virtual-grid/headerLabels'
import { HeaderRow } from './virtual-grid/HeaderRow'
import { syncOverlayText } from './virtual-grid/overlayText'
import { MAX_SCROLL_HEIGHT, ScrollScale } from './virtual-grid/scrollScale'
import { SkeletonCard, SkeletonRow } from './virtual-grid/skeletons'
import { stickyGroups, stickyIndexAt } from './virtual-grid/stickyGroups'
import { loadColumnSizing, saveColumnSizing, useStoredState } from './virtual-grid/storedState'
import { metaOf, type ColumnCell } from './virtual-grid/types'
import { useScrollScale } from './virtual-grid/useScrollScale'
import './virtual-grid.css'

export type { ColumnMeta, ColumnSkeletonVariant } from './virtual-grid/types'

const CARD_ROWS_PER_CHUNK = 8
const CARD_ESTIMATE_HEIGHT = 280
const CARD_GROUP_ESTIMATE_HEIGHT = 160
const CARD_GAP = 10
const CARD_SKELETON_MAX_FIELDS = 6
/** A skeleton fills the view. The upper limits keep a very tall view cheap. */
const SKELETON_MAX_COUNT = 120
const TABLE_SKELETON_MIN_ROWS = 8
const TABLE_BACKDROP_MIN_ROWS = 16
const CARD_SKELETON_MIN_COUNT = 4
const CARD_BACKDROP_MIN_COUNT = 6
const FOCUSABLE_SELECTOR = 'button, a[href], input, select, textarea, [tabindex]'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export type TableDisplayMode = 'table' | 'card' | 'auto'

export type VirtualGridTableProps<TData extends object> = {
  tableId: string
  data: TData[]
  /** Pass a stable array (`useMemo`). New columns draw every cell again and build the find index again. */
  columns: ColumnDef<TData>[]
  getRowId?: (originalRow: TData, index: number, parent?: Row<TData>) => string
  getSubRows?: (row: TData) => TData[] | undefined
  /** Where the column widths are saved. The expanded rows go under the same key with `.expanded` at the end. Default: from `tableId`. */
  storageKey?: string
  rowHeight?: number
  edgeGutter?: number
  isSubheaderRow?: (row: Row<TData>) => boolean
  canSubheaderStick?: (row: Row<TData>) => boolean
  /** Rows that open on their own, for example groups with a search result. The user can close them. The saved state does not change. */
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
   * than the plain value, matching the cell text exactly. Columns keep their set `size` and do not share free space.
   */
  nativeFind?: boolean
  /** Override the hidden index chunk size (defaults to 64 in table mode and 8 in card mode). */
  rowsPerChunk?: number
  /** Called with the find index when it is ready and with `null` when it is gone. A large table builds it in short slices. */
  onFind?: (find: NativeFind | null) => void
  /** Start with every group row expanded when the user has no saved state. */
  defaultExpanded?: boolean
  /** Show shimmering skeleton rows or cards that fill the viewport instead of an empty state. The scroll position stays. */
  isLoading?: boolean
  /** Return false for a mounted row index to render a skeleton row or card in place of its cells. */
  isRowLoaded?: (rowIndex: number) => boolean
  /** Override the count of skeleton rows or cards when `isLoading` is true. */
  skeletonRowCount?: number
  /** Name of the table for assistive technology. */
  ariaLabel?: string
}

type ScrollDerived = { isScrolledY: boolean; lastLeftStickyIndex: number; stickyRowIndex: number; showOverlay: boolean }
const NOT_SCROLLED: ScrollDerived = { isScrolledY: false, lastLeftStickyIndex: -1, stickyRowIndex: -1, showOverlay: false }

type CachedCells = {
  id: string
  index: number
  parentId: string | undefined
  subRowCount: number
  state: number
  cells: readonly string[]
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
  isLoading = false,
  isRowLoaded,
  skeletonRowCount,
  ariaLabel,
}: VirtualGridTableProps<TData>) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)

  const isNarrow = useMediaQuery(`(max-width: ${mobileBreakpoint}px)`)
  const viewport = useViewport(scrollerRef)
  const isCardMode = displayMode === 'card' || (displayMode === 'auto' && isNarrow)
  const isTableMode = !isCardMode

  // ---- Table state ----
  const [ownSorting, setOwnSorting] = useState<SortingState>([])
  const sorting = controlledSorting ?? ownSorting
  const [columnSizing, setColumnSizing] = useStoredState(storageKey ?? `table.${tableId}.column-sizing`, loadColumnSizing, saveColumnSizing)
  const expansion = useExpansion(storageKey ? `${storageKey}.expanded` : `table.${tableId}.expanded`, defaultExpanded, autoExpandedRowIds)
  const { isExpanded } = expansion
  // A group that the user closes in the sticky overlay: the focus moves to its real row.
  const focusRowRef = useRef<{ id: string; control: number } | null>(null)

  const table = useReactTable({
    data,
    columns,
    state: { expanded: expansion.state, columnSizing, sorting },
    getIsRowExpanded: (row) => isExpanded(row.id),
    onExpandedChange: (updater) => {
      const overlay = overlayRef.current
      const focused = document.activeElement
      if (overlay && focused && overlay.contains(focused) && stickyRow) {
        focusRowRef.current = { id: stickyRow.id, control: [...overlay.querySelectorAll(FOCUSABLE_SELECTOR)].indexOf(focused) }
      }
      expansion.change(updater, table.getCoreRowModel().flatRows)
    },
    onColumnSizingChange: setColumnSizing,
    onSortingChange: onSortingChange ?? setOwnSorting,
    getRowId,
    getSubRows,
    getCoreRowModel: getCoreRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getSortedRowModel: getSortedRowModel(),
    autoResetExpanded: false,
    enableColumnResizing: true,
    enableSorting: true,
    enableMultiSort: true,
    // Native find: a resize changes the widths when the mouse is released, so the real rows are not drawn again for each pixel.
    columnResizeMode: nativeFind ? 'onEnd' : 'onChange',
    columnResizeDirection: viewport.rtl ? 'rtl' : 'ltr',
    defaultColumn: { minSize: 90, size: 140, maxSize: 560 },
  })

  const rows = table.getRowModel().rows
  const visibleColumns = table.getVisibleLeafColumns()
  const headerGroups = table.getHeaderGroups()
  const headerHeight = headerGroups.length * rowHeight

  // A cell may show any state of the table, so a memoised cell gets a new object when that state changes. The state of a
  // drag in progress is left out: it changes for each pixel.
  const { columnSizingInfo, ...cellState } = table.getState()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tableState = useMemo(() => ({}), Object.values(cellState))

  // ---- Column layout ----
  const [resizeHoverId, setResizeHoverId] = useState<string | null>(null)
  const resizeId = columnSizingInfo.isResizingColumn || resizeHoverId

  const columnGeometry = useMemo(() => {
    const isFlexible = (column: Column<TData, unknown>) => !nativeFind && !metaOf(column).fixed && !Object.hasOwn(columnSizing, column.id)
    const sizes = visibleColumns.map((column) => column.getSize())
    const widths = columnWidths(
      sizes,
      visibleColumns.map(isFlexible),
      viewport.width - 2 * edgeGutter,
    )
    const starts: number[] = []
    const stickyLefts = new Map<number, number>()
    let total = 0
    let stickyLeft = edgeGutter
    visibleColumns.forEach((column, i) => {
      starts.push(total)
      total += widths[i]
      if (metaOf(column).sticky) {
        stickyLefts.set(i, stickyLeft)
        stickyLeft += widths[i]
      }
    })
    return { widths, starts, total, stickyLefts, minWidth: sizes.reduce((sum, size) => sum + size, 0) }
  }, [visibleColumns, columnSizing, nativeFind, viewport.width, edgeGutter])
  const { widths, starts, total: columnsWidth, stickyLefts } = columnGeometry

  const columnKey = useCallback((index: number) => index, [widths]) // eslint-disable-line react-hooks/exhaustive-deps
  const columnVirtualizer = useVirtualizer({
    enabled: isTableMode,
    horizontal: true,
    isRtl: viewport.rtl,
    count: visibleColumns.length,
    getScrollElement: () => scrollerRef.current,
    // A new function makes the virtualiser read the sizes again.
    getItemKey: columnKey,
    estimateSize: (index) => widths[index],
    overscan: 4,
  })
  const virtualColumns = columnVirtualizer.getVirtualItems()
  const drawnColumns = useMemo(
    () => [...new Set([...stickyLefts.keys(), ...virtualColumns.map((item) => item.index)])].filter((i) => i < widths.length).sort((a, b) => a - b),
    [stickyLefts, virtualColumns, widths],
  )
  const drawnKey = drawnColumns.join(',')
  const layoutOf = useCallback(
    (indices: readonly number[]) => rowLayout(indices, starts, widths, columnsWidth, edgeGutter),
    [starts, widths, columnsWidth, edgeGutter],
  )
  const viewLayout = useMemo(() => layoutOf(drawnColumns), [layoutOf, drawnKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Rows, cards and the scroll position ----
  const { scale, resize: resizeScale, virtual, shift } = useScrollScale(scrollerRef)

  // Both modes use one scroller. A new mode starts at the top. This runs before the virtualisers read the position.
  const modeRef = useRef(isCardMode)
  useBrowserLayoutEffect(() => {
    if (modeRef.current === isCardMode) return
    modeRef.current = isCardMode
    scale.setSize(0, 0)
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
  }, [isCardMode, scale])

  const rowKey = useCallback((index: number) => index, [rowHeight]) // eslint-disable-line react-hooks/exhaustive-deps
  const rowVirtualizer = useVirtualizer<HTMLDivElement, Element>({
    ...virtual,
    enabled: isTableMode && !isLoading,
    count: rows.length,
    getItemKey: rowKey,
    estimateSize: () => rowHeight,
    // Native find swaps rows in bands (and draws all columns for the pinned hit band), so keep overscan small.
    overscan: nativeFind ? 2 : 12,
  })
  // The measured height belongs to the row, not to its position.
  const cardKey = useCallback((index: number) => rows[index]?.id ?? index, [rows])
  const cardVirtualizer = useVirtualizer<HTMLDivElement, Element>({
    ...virtual,
    enabled: isCardMode && !isLoading,
    count: rows.length,
    getItemKey: cardKey,
    estimateSize: (index) => (rows[index] && isSubheaderRow?.(rows[index]) ? CARD_GROUP_ESTIMATE_HEIGHT : CARD_ESTIMATE_HEIGHT),
    gap: CARD_GAP,
    overscan: 2,
  })
  const listVirtualizer = isCardMode ? cardVirtualizer : rowVirtualizer
  const items = listVirtualizer.getVirtualItems()
  const listTop = isCardMode ? 0 : headerHeight
  const viewHeight = Math.max(1, viewport.height - listTop)

  // While the data loads, the list keeps its last height, so the browser keeps the scroll position.
  const lastHeightRef = useRef(0)
  const liveHeight = isLoading ? 0 : listVirtualizer.getTotalSize()
  const isScaled = liveHeight > MAX_SCROLL_HEIGHT
  const offset = isScaled ? shift.offset : 0
  const listHeight = isLoading ? lastHeightRef.current : ScrollScale.heightOf(liveHeight, shift)
  useBrowserLayoutEffect(() => {
    if (isLoading) {
      scale.releasePin()
      return
    }
    lastHeightRef.current = listHeight
    resizeScale(liveHeight, viewHeight, isCardMode ? rows : null)
  }, [isLoading, listHeight, liveHeight, viewHeight, isCardMode, rows, resizeScale, scale])

  useEffect(() => (scrollerRef.current ? watchFastScroll(scrollerRef.current) : undefined), [])

  // ---- Sticky group rows ----
  const groups = useMemo(() => {
    if (!isSubheaderRow || !isTableMode) return []
    return stickyGroups(
      rows.flatMap((row, index) => (isSubheaderRow(row) ? [{ index, depth: row.depth, sticks: canSubheaderStick?.(row) ?? true }] : [])),
    )
  }, [rows, isSubheaderRow, canSubheaderStick, isTableMode])

  const [scrollDerived, setScrollDerived] = useState(NOT_SCROLLED)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !isTableMode) {
      setScrollDerived(NOT_SCROLLED)
      return
    }
    let frame = 0
    const measure = () => {
      frame = 0
      const top = scale.positionOf(scroller)
      const left = Math.abs(scroller.scrollLeft)
      const stuck = [...stickyLefts].filter(([i, stickyLeft]) => left > Math.max(0, edgeGutter + starts[i] - stickyLeft))
      const stickyRowIndex = stickyIndexAt(groups, top, rowHeight)
      const next: ScrollDerived = {
        isScrolledY: top > 0,
        lastLeftStickyIndex: stuck.length > 0 ? stuck[stuck.length - 1][0] : -1,
        stickyRowIndex,
        showOverlay: stickyRowIndex >= 0 && top > stickyRowIndex * rowHeight,
      }
      setScrollDerived((prev) => ((Object.keys(next) as (keyof ScrollDerived)[]).every((key) => prev[key] === next[key]) ? prev : next))
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', onScroll)
    }
  }, [isTableMode, stickyLefts, starts, edgeGutter, groups, rowHeight, scale])

  const { isScrolledY, lastLeftStickyIndex, stickyRowIndex } = scrollDerived
  const stickyRow = isTableMode && !isLoading && scrollDerived.showOverlay && isRowLoaded?.(stickyRowIndex) !== false ? (rows[stickyRowIndex] ?? null) : null

  const columnCells = useMemo(
    () =>
      visibleColumns.map((column, i): ColumnCell => {
        const { numeric } = metaOf(column)
        const stickyLeft = stickyLefts.get(i)
        const names = [
          numeric && 'cell-numeric',
          stickyLeft !== undefined && 'sticky-col',
          stickyLeft !== undefined && i === lastLeftStickyIndex && 'sticky-col-shadow-left',
          column.id === resizeId && 'col-resize-highlight',
        ]
        return {
          className: names.map((name) => (name ? ` ${name}` : '')).join(''),
          style: stickyLeft === undefined ? {} : { '--sticky-left': `${stickyLeft}px` },
        }
      }),
    [visibleColumns, stickyLefts, lastLeftStickyIndex, resizeId],
  )

  // ---- Native find ----
  // The index holds the text of every expanded row, in the order that the table shows it. The cell texts are kept for each
  // record, so a sort or an expand reads them again from here.
  const cellCache = useMemo(() => new WeakMap<TData, CachedCells>(), [visibleColumns]) // eslint-disable-line react-hooks/exhaustive-deps
  const getRowCells = useCallback(
    (index: number): readonly string[] => {
      if (isRowLoaded && !isRowLoaded(index)) return visibleColumns.map(() => '')
      const row = rows[index]
      const state = (row.depth << 2) | (row.getCanExpand() ? (row.getIsExpanded() ? 1 : 2) : 0)
      const subRowCount = row.subRows.length
      const cached = cellCache.get(row.original)
      if (
        cached &&
        cached.id === row.id &&
        cached.index === row.index &&
        cached.parentId === row.parentId &&
        cached.subRowCount === subRowCount &&
        cached.state === state
      ) {
        return cached.cells
      }
      const cells = visibleColumns.map((column) => metaOf<TData>(column).findText?.(row) ?? String(row.getValue(column.id) ?? ''))
      cellCache.set(row.original, { id: row.id, index: row.index, parentId: row.parentId, subRowCount, state, cells })
      return cells
    },
    [rows, visibleColumns, cellCache, isRowLoaded],
  )

  const perChunk = rowsPerChunk ?? (isCardMode ? CARD_ROWS_PER_CHUNK : DEFAULT_ROWS_PER_CHUNK)
  // The hidden chunks need a place inside the list. The real rows have their own positions.
  const indexRowHeight = Math.min(isCardMode ? CARD_ESTIMATE_HEIGHT : rowHeight, MAX_SCROLL_HEIGHT / Math.max(1, rows.length))
  const viewFirst = items.length > 0 ? items[0].index : 0
  const viewLast = items.length > 0 ? items[items.length - 1].index : -1
  const viewBands = useMemo(
    () => (isLoading ? [] : bandsOfRows(viewFirst, viewLast, rows.length, perChunk)),
    [isLoading, viewFirst, viewLast, rows.length, perChunk],
  )
  // In table mode, the rows in view draw some columns and the index keeps the others. A card draws all its columns.
  const realCells = useMemo(
    () => (nativeFind && isTableMode && drawnColumns.length < visibleColumns.length ? drawnColumns : null),
    [nativeFind, isTableMode, drawnKey, visibleColumns.length], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const positionOfRow = (index: number) =>
    isCardMode ? (cardVirtualizer.measurementsCache[index]?.start ?? index * (CARD_ESTIMATE_HEIGHT + CARD_GAP)) : index * rowHeight
  const bandRange = (band: number) => [positionOfRow(band * perChunk), positionOfRow(Math.min(rows.length, (band + 1) * perChunk))] as const

  const { find, realBands, pin, releasePin, targets } = useFindIndex(innerRef, {
    enabled: nativeFind && !isLoading,
    realCells,
    rowCount: rows.length,
    rowHeight: indexRowHeight,
    rowTop: listTop,
    getRowCells,
    rowsPerChunk: perChunk,
    viewBands,
    collapseSpaces: true, // the cells draw with `white-space: nowrap`
    sliceMs: sliceMsFor(rows.length),
    // The browser scrolls to the match next, so its row must have a place in the page.
    onWillReveal: (band) => {
      scale.keep = bandRange(band)
      if (scrollerRef.current) scale.reveal(scrollerRef.current, scale.keep[0])
    },
    onFind,
  })
  // A band without a place in the page goes back to the index: the next hit in it then gives it a place again.
  const pinHasPlace = pin < 0 || !isScaled || scale.hasPlace(bandRange(pin)[0])
  useBrowserLayoutEffect(() => {
    if (pin >= 0 && pinHasPlace) return
    scale.keep = null
    if (pin >= 0) releasePin()
  }, [pin, pinHasPlace, releasePin, scale])
  // The band of the last find hit draws every column: the match may lie in a column that the view does not draw.
  const pinLayout = useMemo(
    () => (nativeFind && isTableMode && pin >= 0 ? layoutOf(visibleColumns.map((_, i) => i)) : null),
    [nativeFind, isTableMode, pin, layoutOf, visibleColumns],
  )

  // The overlay stays usable, and the find bar does not match its text: the real row holds the same text.
  const overlayRowId = stickyRow?.id ?? null
  useBrowserLayoutEffect(
    () => (overlayRef.current ? syncOverlayText(overlayRef.current, nativeFind) : undefined),
    [nativeFind, overlayRowId, tableState, drawnKey, visibleColumns, rows],
  )

  useBrowserLayoutEffect(() => {
    const target = focusRowRef.current
    const scroller = scrollerRef.current
    if (!target || !scroller) return
    const index = rows.findIndex((row) => row.id === target.id)
    if (index < 0 || (stickyRow?.id === target.id && isExpanded(target.id))) {
      focusRowRef.current = null
      return
    }
    const rowEl = innerRef.current?.querySelector(`[data-row="${index}"]`)
    if (scale.positionOf(scroller) > index * rowHeight) scale.scrollTo(scroller, index * rowHeight)
    if (!rowEl) return // the next draw has it
    focusRowRef.current = null
    rowEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)[target.control]?.focus({ preventScroll: true })
  })

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !isTableMode || autoScrollX === 'off') return
    const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    const left = (autoScrollX === 'right' ? max : 0) - (viewport.rtl ? max : 0)
    if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ left })
    else scroller.scrollLeft = left
  }, [autoScrollX, autoScrollXTrigger, isTableMode, viewport.rtl])

  // ---- Labels ----
  const [probedLabels, setProbedLabels] = useState<Record<string, string>>({})
  const onLabel = useCallback((columnId: string, label: string | null) => {
    setProbedLabels((prev) => {
      if (label === null ? !(columnId in prev) : prev[columnId] === label) return prev
      const { [columnId]: _old, ...rest } = prev
      return label === null ? rest : { ...rest, [columnId]: label }
    })
  }, [])
  const labels = useMemo(
    () => visibleColumns.map((column) => resolveStaticHeaderLabel(column) ?? (probedLabels[column.id] || column.id)),
    [visibleColumns, probedLabels],
  )

  // ---- Skeletons ----
  const fillCount = (itemHeight: number, spare: number, min: number) =>
    clamp(Math.ceil(viewHeight / itemHeight) + spare, min, SKELETON_MAX_COUNT)
  const customCount = Number.isFinite(skeletonRowCount) ? Math.max(0, Math.floor(skeletonRowCount!)) : null
  const cardFieldCount = clamp(visibleColumns.length, 3, CARD_SKELETON_MAX_FIELDS)
  const cardFieldWidth = viewport.width <= 640 ? 140 : 200
  const cardFieldsPerLine = Math.max(1, Math.floor((viewport.width - 48 + 14) / (cardFieldWidth + 14)))
  const cardSkeletonHeight = Math.max(56, 24 + Math.ceil(cardFieldCount / cardFieldsPerLine) * 32) + CARD_GAP
  const loadingCount =
    customCount ?? (isCardMode ? fillCount(cardSkeletonHeight, 2, CARD_SKELETON_MIN_COUNT) : fillCount(rowHeight, 1, TABLE_SKELETON_MIN_ROWS))
  const backdropCount = Math.min(
    rows.length,
    isCardMode ? fillCount(cardSkeletonHeight, 2, CARD_BACKDROP_MIN_COUNT) : fillCount(rowHeight, 2, TABLE_BACKDROP_MIN_ROWS),
  )
  const renderSkeleton = (seed: number, isLast = false): ReactNode =>
    isCardMode ? (
      <SkeletonCard key={seed} seed={seed} fieldCount={cardFieldCount} columns={visibleColumns} />
    ) : (
      <SkeletonRow key={seed} seed={seed} columns={visibleColumns} cells={columnCells} layout={viewLayout} height={rowHeight} isLast={isLast} />
    )

  // ---- Rows and cards ----
  const renderRow = (index: number, isPinned = false): ReactNode => {
    const row = rows[index]
    const layout = isPinned && pinLayout ? pinLayout : viewLayout
    const top = isScaled ? listTop + index * rowHeight - offset : undefined
    const isLast = index === rows.length - 1
    if (isRowLoaded && !isRowLoaded(index)) {
      return (
        <SkeletonRow
          key={`skeleton:${row.id}`}
          seed={index}
          rowIndex={index}
          columns={visibleColumns}
          cells={columnCells}
          layout={layout}
          height={rowHeight}
          top={top}
          isLast={isLast}
        />
      )
    }
    const kind = isSubheaderRow?.(row) ? ' row-department' : ' row-user'
    return (
      <BodyRow
        key={`live:${row.id}`}
        row={row}
        rowIndex={index}
        ariaRowIndex={headerGroups.length + index + 1}
        columns={visibleColumns}
        cells={columnCells}
        layout={layout}
        height={rowHeight}
        top={top}
        className={`${kind}${row === stickyRow ? ' source-under-sticky-overlay' : ''}${isLast ? ' is-last-row' : ''}`}
        tableState={tableState}
      />
    )
  }

  const renderCard = (index: number): ReactNode => {
    const row = rows[index]
    const start = positionOfRow(index) - offset
    if (isRowLoaded && !isRowLoaded(index)) {
      return (
        <SkeletonCard
          key={`skeleton:${row.id}`}
          seed={index}
          rowIndex={index}
          start={start}
          fieldCount={cardFieldCount}
          columns={visibleColumns}
          measureRef={cardVirtualizer.measureElement}
        />
      )
    }
    return (
      <Card
        key={`live:${row.id}`}
        row={row}
        rowIndex={index}
        rowCount={rows.length}
        start={start}
        isGroup={isSubheaderRow?.(row) ?? false}
        idPrefix={tableId}
        columns={visibleColumns}
        labels={labels}
        texts={nativeFind ? getRowCells(index) : null}
        measureRef={cardVirtualizer.measureElement}
        tableState={tableState}
      />
    )
  }

  const renderItem = isCardMode ? renderCard : renderRow
  const kind = isCardMode ? 'card' : 'table'
  const usesSpacers = isTableMode && !nativeFind && !isScaled && items.length > 0

  const body = isLoading ? (
    <div
      key={`${kind}-loading`}
      className={`${kind}-skeleton-loading${listHeight > 0 ? ' is-over-list' : ''}`}
      data-skeleton-loading="true"
      aria-hidden="true"
      {...INERT_ATTR}
    >
      {Array.from({ length: loadingCount }, (_, i) => renderSkeleton(i, i === loadingCount - 1))}
    </div>
  ) : (
    <>
      {backdropCount > 0 ? (
        <div className={`${kind}-skeleton-track`} data-skeleton-backdrop={kind} aria-hidden="true" {...INERT_ATTR}>
          <div className={`${kind}-skeleton-sticky`} aria-hidden="true" {...INERT_ATTR}>
            {Array.from({ length: backdropCount }, (_, i) => renderSkeleton(i))}
          </div>
        </div>
      ) : null}
      {isCardMode && items.length > 0 ? (
        <div
          className="card-mounted-cover"
          style={{
            top: Math.max(0, items[0].start - offset - CARD_GAP),
            height: items[items.length - 1].end - items[0].start + CARD_GAP * 2,
          }}
          aria-hidden="true"
          {...INERT_ATTR}
        />
      ) : null}
      {usesSpacers ? <div style={{ height: items[0].start }} aria-hidden="true" /> : null}
      {nativeFind ? (
        <BandPortals
          find={find}
          targets={targets}
          bands={realBands}
          rowCount={rows.length}
          rowHeight={indexRowHeight}
          rowTop={listTop}
          rowsPerChunk={perChunk}
          render={(band, first, end) => Array.from({ length: end - first }, (_, i) => renderItem(first + i, band === pin))}
        />
      ) : (
        items.map((item) => renderItem(item.index))
      )}
      {usesSpacers ? <div style={{ height: liveHeight - items[items.length - 1].end }} aria-hidden="true" /> : null}
    </>
  )

  const modifiers = `${nativeFind ? ' is-native-find' : ''}${isScaled ? ' is-scaled' : ''}${isLoading ? ' is-loading' : ''}`

  if (isCardMode) {
    const leafHeaders = new Map(table.getLeafHeaders().map((header) => [header.column.id, header]))
    const probes = visibleColumns.flatMap((column) => (resolveStaticHeaderLabel(column) === null ? (leafHeaders.get(column.id) ?? []) : []))
    return (
      <div className="card-wrap" ref={scrollerRef} aria-busy={isLoading || undefined}>
        {probes.length > 0 ? (
          <div className="header-label-probe" style={{ display: 'none' }} aria-hidden="true" {...INERT_ATTR}>
            {probes.map((header) => (
              <HeaderLabelProbe key={header.column.id} header={header} onLabel={onLabel} />
            ))}
          </div>
        ) : null}
        <div
          key="cards"
          ref={innerRef}
          className={`card-groups-virtual${modifiers}`}
          role="group"
          aria-label={ariaLabel}
          style={{ height: listHeight || undefined }}
        >
          {body}
        </div>
      </div>
    )
  }

  return (
    <div className="table-wrap" ref={scrollerRef} aria-busy={isLoading || undefined}>
      <div
        key="rows"
        ref={innerRef}
        className={`table-inner${modifiers}`}
        role="table"
        aria-label={ariaLabel}
        aria-rowcount={isLoading ? -1 : headerGroups.length + rows.length}
        aria-colcount={visibleColumns.length}
        style={
          {
            width: `max(${columnGeometry.minWidth + edgeGutter * 2}px, 100%)`,
            '--row-height': `${rowHeight}px`,
            '--header-height': `${headerHeight}px`,
            height: usesSpacers || listHeight === 0 ? undefined : headerHeight + listHeight,
          } as CSSProperties
        }
      >
        {headerGroups.map((group, position) => {
          const isLeafRow = position === headerGroups.length - 1
          return (
            <HeaderRow
              key={group.id}
              group={group}
              position={position}
              isLeafRow={isLeafRow}
              columns={visibleColumns}
              cells={columnCells}
              layout={viewLayout}
              height={rowHeight}
              className={`${isScrolledY ? ' is-vertically-sticky' : ''}${isScrolledY && !stickyRow && isLeafRow ? ' top-sticky-shadow' : ''}`}
              labels={labels}
              sortedIds={sorting.map((entry) => entry.id)}
              onLabel={onLabel}
              onResizeHover={setResizeHoverId}
            />
          )
        })}

        {stickyRow ? (
          <div className="department-sticky-overlay" ref={overlayRef} style={{ top: headerHeight }}>
            <BodyRow
              key={stickyRow.id}
              row={stickyRow}
              ariaRowIndex={headerGroups.length + stickyRowIndex + 1}
              columns={visibleColumns}
              cells={columnCells}
              layout={viewLayout}
              height={rowHeight}
              className=" row-department is-vertically-sticky top-sticky-shadow"
              tableState={tableState}
            />
          </div>
        ) : null}

        {body}
      </div>

      <div className="footer-shadow-sentinel" aria-hidden="true" />
    </div>
  )
}
