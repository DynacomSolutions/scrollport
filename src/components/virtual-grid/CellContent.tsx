import { memo } from 'react'
import { flexRender, type Cell } from '@tanstack/react-table'

type CellContentProps<TData extends object> = {
  cell: Cell<TData, unknown>
  /** Changes with the state of the table (expansion, selection, sorting), which the cell may show. */
  tableState: object
}

function CellContentView<TData extends object>({ cell }: CellContentProps<TData>) {
  return <>{flexRender(cell.column.columnDef.cell, cell.getContext())}</>
}

/** The content of a cell. It draws again only for new data, new columns or a new table state. */
export const CellContent = memo(CellContentView) as typeof CellContentView
