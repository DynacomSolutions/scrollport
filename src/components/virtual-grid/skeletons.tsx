import { memo } from 'react'
import type { Column } from '@tanstack/react-table'
import { INERT_ATTR } from '../../scrollport/platform'
import type { RowLayout } from './columnLayout'
import { metaOf, type ColumnCell, type ColumnMeta, type ColumnSkeletonVariant } from './types'

const TEXT_WIDTHS = [68, 54, 78, 62, 84, 58, 72, 48] as const
const NUMERIC_WIDTHS = [46, 58, 40, 64, 52, 44] as const
const PILL_WIDTHS = [62, 74, 56, 68] as const
const USER_PRIMARY_WIDTHS = [64, 74, 58, 70, 62] as const
const USER_SECONDARY_WIDTHS = [48, 56, 42, 52, 46] as const
const CARD_LABEL_WIDTHS = [36, 44, 32, 48, 40, 38] as const

/** A skeleton says nothing to assistive technology and takes no focus. */
const DECOR = { 'aria-hidden': true, ...INERT_ATTR } as const

const widthOf = (widths: readonly number[], rowSeed: number, colSeed: number) => ({
  width: `${widths[Math.abs(rowSeed * 7 + colSeed * 3) % widths.length]}%`,
})

const variantOf = (meta: ColumnMeta): ColumnSkeletonVariant => meta.skeleton ?? (meta.numeric ? 'numeric' : 'text')

type ContentProps = { variant: ColumnSkeletonVariant; rowSeed: number; colSeed: number; card?: boolean }

function SkeletonContent({ variant, rowSeed, colSeed, card = false }: ContentProps) {
  if (variant === 'user') {
    return (
      <span className={`skeleton-user-cell${card ? ' skeleton-card-user' : ''}`} {...DECOR}>
        <span className={`skeleton-bone skeleton-avatar${card ? ' skeleton-card-avatar' : ''}`} {...DECOR} />
        <span className="skeleton-user-lines" {...DECOR}>
          <span className="skeleton-bone skeleton-bar skeleton-bar-primary" style={widthOf(USER_PRIMARY_WIDTHS, rowSeed, colSeed)} {...DECOR} />
          <span
            className="skeleton-bone skeleton-bar skeleton-bar-secondary"
            style={widthOf(USER_SECONDARY_WIDTHS, rowSeed, colSeed + 1)}
            {...DECOR}
          />
        </span>
      </span>
    )
  }
  if (variant === 'pill') {
    return (
      <span className={`skeleton-bone skeleton-pill${card ? ' skeleton-card-pill' : ''}`} style={widthOf(PILL_WIDTHS, rowSeed, colSeed)} {...DECOR} />
    )
  }
  const numeric = variant === 'numeric'
  const shape = card ? 'skeleton-card-value' : `skeleton-bar${numeric ? ' skeleton-bar-numeric' : ''}`
  return <span className={`skeleton-bone ${shape}`} style={widthOf(numeric ? NUMERIC_WIDTHS : TEXT_WIDTHS, rowSeed, colSeed)} {...DECOR} />
}

type SkeletonRowProps<TData extends object> = {
  seed: number
  columns: readonly Column<TData, unknown>[]
  cells: readonly ColumnCell[]
  layout: RowLayout
  height: number
  /** The row that this skeleton stands for, when its data is not loaded. */
  rowIndex?: number
  top?: number
  isLast?: boolean
}

function SkeletonRowView<TData extends object>({ seed, columns, cells, layout, height, rowIndex, top, isLast }: SkeletonRowProps<TData>) {
  return (
    <div
      data-skeleton-index={rowIndex}
      data-skeleton-row="true"
      className={`grid-row body-row row-user skeleton-row${rowIndex !== undefined ? ' skeleton-row-unloaded' : ''}${isLast ? ' is-last-row' : ''}`}
      style={{ gridTemplateColumns: layout.gridTemplateColumns, height, top }}
      {...DECOR}
    >
      <div className="edge-col edge-start sticky-edge sticky-edge-start" {...DECOR} />
      <div {...DECOR} />
      {layout.renderCells(
        (key) => (
          <div key={key} {...DECOR} />
        ),
        (index) => (
          <div key={columns[index].id} className={`skeleton-td${cells[index].className}`} style={cells[index].style} {...DECOR}>
            <span className="sticky-surface" {...DECOR}>
              <SkeletonContent variant={variantOf(metaOf(columns[index]))} rowSeed={seed} colSeed={index} />
            </span>
          </div>
        ),
      )}
      <div {...DECOR} />
      <div className="edge-col edge-end sticky-edge sticky-edge-end" {...DECOR} />
    </div>
  )
}

export const SkeletonRow = memo(SkeletonRowView) as typeof SkeletonRowView

type SkeletonCardProps<TData extends object> = {
  seed: number
  fieldCount: number
  columns: readonly Column<TData, unknown>[]
  /** The row that this skeleton stands for, when its data is not loaded. */
  rowIndex?: number
  start?: number
  measureRef?: (el: HTMLElement | null) => void
}

function SkeletonCardView<TData extends object>({ seed, fieldCount, columns, rowIndex, start, measureRef }: SkeletonCardProps<TData>) {
  const placed = start !== undefined
  return (
    <article
      ref={measureRef}
      data-index={rowIndex}
      data-skeleton-index={rowIndex}
      data-skeleton-card="true"
      className={`card-skeleton-item${placed ? ' card-skeleton-virtual-item' : ''}`}
      style={placed ? { transform: `translateY(${start}px)` } : undefined}
      {...DECOR}
    >
      <div className="card-details" {...DECOR}>
        {Array.from({ length: fieldCount }, (_, i) => {
          const meta = columns[i] ? metaOf(columns[i]) : {}
          return (
            <div key={i} className={`card-skeleton-field${meta.numeric ? ' card-field-numeric' : ''}`} {...DECOR}>
              <span className="skeleton-bone skeleton-card-label" style={widthOf(CARD_LABEL_WIDTHS, seed, i)} {...DECOR} />
              <SkeletonContent variant={variantOf(meta)} rowSeed={seed} colSeed={i} card />
            </div>
          )
        })}
      </div>
    </article>
  )
}

export const SkeletonCard = memo(SkeletonCardView) as typeof SkeletonCardView
