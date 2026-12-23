import { memo } from 'react'
import type { Column, Row } from '@tanstack/react-table'
import { CellContent } from './CellContent'
import type { RowLayout } from './columnLayout'
import type { ColumnCell } from './types'

export type BodyRowProps<TData extends object> = {
  row: Row<TData>
  /** Position in the row model. The sticky copy of a group row has none, so that nothing takes it for a row. */
  rowIndex?: number
  ariaRowIndex: number
  columns: readonly Column<TData, unknown>[]
  cells: readonly ColumnCell[]
  layout: RowLayout
  height: number
  top?: number
  className: string
  /** Changes with the state of the table (expansion, selection, sorting), which the cells may show. */
  tableState: object
}

function BodyRowView<TData extends object>(props: BodyRowProps<TData>) {
  const { row, rowIndex, ariaRowIndex, columns, cells, layout, height, top, className, tableState } = props
  const contentByColumn = new Map(row.getVisibleCells().map((cell) => [cell.column.id, cell]))
  return (
    <div
      data-row={rowIndex}
      role="row"
      aria-rowindex={ariaRowIndex}
      className={`grid-row body-row${className}`}
      style={{ gridTemplateColumns: layout.gridTemplateColumns, height, top }}
    >
      <div className="edge-col edge-start sticky-edge sticky-edge-start" aria-hidden="true" />
      <div aria-hidden="true" />
      {layout.renderCells(
        (key) => (
          <div key={key} aria-hidden="true" />
        ),
        (index) => {
          const cell = contentByColumn.get(columns[index].id)
          return (
            <div
              key={columns[index].id}
              role="cell"
              aria-colindex={index + 1}
              data-col={rowIndex === undefined ? undefined : index}
              className={`td${cells[index].className}`}
              style={cells[index].style}
            >
              {cell ? (
                <span className="sticky-surface">
                  <CellContent cell={cell} tableState={tableState} />
                </span>
              ) : null}
            </div>
          )
        },
      )}
      <div aria-hidden="true" />
      <div className="edge-col edge-end sticky-edge sticky-edge-end" aria-hidden="true" />
    </div>
  )
}

/** A row draws again only when one of its props changes: not for a hover, a key or a scroll. */
export const BodyRow = memo(BodyRowView) as typeof BodyRowView
