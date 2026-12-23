import { memo } from 'react'
import { flexRender, type Column, type Row } from '@tanstack/react-table'
import { metaOf } from './types'

/** Whether the record has a value for this column. A column without a plain key always counts as filled. */
function hasValue<TData extends object>(row: Row<TData>, column: Column<TData, unknown>): boolean {
  if (!column.accessorFn) return true
  const record = row.original as Record<string, unknown>
  if (!(column.id in record)) return true
  const value = record[column.id]
  return typeof value === 'string' ? value.trim().length > 0 : value !== null && value !== undefined
}

export type CardProps<TData extends object> = {
  row: Row<TData>
  rowIndex: number
  rowCount: number
  start: number
  isGroup: boolean
  idPrefix: string
  columns: readonly Column<TData, unknown>[]
  /** The field labels, in column order. */
  labels: readonly string[]
  /** The indexed texts of the row, in column order. `null` when native find is off. */
  texts: readonly string[] | null
  measureRef: (el: HTMLElement | null) => void
  /** Changes with the state of the table (expansion, selection, sorting), which the cells may show. */
  tableState: object
}

function CardView<TData extends object>({ row, rowIndex, rowCount, start, isGroup, idPrefix, columns, labels, texts, measureRef }: CardProps<TData>) {
  const cells = new Map(row.getVisibleCells().map((cell) => [cell.column.id, cell]))
  return (
    <article
      ref={measureRef}
      data-index={rowIndex}
      data-row={rowIndex}
      aria-posinset={rowIndex + 1}
      aria-setsize={rowCount}
      className={`${isGroup ? 'card-group-card' : 'card-subcard'} card-virtual-item`}
      style={{ transform: `translateY(${start}px)` }}
    >
      <div className="card-details">
        {columns.map((column, i) => {
          const cell = cells.get(column.id)
          if (!cell || !(hasValue(row, column) || texts?.[i]?.trim())) return null
          const content = flexRender(column.columnDef.cell, cell.getContext())
          if (content === null || content === undefined || content === false) return null
          const labelId = `${idPrefix}-card-${row.id}-${i}-label`
          return (
            <div
              key={column.id}
              className={`card-field${metaOf(column).numeric ? ' card-field-numeric' : ''}`}
              role="group"
              aria-label={texts ? labels[i] : undefined}
              aria-labelledby={texts ? undefined : labelId}
            >
              {texts ? (
                // The find bar must not match a label, so the label is generated content.
                <span className="card-field-label" data-label={labels[i]} aria-hidden="true" />
              ) : (
                <span id={labelId} className="card-field-label">
                  {labels[i]}
                </span>
              )}
              <span className="card-field-value">{content}</span>
            </div>
          )
        })}
      </div>
    </article>
  )
}

export const Card = memo(CardView) as typeof CardView
