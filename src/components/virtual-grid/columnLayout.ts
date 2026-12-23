import type { ReactNode } from 'react'

/**
 * The px width of each column. `sizes` are the set widths. When the view is wider than the table, the flexible columns share
 * the free space, so every part of the table uses the same px widths.
 */
export function columnWidths(sizes: readonly number[], flexible: readonly boolean[], available: number): number[] {
  const free = Math.floor(available - sizes.reduce((sum, size) => sum + size, 0))
  const count = flexible.filter(Boolean).length
  if (free <= 0 || count === 0) return [...sizes]
  const share = Math.floor(free / count)
  let rest = free - share * count
  return sizes.map((size, i) => {
    if (!flexible[i]) return size
    const extra = rest > 0 ? 1 : 0
    rest -= extra
    return size + share + extra
  })
}

/** Columns that lie next to each other and belong together, for example under one group header. */
export type ColumnSpan = { key: string; first: number; last: number; tracks: number; gapBefore: boolean }

export type RowLayout = {
  gridTemplateColumns: string
  /** One entry for each drawn column, with a gap element where columns in between are not drawn. */
  renderCells: (gap: (key: string) => ReactNode, render: (index: number) => ReactNode) => ReactNode[]
  /** Neighbours with the same key as one span. */
  spans: (keyOf: (index: number) => string) => ColumnSpan[]
}

/**
 * The grid of a row that draws the columns `indices`. A column that is not drawn leaves space: a gap track of its width keeps
 * the drawn columns on their places (a column between two drawn columns, for example under the sticky columns).
 */
export function rowLayout(indices: readonly number[], starts: readonly number[], widths: readonly number[], total: number, gutter: number): RowLayout {
  const endOf = (index: number) => starts[index] + widths[index]
  const gapBefore = (position: number) => (position === 0 ? 0 : Math.max(0, starts[indices[position]] - endOf(indices[position - 1])))
  const first = indices[0]
  const last = indices[indices.length - 1]
  const tracks = indices.flatMap((index, position) => {
    const gap = gapBefore(position)
    return gap > 0 ? [`${gap}px`, `${widths[index]}px`] : [`${widths[index]}px`]
  })
  const leftPad = first === undefined ? 0 : starts[first]
  const rightPad = last === undefined ? 0 : total - endOf(last)
  return {
    gridTemplateColumns: `${gutter}px ${leftPad}px ${tracks.join(' ')} ${rightPad}px ${gutter}px`,
    renderCells: (gap, render) =>
      indices.flatMap((index, position) => (gapBefore(position) > 0 ? [gap(`gap-${index}`), render(index)] : [render(index)])),
    spans: (keyOf) => {
      const out: ColumnSpan[] = []
      let key: string | null = null
      indices.forEach((index, position) => {
        const next = keyOf(index)
        const gap = gapBefore(position) > 0 ? 1 : 0
        if (next === key) {
          const span = out[out.length - 1]
          span.last = index
          span.tracks += 1 + gap
        } else {
          out.push({ key: next, first: index, last: index, tracks: 1, gapBefore: gap > 0 })
        }
        key = next
      })
      return out
    },
  }
}
