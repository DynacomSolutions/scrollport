import type { Row } from '@tanstack/react-table'

export type ColumnSkeletonVariant = 'text' | 'numeric' | 'pill' | 'user'

export type ColumnMeta<TData extends object = object> = {
  /** Keep the set width. Without it, the column shares the free space when native find is off. */
  fixed?: boolean
  numeric?: boolean
  sticky?: boolean
  skeleton?: ColumnSkeletonVariant
  /**
   * The text that the cell shows, for native find. Needed for a cell that draws more than the plain value (a formatted
   * number, a name with a handle). Without it the index holds `String(row.getValue(columnId))`.
   */
  findText?: (row: Row<TData>) => string
}

/** The class names and the style that every cell of one column shares: header, body, skeleton and overlay. */
export type ColumnCell = { className: string; style: Record<string, string> }

export const metaOf = <TData extends object>(column: { columnDef: { meta?: unknown } }): ColumnMeta<TData> =>
  (column.columnDef.meta ?? {}) as ColumnMeta<TData>
