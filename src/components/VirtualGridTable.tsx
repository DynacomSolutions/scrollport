import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type Column,
  type ColumnDef,
  type ColumnSizingState,
  type ExpandedState,
  type Header,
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
const DEFAULT_VIEWPORT_HEIGHT = 720
const DEFAULT_VIEWPORT_WIDTH = 1000
const TABLE_SKELETON_MIN_ROWS = 8
const TABLE_SKELETON_MAX_ROWS = 120
const TABLE_BACKDROP_MIN_ROWS = 16
const TABLE_BACKDROP_MAX_ROWS = 120
const CARD_SKELETON_MIN_COUNT = 4
const CARD_SKELETON_MAX_COUNT = 120
const CARD_SKELETON_MAX_FIELDS = 6
const INERT_ATTR = { inert: '' as unknown as boolean }

const TEXT_SKELETON_WIDTHS = [68, 54, 78, 62, 84, 58, 72, 48] as const
const NUMERIC_SKELETON_WIDTHS = [46, 58, 40, 64, 52, 44] as const
const PILL_SKELETON_WIDTHS = [62, 74, 56, 68] as const
const USER_PRIMARY_WIDTHS = [64, 74, 58, 70, 62] as const
const USER_SECONDARY_WIDTHS = [48, 56, 42, 52, 46] as const
const CARD_LABEL_WIDTHS = [36, 44, 32, 48, 40, 38] as const

export type ColumnSkeletonVariant = 'text' | 'numeric' | 'pill' | 'user'

export type ColumnMeta<TData extends object = object> = {
  fixed?: boolean
  minPx?: number
  numeric?: boolean
  sticky?: boolean
  skeleton?: ColumnSkeletonVariant
  /**
   * The text that the cell shows, for native find. Needed for a cell that draws more than the plain value (a formatted
   * number, a name with a handle). Without it the index holds `String(row.getValue(columnId))`.
   */
  findText?: (row: Row<TData>) => string
}

function pickSkeletonWidth(widths: readonly number[], rowSeed: number, colSeed: number): string {
  const index = Math.abs(rowSeed * 7 + colSeed * 3) % widths.length
  return `${widths[index]}%`
}

function resolveSkeletonVariant(meta: ColumnMeta): ColumnSkeletonVariant {
  if (meta.skeleton) {
    return meta.skeleton
  }
  return meta.numeric ? 'numeric' : 'text'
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
  /** Show shimmering skeleton rows or cards that fill the viewport instead of an empty state. */
  isLoading?: boolean
  /** Return false for a mounted row index to render a skeleton row or card in place of its cells. */
  isRowLoaded?: (rowIndex: number) => boolean
  /** Override the count of skeleton rows or cards when `isLoading` is true. */
  skeletonRowCount?: number
}

type ScrollDerivedState = {
  isScrolledY: boolean
  lastLeftStickyIndex: number
  activeStickySubheaderIndex: number
  showStickySubheaderOverlay: boolean
}

type CachedRowCells = {
  id: string
  index: number
  parentId: string | undefined
  subRowCount: number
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
const OVERLAY_INERT_ATTR = 'data-sp-overlay-inert'
const OVERLAY_TEXT_ATTR = 'data-sp-overlay-text'
const OVERLAY_AUTO_ARIA_LABEL_ATTR = 'data-sp-auto-aria-label'

function readElementAccessibleText(el: HTMLElement): string {
  const parts: string[] = []
  const walk = (node: Node): boolean => {
    if (node.nodeType === 3) {
      const text = (node as Text).data
      if (text.length > 0) {
        parts.push(text)
        return true
      }
      return false
    }
    if (node.nodeType === 1) {
      const childEl = node as HTMLElement
      if (childEl.getAttribute('aria-hidden') === 'true') {
        return false
      }
      let foundText = false
      for (let c = childEl.firstChild; c; c = c.nextSibling) {
        if (walk(c)) {
          foundText = true
        }
      }
      if (!foundText) {
        const ariaLabel = childEl.getAttribute('aria-label')
        if (ariaLabel && ariaLabel.trim().length > 0) {
          parts.push(ariaLabel)
          return true
        }
      }
      return foundText
    }
    return false
  }
  walk(el)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

function resolveStaticHeaderLabel<TData extends object>(column: Column<TData, unknown>): string | null {
  const defHeader = column.columnDef.header
  if (defHeader === undefined || defHeader === null) {
    return column.id
  }
  if (typeof defHeader === 'string') {
    return defHeader || column.id
  }
  if (typeof defHeader === 'number') {
    return String(defHeader)
  }
  return null
}

type CardHeaderLabelProbeProps<TData extends object> = {
  columnId: string
  header: Header<TData, unknown>
  onLabel: (columnId: string, label: string | null) => void
}

type TableHeaderLabelProps = {
  columnId: string
  observe: boolean
  onLabel: (columnId: string, label: string | null) => void
  children: ReactNode
}

function TableHeaderLabel({ columnId, observe, onLabel, children }: TableHeaderLabelProps) {
  const labelRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    if (!observe) {
      onLabel(columnId, null)
      return
    }
    const el = labelRef.current
    if (!el) {
      return
    }
    const sync = () => {
      onLabel(columnId, readElementAccessibleText(el))
    }
    sync()
    if (typeof MutationObserver !== 'function') {
      return () => {
        onLabel(columnId, null)
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label', 'aria-hidden'],
    })
    return () => {
      observer.disconnect()
      onLabel(columnId, null)
    }
  }, [columnId, observe, onLabel])

  useLayoutEffect(() => {
    if (!observe) {
      return
    }
    const el = labelRef.current
    if (el) {
      onLabel(columnId, readElementAccessibleText(el))
    }
  })

  return (
    <span ref={labelRef} className="header-label">
      {children}
    </span>
  )
}

function CardHeaderLabelProbe<TData extends object>({ columnId, header, onLabel }: CardHeaderLabelProbeProps<TData>) {
  const probeRef = useRef<HTMLSpanElement>(null)
  const rendered = flexRender(header.column.columnDef.header, header.getContext())

  useLayoutEffect(() => {
    const el = probeRef.current
    if (!el) {
      return
    }
    const sync = () => {
      onLabel(columnId, readElementAccessibleText(el))
    }
    sync()
    if (typeof MutationObserver !== 'function') {
      return () => {
        onLabel(columnId, null)
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label', 'aria-hidden'],
    })
    return () => {
      observer.disconnect()
      onLabel(columnId, null)
    }
  }, [columnId, onLabel])

  useLayoutEffect(() => {
    const el = probeRef.current
    if (el) {
      onLabel(columnId, readElementAccessibleText(el))
    }
  })

  return <span ref={probeRef}>{rendered}</span>
}
const overlayTextToMirror = new WeakMap<Text, HTMLSpanElement>()
const overlayMirrorToText = new WeakMap<HTMLSpanElement, Text>()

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
  isLoading = false,
  isRowLoaded,
  skeletonRowCount,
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
  const mountedRef = useRef(true)
  const [probedHeaderLabels, setProbedHeaderLabels] = useState<Record<string, string>>({})
  const [isMobileViewport, setIsMobileViewport] = useState(() => window.matchMedia(`(max-width: ${mobileBreakpoint}px)`).matches)
  const [viewportSize, setViewportSize] = useState<{ height: number; width: number }>(() => ({
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : DEFAULT_VIEWPORT_HEIGHT,
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : DEFAULT_VIEWPORT_WIDTH,
  }))

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleProbedHeaderLabel = useCallback((columnId: string, label: string | null) => {
    if (!mountedRef.current) {
      return
    }
    setProbedHeaderLabels((prev) => {
      if (label === null) {
        if (!(columnId in prev)) {
          return prev
        }
        const next = { ...prev }
        delete next[columnId]
        return next
      }
      if (prev[columnId] === label) {
        return prev
      }
      return { ...prev, [columnId]: label }
    })
  }, [])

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

  useLayoutEffect(() => {
    const container = tableContainerRef.current
    if (!container) {
      return
    }
    const measure = () => {
      const rect = container.getBoundingClientRect()
      const measuredHeight = Math.round(container.clientHeight || container.offsetHeight || rect.height)
      const measuredWidth = Math.round(container.clientWidth || container.offsetWidth || rect.width)
      setViewportSize((prev) => {
        const nextHeight = measuredHeight > 0 ? measuredHeight : prev.height
        const nextWidth = measuredWidth > 0 ? measuredWidth : prev.width
        return prev.height === nextHeight && prev.width === nextWidth ? prev : { height: nextHeight, width: nextWidth }
      })
    }
    measure()
    if (typeof ResizeObserver !== 'function') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => {
      observer.disconnect()
    }
  }, [resolvedDisplayMode])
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
    enabled: isTableMode && !isLoading,
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => rowHeight,
    // Native find swaps rows in bands (and draws all columns for the pinned hit band), so keep overscan small.
    overscan: findEnabled ? 2 : 12,
  })

  const cardItemVirtualizer = useVirtualizer({
    enabled: isCardMode && !isLoading,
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
  const virtualRows = isTableMode && !isLoading ? rowVirtualizer.getVirtualItems() : []
  const virtualCardItems = isCardMode && !isLoading ? cardItemVirtualizer.getVirtualItems() : []

  const { isScrolledY, lastLeftStickyIndex, activeStickySubheaderIndex, showStickySubheaderOverlay } = scrollDerived
  const activeStickySubheaderRow =
    isTableMode && activeStickySubheaderIndex >= 0 && activeStickySubheaderIndex < rows.length
      ? rows[activeStickySubheaderIndex]
      : null
  const activeStickySubheaderId = activeStickySubheaderRow?.id ?? null
  const activeStickySubheaderExpanded = activeStickySubheaderRow?.getIsExpanded() ?? false
  const isActiveStickySubheaderLoaded =
    activeStickySubheaderRow !== null && (!isRowLoaded || isRowLoaded(activeStickySubheaderIndex))
  const hasActiveStickySubheader = showStickySubheaderOverlay && isActiveStickySubheaderLoaded

  const renderIndices = useMemo(() => {
    const set = new Set<number>(stickyIndices)
    for (const item of virtualColumns) {
      set.add(item.index)
    }
    return Array.from(set).sort((a, b) => a - b)
  }, [stickyIndices, virtualColumns])

  // Native find. The index holds the text of every expanded row of the row model, in the order that the table shows it.
  // Cell texts are cached per underlying row record and TanStack row identity/index/tree state, so sorts reuse them while filters invalidate changed indices.
  const findCellCache = useMemo(() => new WeakMap<TData, CachedRowCells>(), [columns, visibleColumns])
  const emptyRowCells = useMemo(() => visibleColumns.map(() => ''), [visibleColumns])
  const getRowCells = useCallback(
    (index: number): readonly string[] => {
      if (isRowLoaded && !isRowLoaded(index)) {
        return emptyRowCells
      }
      const row = rows[index]
      const original = row.original
      const state = (row.depth << 2) | (row.getCanExpand() ? (row.getIsExpanded() ? 1 : 2) : 0)
      const subRowCount = row.subRows.length
      const cached = findCellCache.get(original)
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
      const cells = visibleColumns.map((column) => {
        const meta = (column.columnDef.meta ?? {}) as ColumnMeta<TData>
        return meta.findText ? meta.findText(row) : String(row.getValue(column.id) ?? '')
      })
      findCellCache.set(original, { id: row.id, index: row.index, parentId: row.parentId, subRowCount, state, cells })
      return cells
    },
    [rows, visibleColumns, findCellCache, isRowLoaded, emptyRowCells],
  )

  const headerHeight = table.getHeaderGroups().length * rowHeight
  const tableBodyViewportHeight = Math.max(rowHeight, viewportSize.height - headerHeight)
  const defaultTableSkeletonCount = Math.min(
    TABLE_SKELETON_MAX_ROWS,
    Math.max(TABLE_SKELETON_MIN_ROWS, Math.ceil(tableBodyViewportHeight / rowHeight) + 1),
  )
  const loadingTableSkeletonCount =
    skeletonRowCount !== undefined && Number.isFinite(skeletonRowCount) ? Math.max(0, Math.floor(skeletonRowCount)) : defaultTableSkeletonCount
  const backdropTableSkeletonCount = Math.min(
    rows.length,
    Math.min(TABLE_BACKDROP_MAX_ROWS, Math.max(TABLE_BACKDROP_MIN_ROWS, Math.ceil(tableBodyViewportHeight / rowHeight) + 2)),
  )
  const skeletonCardColumns = visibleColumns.slice(0, CARD_SKELETON_MAX_FIELDS)
  const skeletonFieldCount = Math.max(3, skeletonCardColumns.length)
  const cardFieldMinWidth = viewportSize.width <= 640 ? 140 : 200
  const cardInnerWidth = Math.max(cardFieldMinWidth, viewportSize.width - 48)
  const cardFieldCols = Math.max(1, Math.floor((cardInnerWidth + 14) / (cardFieldMinWidth + 14)))
  const cardFieldRows = Math.ceil(skeletonFieldCount / cardFieldCols)
  const estimatedCardSkeletonHeight = Math.max(56, 24 + cardFieldRows * 32)
  const defaultCardSkeletonCount = Math.min(
    CARD_SKELETON_MAX_COUNT,
    Math.max(CARD_SKELETON_MIN_COUNT, Math.ceil(viewportSize.height / (estimatedCardSkeletonHeight + CARD_GAP)) + 2),
  )
  const loadingCardSkeletonCount =
    skeletonRowCount !== undefined && Number.isFinite(skeletonRowCount) ? Math.max(0, Math.floor(skeletonRowCount)) : defaultCardSkeletonCount
  const backdropCardSkeletonCount = Math.min(
    rows.length,
    Math.min(CARD_SKELETON_MAX_COUNT, Math.max(6, Math.ceil(viewportSize.height / (estimatedCardSkeletonHeight + CARD_GAP)) + 2)),
  )
  const activeFindPerChunk = rowsPerChunk ?? (isCardMode ? CARD_ROWS_PER_CHUNK : DEFAULT_ROWS_PER_CHUNK)
  const activeRowHeight = isCardMode ? CARD_ESTIMATE_HEIGHT : rowHeight
  const activeRowTop = isCardMode ? 0 : headerHeight
  const activeVirtualItems = isCardMode ? virtualCardItems : virtualRows
  const viewFirst = activeVirtualItems.length ? activeVirtualItems[0].index : 0
  const viewLast = activeVirtualItems.length ? activeVirtualItems[activeVirtualItems.length - 1].index : -1
  const viewBands = useMemo(
    () => (isLoading ? [] : bandsOfRows(viewFirst, viewLast, rows.length, activeFindPerChunk)),
    [isLoading, viewFirst, viewLast, rows.length, activeFindPerChunk],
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
    enabled: findEnabled && !isLoading,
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

    const restoreMirrors = (root: HTMLElement) => {
      for (const mirror of root.querySelectorAll<HTMLSpanElement>(`[${OVERLAY_TEXT_ATTR}]`)) {
        const src = overlayMirrorToText.get(mirror)
        if (src && src.parentNode === mirror.parentNode && src.data.length === 0) {
          src.data = mirror.textContent ?? ''
        }
        if (src) {
          overlayTextToMirror.delete(src)
        }
        overlayMirrorToText.delete(mirror)
        mirror.remove()
      }
    }

    const restoreAriaLabels = (root: HTMLElement) => {
      for (const el of root.querySelectorAll<HTMLElement>(`[${OVERLAY_AUTO_ARIA_LABEL_ATTR}]`)) {
        if (el.getAttribute('aria-label') === el.getAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)) {
          el.removeAttribute('aria-label')
        }
        el.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
      }
    }

    if (!findEnabled) {
      for (const td of tds) {
        restoreMirrors(td)
        restoreAriaLabels(td)
        td.removeAttribute('inert')
        for (const el of td.querySelectorAll<HTMLElement>(`[${OVERLAY_INERT_ATTR}]`)) {
          el.removeAttribute('inert')
          el.removeAttribute(OVERLAY_INERT_ATTR)
        }
      }
      return
    }

    const readVisibleLabel = (el: HTMLElement): string => {
      const parts: string[] = []
      const walk = (node: Node) => {
        if (node.nodeType === 3) {
          const t = node as Text
          if (t.data.length > 0) {
            parts.push(t.data)
          }
          return
        }
        if (node.nodeType === 1) {
          const childEl = node as HTMLElement
          if (childEl.getAttribute('aria-hidden') === 'true') {
            return
          }
          for (let c = childEl.firstChild; c; c = c.nextSibling) {
            walk(c)
          }
        }
      }
      walk(el)
      return parts.join('').replace(/\s+/g, ' ').trim()
    }

    const suppressNonInteractiveText = (container: HTMLElement) => {
      container.removeAttribute('inert')
      container.removeAttribute(OVERLAY_INERT_ATTR)

      // Prune orphaned mirror spans whose original React text node was removed.
      for (const child of Array.from(container.children)) {
        if (child.hasAttribute(OVERLAY_TEXT_ATTR)) {
          const mirror = child as HTMLSpanElement
          const src = overlayMirrorToText.get(mirror)
          if (!src || src.parentNode !== container) {
            if (src) {
              overlayTextToMirror.delete(src)
            }
            overlayMirrorToText.delete(mirror)
            mirror.remove()
          }
        }
      }

      for (const child of Array.from(container.childNodes)) {
        if (child.nodeType === 3) {
          const textNode = child as Text
          const existingMirror = overlayTextToMirror.get(textNode)
          if (textNode.data.trim().length > 0) {
            if (existingMirror && existingMirror.parentNode === container) {
              existingMirror.textContent = textNode.data
            } else {
              const mirror = container.ownerDocument.createElement('span')
              mirror.setAttribute('inert', '')
              mirror.setAttribute(OVERLAY_TEXT_ATTR, '')
              mirror.style.pointerEvents = 'none'
              mirror.textContent = textNode.data
              textNode.after(mirror)
              overlayTextToMirror.set(textNode, mirror)
              overlayMirrorToText.set(mirror, textNode)
            }
            textNode.data = ''
          } else if (existingMirror && existingMirror.parentNode === container && textNode.data.length > 0) {
            overlayTextToMirror.delete(textNode)
            overlayMirrorToText.delete(existingMirror)
            existingMirror.remove()
          }
        } else if (child.nodeType === 1) {
          const childEl = child as HTMLElement
          if (childEl.hasAttribute(OVERLAY_TEXT_ATTR)) {
            continue
          }
          if (childEl.matches(INTERACTIVE_SELECTOR) || childEl.querySelector(INTERACTIVE_SELECTOR)) {
            suppressNonInteractiveText(childEl)
          } else {
            restoreMirrors(childEl)
            childEl.setAttribute('inert', '')
            childEl.setAttribute(OVERLAY_INERT_ATTR, '')
          }
        }
      }

      if (container.matches(INTERACTIVE_SELECTOR)) {
        const hasAria = container.hasAttribute('aria-label')
        const hasAuto = container.hasAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
        const currentAria = hasAria ? container.getAttribute('aria-label') : null
        const autoAria = hasAuto ? container.getAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR) : null
        const hasAuthorLabel = hasAria && (!hasAuto || currentAria !== autoAria)
        if (hasAuthorLabel) {
          if (hasAuto) {
            container.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
          }
        } else {
          const text = readVisibleLabel(container)
          if (text) {
            if (currentAria !== text) {
              container.setAttribute('aria-label', text)
            }
            if (autoAria !== text) {
              container.setAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR, text)
            }
          } else if (hasAuto) {
            if (hasAria && currentAria === autoAria) {
              container.removeAttribute('aria-label')
            }
            container.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
          }
        }
      }
    }

    const syncOverlay = () => {
      for (const td of overlayEl.querySelectorAll<HTMLElement>('.td')) {
        if (!td.querySelector(INTERACTIVE_SELECTOR)) {
          restoreMirrors(td)
          restoreAriaLabels(td)
          td.setAttribute('inert', '')
          continue
        }
        suppressNonInteractiveText(td)
      }
    }

    syncOverlay()

    if (typeof MutationObserver !== 'function') {
      return
    }
    const yieldOwnershipFromRecords = (records: MutationRecord[]) => {
      for (const record of records) {
        if (
          record.type === 'attributes' &&
          record.attributeName === 'aria-label' &&
          record.target.nodeType === 1
        ) {
          const targetEl = record.target as HTMLElement
          if (targetEl.hasAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)) {
            targetEl.removeAttribute(OVERLAY_AUTO_ARIA_LABEL_ATTR)
          }
        }
      }
    }

    let isSyncing = false
    const observer = new MutationObserver((records) => {
      if (isSyncing) {
        return
      }
      isSyncing = true
      try {
        yieldOwnershipFromRecords(records)
        syncOverlay()
      } finally {
        observer.takeRecords()
        isSyncing = false
      }
    })
    observer.observe(overlayEl, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label'],
    })
    return () => {
      yieldOwnershipFromRecords(observer.takeRecords())
      observer.disconnect()
    }
  }, [findEnabled, hasActiveStickySubheader, activeStickySubheaderId, activeStickySubheaderExpanded, renderKey, visibleColumns, rows])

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
            gapBefore(position) > 0 ? [<div key={`gap-${index}`} aria-hidden="true" {...INERT_ATTR} />, render(index)] : [render(index)],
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

  const renderSkeletonCellContent = (meta: ColumnMeta, rowSeed: number, colIndex: number): ReactNode => {
    const variant = resolveSkeletonVariant(meta)
    if (variant === 'user') {
      return (
        <span className="skeleton-user-cell" aria-hidden="true" {...INERT_ATTR}>
          <span className="skeleton-bone skeleton-avatar" aria-hidden="true" {...INERT_ATTR} />
          <span className="skeleton-user-lines" aria-hidden="true" {...INERT_ATTR}>
            <span
              className="skeleton-bone skeleton-bar skeleton-bar-primary"
              style={{ width: pickSkeletonWidth(USER_PRIMARY_WIDTHS, rowSeed, colIndex) }}
              aria-hidden="true"
              {...INERT_ATTR}
            />
            <span
              className="skeleton-bone skeleton-bar skeleton-bar-secondary"
              style={{ width: pickSkeletonWidth(USER_SECONDARY_WIDTHS, rowSeed, colIndex + 1) }}
              aria-hidden="true"
              {...INERT_ATTR}
            />
          </span>
        </span>
      )
    }
    if (variant === 'pill') {
      return (
        <span
          className="skeleton-bone skeleton-pill"
          style={{ width: pickSkeletonWidth(PILL_SKELETON_WIDTHS, rowSeed, colIndex) }}
          aria-hidden="true"
          {...INERT_ATTR}
        />
      )
    }
    if (variant === 'numeric') {
      return (
        <span
          className="skeleton-bone skeleton-bar skeleton-bar-numeric"
          style={{ width: pickSkeletonWidth(NUMERIC_SKELETON_WIDTHS, rowSeed, colIndex) }}
          aria-hidden="true"
          {...INERT_ATTR}
        />
      )
    }
    return (
      <span
        className="skeleton-bone skeleton-bar"
        style={{ width: pickSkeletonWidth(TEXT_SKELETON_WIDTHS, rowSeed, colIndex) }}
        aria-hidden="true"
        {...INERT_ATTR}
      />
    )
  }

  const renderSkeletonTableRow = (
    rowSeed: number,
    layout: ReturnType<typeof layoutOf>,
    key: string,
    options?: { rowIndex?: number; isLastRow?: boolean; isUnloaded?: boolean },
  ): ReactNode => {
    return (
      <div
        key={key}
        data-skeleton-index={options?.rowIndex}
        data-skeleton-row="true"
        className={`grid-row body-row row-user skeleton-row${options?.isUnloaded ? ' skeleton-row-unloaded' : ''}${
          options?.isLastRow ? ' is-last-row' : ''
        }`}
        style={{ gridTemplateColumns: layout.gridTemplateColumns, height: rowHeight }}
        aria-hidden="true"
        {...INERT_ATTR}
      >
        <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" {...INERT_ATTR} />
        <div aria-hidden="true" {...INERT_ATTR} />

        {layout.renderCells((index) => {
          const column = visibleColumns[index]
          const meta = (column.columnDef.meta ?? {}) as ColumnMeta
          const numericClass = meta.numeric ? ' cell-numeric' : ''
          const stickyClass = meta.sticky ? ' sticky-col' : ''
          const leftShadowClass = meta.sticky && index === lastLeftStickyIndex ? ' sticky-col-shadow-left' : ''
          const resizeHighlightClass = column.id === highlightedResizeColumnId ? ' col-resize-highlight' : ''
          const stickyLeft = stickyLeftById.get(column.id) ?? 0

          return (
            <div
              key={`${key}-col-${column.id}`}
              className={`skeleton-td${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
              style={stickyStyle(stickyLeft)}
              aria-hidden="true"
              {...INERT_ATTR}
            >
              <span className="sticky-surface" aria-hidden="true" {...INERT_ATTR}>
                {renderSkeletonCellContent(meta, rowSeed, index)}
              </span>
            </div>
          )
        })}

        <div aria-hidden="true" {...INERT_ATTR} />
        <div className="edge-col edge-end sticky-edge sticky-edge-end" aria-hidden="true" {...INERT_ATTR} />
      </div>
    )
  }

  const renderBodyRow = (rowIndex: number, allColumns = false): ReactNode => {
    const layout = allColumns ? (fullLayout ?? layoutOf(allIndices)) : viewLayout
    const row = rows[rowIndex]
    if (isRowLoaded && !isRowLoaded(rowIndex)) {
      return renderSkeletonTableRow(rowIndex, layout, `row:skeleton:${row.id}`, {
        rowIndex,
        isLastRow: rowIndex === rows.length - 1,
        isUnloaded: true,
      })
    }
    const cells = row.getVisibleCells()
    const cellsByColumnId = new Map(cells.map((cell) => [cell.column.id, cell]))

    const rowIsSubheader = isSubheaderRow ? isSubheaderRow(row) : false
    const isSourceUnderStickyOverlay = hasActiveStickySubheader && rowIsSubheader && row.id === activeStickySubheaderId

    return (
      <div
        key={`row:live:${row.id}`}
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

  const leafHeaderByColumnId = isCardMode ? new Map(table.getLeafHeaders().map((header) => [header.column.id, header])) : null
  const probeHeaders: Header<TData, unknown>[] = []
  const headerLabelByColumnId = new Map<string, string>()
  for (const column of visibleColumns) {
    const staticLabel = resolveStaticHeaderLabel(column)
    if (staticLabel !== null) {
      headerLabelByColumnId.set(column.id, staticLabel)
    } else {
      if (isCardMode && leafHeaderByColumnId) {
        const header = leafHeaderByColumnId.get(column.id)
        if (header) {
          probeHeaders.push(header)
        }
      }
      headerLabelByColumnId.set(column.id, probedHeaderLabels[column.id] || column.id)
    }
  }
  const headerProbeContainer =
    isCardMode && probeHeaders.length > 0 ? (
      <div className="header-label-probe" style={{ display: 'none' }} aria-hidden="true" {...INERT_ATTR}>
        {probeHeaders.map((header) => (
          <CardHeaderLabelProbe key={header.column.id} columnId={header.column.id} header={header} onLabel={handleProbedHeaderLabel} />
        ))}
      </div>
    ) : null

  if (isCardMode) {
    const hasActualValue = (row: Row<TData>, columnId: string, hasAccessor: boolean): boolean => {
      if (!hasAccessor) {
        return true
      }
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

    const renderSkeletonCard = (
      rowSeed: number,
      key: string,
      options?: { rowIndex?: number; start?: number },
    ): ReactNode => {
      const isPositioned = options?.start !== undefined
      return (
        <article
          key={key}
          ref={isPositioned ? cardItemVirtualizer.measureElement : undefined}
          data-index={options?.rowIndex}
          data-skeleton-index={options?.rowIndex}
          data-skeleton-card="true"
          className={`card-skeleton-item${isPositioned ? ' card-skeleton-virtual-item' : ''}`}
          style={isPositioned ? { transform: `translateY(${options.start}px)` } : undefined}
          aria-hidden="true"
          {...INERT_ATTR}
        >
          <div className="card-details" aria-hidden="true" {...INERT_ATTR}>
            {Array.from({ length: skeletonFieldCount }, (_, fieldIdx) => {
              const column = skeletonCardColumns[fieldIdx]
              const meta = ((column?.columnDef.meta ?? {}) as ColumnMeta)
              const variant = resolveSkeletonVariant(meta)
              return (
                <div
                  key={`${key}-f-${fieldIdx}`}
                  className={`card-skeleton-field${meta.numeric ? ' card-field-numeric' : ''}`}
                  aria-hidden="true"
                  {...INERT_ATTR}
                >
                  <span
                    className="skeleton-bone skeleton-card-label"
                    style={{ width: pickSkeletonWidth(CARD_LABEL_WIDTHS, rowSeed, fieldIdx) }}
                    aria-hidden="true"
                    {...INERT_ATTR}
                  />
                  {variant === 'user' ? (
                    <span className="skeleton-user-cell skeleton-card-user" aria-hidden="true" {...INERT_ATTR}>
                      <span className="skeleton-bone skeleton-avatar skeleton-card-avatar" aria-hidden="true" {...INERT_ATTR} />
                      <span className="skeleton-user-lines" aria-hidden="true" {...INERT_ATTR}>
                        <span
                          className="skeleton-bone skeleton-bar skeleton-bar-primary"
                          style={{ width: pickSkeletonWidth(USER_PRIMARY_WIDTHS, rowSeed, fieldIdx) }}
                          aria-hidden="true"
                          {...INERT_ATTR}
                        />
                        <span
                          className="skeleton-bone skeleton-bar skeleton-bar-secondary"
                          style={{ width: pickSkeletonWidth(USER_SECONDARY_WIDTHS, rowSeed, fieldIdx + 1) }}
                          aria-hidden="true"
                          {...INERT_ATTR}
                        />
                      </span>
                    </span>
                  ) : variant === 'pill' ? (
                    <span
                      className="skeleton-bone skeleton-pill skeleton-card-pill"
                      style={{ width: pickSkeletonWidth(PILL_SKELETON_WIDTHS, rowSeed, fieldIdx) }}
                      aria-hidden="true"
                      {...INERT_ATTR}
                    />
                  ) : (
                    <span
                      className="skeleton-bone skeleton-card-value"
                      style={{
                        width: pickSkeletonWidth(variant === 'numeric' ? NUMERIC_SKELETON_WIDTHS : TEXT_SKELETON_WIDTHS, rowSeed, fieldIdx),
                      }}
                      aria-hidden="true"
                      {...INERT_ATTR}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </article>
      )
    }

    const renderCardItem = (rowIndex: number, explicitStart?: number): ReactNode => {
      const row = rows[rowIndex]
      if (!row) {
        return null
      }
      const start =
        explicitStart ?? cardItemVirtualizer.measurementsCache[rowIndex]?.start ?? rowIndex * (CARD_ESTIMATE_HEIGHT + CARD_GAP)
      if (isRowLoaded && !isRowLoaded(rowIndex)) {
        return renderSkeletonCard(rowIndex, `card:skeleton:${row.id}`, { rowIndex, start })
      }
      const rowIsSubheader = isSubheaderRow ? isSubheaderRow(row) : false
      const cellsByColumnId = new Map(row.getVisibleCells().map((cell) => [cell.column.id, cell]))
      const rowCells = findEnabled ? getRowCells(rowIndex) : null

      return (
        <article
          key={`card:live:${row.id}`}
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
              const populated =
                hasActualValue(row, column.id, Boolean(column.accessorFn)) ||
                (rowCells !== null && rowCells[colIndex]?.trim().length > 0)
              if (!populated) {
                return null
              }
              const renderedCell = flexRender(cell.column.columnDef.cell, cell.getContext())
              if (renderedCell === null || renderedCell === undefined || renderedCell === false) {
                return null
              }
              const meta = (column.columnDef.meta ?? {}) as ColumnMeta
              const fieldLabel = headerLabelByColumnId.get(column.id) ?? column.id
              const labelId = `${tableId}-card-${row.id}-${colIndex}-label`

              return (
                <div
                  key={`${rowIsSubheader ? 'group' : 'sub'}-card-field-${cell.id}`}
                  className={`card-field${meta.numeric ? ' card-field-numeric' : ''}`}
                  role="group"
                  aria-label={findEnabled ? fieldLabel : undefined}
                  aria-labelledby={findEnabled ? undefined : labelId}
                >
                  {findEnabled ? (
                    <span className="card-field-label" data-label={fieldLabel} aria-hidden="true" />
                  ) : (
                    <span id={labelId} className="card-field-label">
                      {fieldLabel}
                    </span>
                  )}
                  <span className="card-field-value">{renderedCell}</span>
                </div>
              )
            })}
          </div>
        </article>
      )
    }

    const cardTotalHeight = Math.max(cardItemVirtualizer.getTotalSize(), rows.length > 0 ? activeRowHeight : 0)
    const mountedCardCover =
      !isLoading && virtualCardItems.length > 0
        ? {
            top: Math.max(0, virtualCardItems[0].start - CARD_GAP),
            height: Math.max(
              0,
              virtualCardItems[virtualCardItems.length - 1].end - virtualCardItems[0].start + CARD_GAP * 2,
            ),
          }
        : null

    return (
      <div className="card-wrap" ref={tableContainerRef} aria-busy={isLoading ? 'true' : undefined}>
        {headerProbeContainer}
        {isLoading ? (
          <div key="card-loading-host" className="card-skeleton-loading" data-skeleton-loading="true" aria-hidden="true" {...INERT_ATTR}>
            {Array.from({ length: loadingCardSkeletonCount }, (_, i) => renderSkeletonCard(i, `card-loading-${i}`))}
          </div>
        ) : (
          <div
            key="card-live-host"
            className={`card-groups-virtual${findEnabled ? ' is-native-find' : ''}`}
            ref={tableInnerRef}
            style={{ height: `${cardTotalHeight}px` }}
          >
            {backdropCardSkeletonCount > 0 ? (
              <div className="card-skeleton-track" data-skeleton-backdrop="card" aria-hidden="true" {...INERT_ATTR}>
                <div className="card-skeleton-sticky" aria-hidden="true" {...INERT_ATTR}>
                  {Array.from({ length: backdropCardSkeletonCount }, (_, i) => renderSkeletonCard(i, `card-backdrop-${i}`))}
                </div>
              </div>
            ) : null}
            {mountedCardCover ? (
              <div
                className="card-mounted-cover"
                style={{ top: `${mountedCardCover.top}px`, height: `${mountedCardCover.height}px` }}
                aria-hidden="true"
                {...INERT_ATTR}
              />
            ) : null}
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
        )}
      </div>
    )
  }

  const overlayCellsByColumnId =
    hasActiveStickySubheader && activeStickySubheaderRow
      ? new Map(activeStickySubheaderRow.getVisibleCells().map((cell) => [cell.column.id, cell]))
      : null

  return (
    <div className="table-wrap" ref={tableContainerRef} aria-busy={isLoading ? 'true' : undefined}>
      <div
        className={`table-inner${findEnabled ? ' is-native-find' : ''}`}
        ref={tableInnerRef}
        style={
          {
            width: `max(${totalColWidth + edgeGutter * 2}px, 100%)`,
            '--row-height': `${rowHeight}px`,
            '--header-height': `${headerHeight}px`,
            ...(findEnabled && !isLoading ? { height: headerHeight + rows.length * rowHeight } : null),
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

              const headerLabel = headerLabelByColumnId.get(column.id) ?? column.id

              return (
                <div
                  key={header.id}
                  className={`th${numericClass}${stickyClass}${leftShadowClass}${resizeHighlightClass}`}
                  title={headerLabel}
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
                          ? `Shift+Click to add ${headerLabel} to current sorting`
                          : sorted === 'asc'
                            ? `Sort ${headerLabel} descending`
                            : sorted === 'desc'
                              ? `Disable sorting for ${headerLabel}`
                              : `Sort ${headerLabel} ascending`
                      }
                    >
                      <TableHeaderLabel
                        columnId={column.id}
                        observe={!header.isPlaceholder && resolveStaticHeaderLabel(column) === null}
                        onLabel={handleProbedHeaderLabel}
                      >
                        {header.isPlaceholder ? null : flexRender(column.columnDef.header, header.getContext())}
                      </TableHeaderLabel>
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
                        aria-label={`Resize ${headerLabel} column`}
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

        {!isLoading && hasActiveStickySubheader && activeStickySubheaderRow && overlayCellsByColumnId ? (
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

        {isLoading ? (
          <div key="table-loading-host" className="table-skeleton-loading" data-skeleton-loading="true" aria-hidden="true" {...INERT_ATTR}>
            {Array.from({ length: loadingTableSkeletonCount }, (_, i) =>
              renderSkeletonTableRow(i, viewLayout, `table-loading-${i}`, {
                isLastRow: i === loadingTableSkeletonCount - 1,
              }),
            )}
          </div>
        ) : (
          <>
            {backdropTableSkeletonCount > 0 ? (
              <div className="table-skeleton-track" data-skeleton-backdrop="table" aria-hidden="true" {...INERT_ATTR}>
                <div className="table-skeleton-sticky" aria-hidden="true" {...INERT_ATTR}>
                  {Array.from({ length: backdropTableSkeletonCount }, (_, i) =>
                    renderSkeletonTableRow(i, viewLayout, `table-backdrop-${i}`),
                  )}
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
          </>
        )}
      </div>

      <div className="footer-shadow-sentinel" aria-hidden="true" />
    </div>
  )
}
