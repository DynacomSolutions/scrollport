import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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
import type { NativeFind } from '../scrollport/core'
import { BandPortals, bandsOfRows, useFindIndex } from '../scrollport/react'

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

type VirtualGridTableProps<TData extends object> = {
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
  /**
   * Native find: the browser find bar (Ctrl+F) finds text in every row of the table, including rows that are not drawn.
   * Rows near the view draw the visible and sticky columns as real cells, while the hidden index holds the remaining
   * columns. The pinned match band draws all columns so native find can scroll to any cell. Draw cell text with
   * `IndexedText` (a plain element), and give `meta.findText` to every column whose cell shows more than the plain value,
   * matching the cell text exactly. Works in table mode, not in card mode. Columns use their pixel `size` (no flexible tracks).
   */
  nativeFind?: boolean
  /** Called with the find index when it is ready and with `null` when it is gone. */
  onFind?: (find: NativeFind | null) => void
  /** Start with every group row expanded when the user has no saved state. */
  defaultExpanded?: boolean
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
  nativeFind = false,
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
  const [scrollLeft, setScrollLeft] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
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
  const hasAppliedInitialAutoScrollRef = useRef(false)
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

  useEffect(() => {
    const scrollEl = tableContainerRef.current
    if (!scrollEl) {
      return
    }

    const onScroll = () => {
      setScrollLeft(scrollEl.scrollLeft)
      setScrollTop(scrollEl.scrollTop)
    }

    onScroll()
    scrollEl.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scrollEl.removeEventListener('scroll', onScroll)
    }
  }, [])

  const rows = table.getRowModel().rows
  const sortedGroupRows = table.getSortedRowModel().rows
  const visibleColumns = table.getVisibleLeafColumns()
  const resolvedDisplayMode: Exclude<TableDisplayMode, 'auto'> = displayMode === 'auto' ? (isMobileViewport ? 'card' : 'table') : displayMode
  const resizingColumnId = visibleColumns.find((column) => column.getIsResizing())?.id ?? null
  const highlightedResizeColumnId = resizingColumnId ?? hoveredResizeColumnId

  const colStarts: number[] = []
  let runningStart = 0
  for (const column of visibleColumns) {
    colStarts.push(runningStart)
    runningStart += column.getSize()
  }
  const totalColWidth = runningStart

  const stickyLeftById = new Map<string, number>()
  let stickyRunningLeft = 0
  for (const column of visibleColumns) {
    const meta = (column.columnDef.meta ?? {}) as ColumnMeta
    if (meta.sticky) {
      stickyLeftById.set(column.id, stickyRunningLeft)
      stickyRunningLeft += column.getSize()
    }
  }

  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: visibleColumns.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: (index) => visibleColumns[index]?.getSize() ?? 140,
    overscan: 4,
  })

  const findEnabled = nativeFind && resolvedDisplayMode === 'table'
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => rowHeight,
    // Native find swaps rows in 10-row bands (and draws all columns for the pinned hit band), so keep overscan small.
    overscan: findEnabled ? 2 : 12,
  })

  const cardGroupVirtualizer = useVirtualizer({
    count: sortedGroupRows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: (index) => {
      const groupRow = sortedGroupRows[index]
      if (!groupRow) {
        return 320
      }
      const expandedSubrows = groupRow.getIsExpanded() ? groupRow.subRows.length : 0
      return 260 + expandedSubrows * 240
    },
    overscan: 3,
  })

  const virtualColumns = columnVirtualizer.getVirtualItems()
  const virtualRows = rowVirtualizer.getVirtualItems()

  const stickyIndices = visibleColumns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => ((column.columnDef.meta ?? {}) as ColumnMeta).sticky)
    .map(({ index }) => index)

  const stickyActiveThresholdByIndex = new Map<number, number>()
  for (const index of stickyIndices) {
    const column = visibleColumns[index]
    const stickyLeft = stickyLeftById.get(column.id) ?? edgeGutter
    const naturalLeft = edgeGutter + (colStarts[index] ?? 0)
    stickyActiveThresholdByIndex.set(index, Math.max(0, naturalLeft - stickyLeft))
  }

  const activeStickyIndices = stickyIndices.filter(
    (index) => scrollLeft > (stickyActiveThresholdByIndex.get(index) ?? Number.POSITIVE_INFINITY),
  )
  const lastLeftStickyIndex = activeStickyIndices.length > 0 ? activeStickyIndices[activeStickyIndices.length - 1] : -1

  const subheaderRows = useMemo(
    () =>
      isSubheaderRow
        ? rows
            .map((row, index) => ({ row, index }))
            .filter(({ row }) => isSubheaderRow(row))
        : [],
    [rows, isSubheaderRow],
  )

  const candidateSubheaders = subheaderRows.filter(
    ({ row, index }) => (canSubheaderStick ? canSubheaderStick(row) : true) && index * rowHeight <= scrollTop,
  )

  const activeStickySubheader = candidateSubheaders.length > 0 ? candidateSubheaders[candidateSubheaders.length - 1] : null
  const activeStickySubheaderRow = activeStickySubheader?.row ?? null
  const activeStickySubheaderId = activeStickySubheaderRow?.id ?? null
  const showStickySubheaderOverlay = activeStickySubheader !== null && scrollTop > activeStickySubheader.index * rowHeight
  const hasActiveStickySubheader = showStickySubheaderOverlay && activeStickySubheaderRow !== null

  const renderIndexSet = new Set<number>([...stickyIndices, ...virtualColumns.map((item) => item.index)])
  const renderIndices = Array.from(renderIndexSet).sort((a, b) => a - b)

  // Native find. The index holds the text of every row of the row model, in the order that the table shows it. It is built
  // again when the rows change (sort, filter, expand, new data). Rows near the view draw visible and sticky columns as real
  // cells while the index keeps non-rendered columns. Cell texts are cached per row object and invalidated when columns or
  // row expansion state change.
  const findCellCache = useMemo(() => new WeakMap<Row<TData>, readonly string[]>(), [columns, visibleColumns, effectiveExpanded])
  const getRowCells = useCallback(
    (index: number): readonly string[] => {
      const row = rows[index]
      let cells = findCellCache.get(row)
      if (!cells) {
        cells = visibleColumns.map((column) => {
          const meta = (column.columnDef.meta ?? {}) as ColumnMeta<TData>
          return meta.findText ? meta.findText(row) : String(row.getValue(column.id) ?? '')
        })
        findCellCache.set(row, cells)
      }
      return cells
    },
    [rows, visibleColumns, findCellCache],
  )
  const headerHeight = table.getHeaderGroups().length * rowHeight
  const viewFirst = virtualRows.length ? virtualRows[0].index : 0
  const viewLast = virtualRows.length ? virtualRows[virtualRows.length - 1].index : -1
  const findPerChunk = 10
  const viewBands = useMemo(
    () => bandsOfRows(viewFirst, viewLast, rows.length, findPerChunk),
    [viewFirst, viewLast, rows.length],
  )
  // The columns that the real rows in view draw: the index keeps the text of the other columns.
  const allColumnsRendered = renderIndices.length === visibleColumns.length
  const renderKey = allColumnsRendered ? '' : renderIndices.join(',')
  const realCells = useMemo(() => (findEnabled && !allColumnsRendered ? renderIndices : null), [findEnabled, allColumnsRendered, renderKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const { find: findCore, realBands, pin } = useFindIndex(tableInnerRef, {
    enabled: findEnabled,
    realCells,
    rowCount: rows.length,
    rowHeight,
    rowTop: headerHeight,
    getRowCells,
    rowsPerChunk: findPerChunk,
    viewBands,
    onFind,
  })

  const topSpacer = !findEnabled && virtualRows.length > 0 ? virtualRows[0].start : 0
  const bottomSpacer =
    !findEnabled && virtualRows.length > 0 ? rowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end : 0

  const trackForIndex = (index: number): string => {
    const column = visibleColumns[index]
    const meta = (column.columnDef.meta ?? {}) as ColumnMeta
    const size = column.getSize()
    const minPx = Math.max(meta.minPx ?? column.columnDef.minSize ?? 90, 70)
    const wasResized = Object.prototype.hasOwnProperty.call(columnSizing, column.id)

    if (meta.fixed || wasResized || nativeFind) {
      return `${size}px`
    }

    return `minmax(${minPx}px, 1fr)`
  }

  // The grid of a row that draws the columns `indices`. A column that is not drawn leaves space: a gap track of its width keeps
  // the drawn columns on their places (a column between two drawn columns, for example under the sticky columns).
  const layoutOf = (indices: readonly number[]) => {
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
        indices.flatMap((index, position) => (gapBefore(position) > 0 ? [<div key={`gap-${index}`} aria-hidden="true" />, render(index)] : [render(index)])),
    }
  }
  const viewLayout = layoutOf(renderIndices)
  const { gridTemplateColumns, renderCells } = viewLayout
  // The band of the last find hit draws every column: the match may lie in a column that the view does not draw.
  const allIndices = useMemo(() => visibleColumns.map((_, index) => index), [visibleColumns])
  const fullLayout = findEnabled && pin >= 0 ? layoutOf(allIndices) : null

  const stickyStyle = (stickyLeft: number): CSSProperties =>
    ({ '--sticky-left': `${edgeGutter + stickyLeft}px` }) as CSSProperties

  useEffect(() => {
    if (resolvedDisplayMode !== 'table' || autoScrollX === 'off' || hasAppliedInitialAutoScrollRef.current) {
      return
    }
    const scrollEl = tableContainerRef.current
    if (!scrollEl) {
      return
    }
    if (autoScrollX === 'left') {
      scrollEl.scrollTo({ left: 0 })
      hasAppliedInitialAutoScrollRef.current = true
      return
    }
    const maxLeft = Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth)
    scrollEl.scrollTo({ left: maxLeft })
    hasAppliedInitialAutoScrollRef.current = true
  }, [autoScrollX, resolvedDisplayMode])

  const renderBodyRow = (rowIndex: number, allColumns = false): ReactNode => {
    const virtualRow = { index: rowIndex }
    const layout = allColumns ? (fullLayout ?? layoutOf(allIndices)) : viewLayout
      const row = rows[virtualRow.index]
      const cells = row.getVisibleCells()
      const cellsByColumnId = new Map(cells.map((cell) => [cell.column.id, cell]))

      const rowIsSubheader = isSubheaderRow ? isSubheaderRow(row) : false
      const isSourceUnderStickyOverlay =
        showStickySubheaderOverlay && rowIsSubheader && row.id === activeStickySubheaderId

      return (
        <div
          key={row.id}
          data-row={virtualRow.index}
          className={`grid-row body-row${rowIsSubheader ? ' row-department' : ' row-user'}${
            isSourceUnderStickyOverlay ? ' source-under-sticky-overlay' : ''
          }${virtualRow.index === rows.length - 1 ? ' is-last-row' : ''}`}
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
                  className={`td${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
                  style={stickyStyle(stickyLeft)}
                  aria-hidden="true"
                />
              )
            }

            return (
              <div
                key={cell.id}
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

  if (resolvedDisplayMode === 'card') {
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

    const renderCardFields = (row: Row<TData>, keyPrefix: string) => {
      const cellsByColumnId = new Map(row.getVisibleCells().map((cell) => [cell.column.id, cell]))

      return (
        <div className="card-details">
          {visibleColumns.map((column) => {
            const cell = cellsByColumnId.get(column.id)
            if (!cell || !hasActualValue(row, column.id)) {
              return null
            }
            const meta = (column.columnDef.meta ?? {}) as ColumnMeta

            return (
              <div key={`${keyPrefix}-${cell.id}`} className={`card-field${meta.numeric ? ' card-field-numeric' : ''}`}>
                <span className="card-field-label">{String(column.columnDef.header)}</span>
                <span className="card-field-value">{flexRender(cell.column.columnDef.cell, cell.getContext())}</span>
              </div>
            )
          })}
        </div>
      )
    }

    return (
      <div className="card-wrap" ref={tableContainerRef}>
        <div className="card-groups-virtual" style={{ height: `${cardGroupVirtualizer.getTotalSize()}px` }}>
          {cardGroupVirtualizer.getVirtualItems().map((virtualGroup) => {
            const groupRow = sortedGroupRows[virtualGroup.index]
            if (!groupRow) {
              return null
            }

            return (
              <article
                key={`group-card-${groupRow.id}`}
                ref={cardGroupVirtualizer.measureElement}
                data-index={virtualGroup.index}
                className="card-group-card card-group-virtual-item"
                style={{ transform: `translateY(${virtualGroup.start}px)` }}
              >
                {renderCardFields(groupRow, 'group-card-field')}

                {groupRow.getIsExpanded() && groupRow.subRows.length > 0 ? (
                  <div className="card-subcards">
                    {groupRow.subRows.map((subRow) => {
                      return (
                        <div key={`sub-card-${subRow.id}`} className="card-subcard">
                          {renderCardFields(subRow, 'sub-card-field')}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      </div>
    )
  }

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
            className={`grid-row header-row${scrollTop > 0 ? ' is-vertically-sticky' : ''}${
              !hasActiveStickySubheader && scrollTop > 0 ? ' top-sticky-shadow' : ''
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

        {showStickySubheaderOverlay && activeStickySubheaderRow ? (
          // The overlay repeats the text of a group row that lies in the table as well: the find bar must skip this copy.
          <div className="department-sticky-overlay" style={{ top: headerHeight }} {...(findEnabled ? { inert: '' as unknown as boolean } : null)}>
            <div className="grid-row body-row row-department is-vertically-sticky top-sticky-shadow" style={{ gridTemplateColumns, height: rowHeight }}>
              <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" />
              <div aria-hidden="true" />

              {renderCells((index) => {
                const column = visibleColumns[index]
                const cell = activeStickySubheaderRow.getVisibleCells().find((candidate) => candidate.column.id === column.id)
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
            rowsPerChunk={findPerChunk}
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
