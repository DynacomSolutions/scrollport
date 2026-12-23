import { useEffect, useMemo, useState } from 'react'
import { flexRender, type Column, type Header, type HeaderGroup } from '@tanstack/react-table'
import type { RowLayout } from './columnLayout'
import { HeaderLabel, resolveStaticHeaderLabel, type OnHeaderLabel } from './headerLabels'
import type { ColumnCell } from './types'

/** Whether Shift is down. It listens only while `active`, and starts with `initial`. */
function useShiftKey(active: boolean, initial: boolean): boolean {
  const [pressed, setPressed] = useState(initial)
  useEffect(() => {
    if (!active) return
    setPressed(initial)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Shift') setPressed(event.type === 'keydown')
    }
    const onBlur = () => setPressed(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [active, initial])
  return active && pressed
}

const ARIA_SORT = { asc: 'ascending', desc: 'descending', none: 'none' } as const

type HeaderCellProps<TData extends object> = {
  header: Header<TData, unknown>
  index: number
  cell: ColumnCell
  label: string
  /** Another column is sorted, so Shift adds this one. */
  hasOtherSort: boolean
  onLabel: OnHeaderLabel
  onResizeHover: (columnId: string | null) => void
}

function HeaderCell<TData extends object>({ header, index, cell, label, hasOtherSort, onLabel, onResizeHover }: HeaderCellProps<TData>) {
  const { column } = header
  const [hover, setHover] = useState<{ shift: boolean } | null>(null)
  const sorted = column.getIsSorted()
  const canSort = column.getCanSort()
  const showPreview = !sorted && canSort && hover !== null
  const showShiftHint = showPreview && hasOtherSort
  const isShiftPressed = useShiftKey(showShiftHint, hover?.shift ?? false)
  const symbol = sorted === 'desc' ? '↓' : sorted === 'asc' || showPreview ? '↑' : ''
  const action = showShiftHint
    ? `Shift+Click to add ${label} to current sorting`
    : sorted === 'asc'
      ? `Sort ${label} descending`
      : sorted === 'desc'
        ? `Disable sorting for ${label}`
        : `Sort ${label} ascending`

  return (
    <div
      role="columnheader"
      aria-colindex={index + 1}
      aria-sort={canSort ? ARIA_SORT[sorted || 'none'] : undefined}
      className={`th${cell.className}`}
      title={label}
      style={cell.style}
    >
      <span className="sticky-surface">
        <button
          type="button"
          className="header-sort-button"
          onClick={column.getToggleSortingHandler()}
          onMouseEnter={(event) => setHover({ shift: event.shiftKey })}
          onMouseLeave={() => setHover(null)}
          title={canSort ? action : label}
        >
          <HeaderLabel columnId={column.id} observe={resolveStaticHeaderLabel(column) === null} onLabel={onLabel}>
            {flexRender(column.columnDef.header, header.getContext())}
          </HeaderLabel>
          <span className={`header-sort-indicator${sorted ? ' is-active' : ''}${showPreview ? ' is-preview' : ''}`} aria-hidden="true">
            {symbol}
          </span>
          {showShiftHint ? (
            <span className={`header-sort-shift-hint${isShiftPressed ? ' is-active' : ''}`} aria-hidden="true">
              ⇧ Add sort
            </span>
          ) : null}
        </button>
        {column.getCanResize() ? (
          <button
            className={`resize-handle${column.getIsResizing() ? ' is-resizing' : ''}`}
            onMouseEnter={() => onResizeHover(column.id)}
            onMouseLeave={() => onResizeHover(null)}
            onMouseDown={header.getResizeHandler()}
            onTouchStart={header.getResizeHandler()}
            onDoubleClick={() => column.resetSize()}
            aria-label={`Resize ${label} column`}
            type="button"
          />
        ) : null}
      </span>
    </div>
  )
}

/** The header of a row that covers each leaf column. A nested column has one header above several leaf columns. */
function headersByLeaf<TData extends object>(group: HeaderGroup<TData>): Map<string, Header<TData, unknown>> {
  const map = new Map<string, Header<TData, unknown>>()
  for (const header of group.headers) {
    for (const leaf of header.getLeafHeaders()) if (leaf.subHeaders.length === 0) map.set(leaf.column.id, header)
  }
  return map
}

type HeaderRowProps<TData extends object> = {
  group: HeaderGroup<TData>
  /** Position from the top. The last row holds the leaf columns. */
  position: number
  isLeafRow: boolean
  columns: readonly Column<TData, unknown>[]
  cells: readonly ColumnCell[]
  layout: RowLayout
  height: number
  className: string
  /** The column labels, in column order. */
  labels: readonly string[]
  sortedIds: readonly string[]
  onLabel: OnHeaderLabel
  onResizeHover: (columnId: string | null) => void
}

export function HeaderRow<TData extends object>(props: HeaderRowProps<TData>) {
  const { group, position, isLeafRow, columns, cells, layout, height, className, labels, sortedIds, onLabel, onResizeHover } = props
  const headers = useMemo(() => headersByLeaf(group), [group])
  const gap = (key: string) => <div key={key} aria-hidden="true" />

  const leafCells = () =>
    layout.renderCells(gap, (index) => {
      const column = columns[index]
      const header = headers.get(column.id)
      return header ? (
        <HeaderCell
          key={header.id}
          header={header}
          index={index}
          cell={cells[index]}
          label={labels[index]}
          hasOtherSort={sortedIds.some((id) => id !== column.id)}
          onLabel={onLabel}
          onResizeHover={onResizeHover}
        />
      ) : null
    })

  // A sticky column keeps its own part of the group header, because it moves on its own.
  const groupCells = () =>
    layout
      .spans((index) => {
        const id = headers.get(columns[index].id)?.id ?? ''
        return cells[index].className.includes('sticky-col') ? `${id}:${columns[index].id}` : id
      })
      .flatMap((span) => {
        const header = headers.get(columns[span.first].id)
        const isEmpty = !header || header.isPlaceholder
        const isOneColumn = span.first === span.last
        const cell = (
          <div
            key={`${span.key}:${span.first}`}
            role={isEmpty ? undefined : 'columnheader'}
            aria-hidden={isEmpty || undefined}
            aria-colindex={isEmpty ? undefined : span.first + 1}
            aria-colspan={isEmpty || isOneColumn ? undefined : span.last - span.first + 1}
            className={`th th-group${isOneColumn ? cells[span.first].className : ''}`}
            style={{ ...(isOneColumn ? cells[span.first].style : null), gridColumn: `span ${span.tracks}` }}
          >
            <span className="sticky-surface">
              {header && !header.isPlaceholder ? (
                <span className="header-label">{flexRender(header.column.columnDef.header, header.getContext())}</span>
              ) : null}
            </span>
          </div>
        )
        return span.gapBefore ? [gap(`gap-${span.first}`), cell] : [cell]
      })

  return (
    <div
      role="row"
      aria-rowindex={position + 1}
      className={`grid-row header-row${className}`}
      style={{ gridTemplateColumns: layout.gridTemplateColumns, height, top: position * height }}
    >
      <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" />
      <div aria-hidden="true" />
      {isLeafRow ? leafCells() : groupCells()}
      <div aria-hidden="true" />
      <div className="edge-col edge-end sticky-edge sticky-edge-end" aria-hidden="true" />
    </div>
  )
}
