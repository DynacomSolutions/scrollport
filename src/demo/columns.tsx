import type { ReactNode } from 'react'
import type { ColumnDef, Row } from '@tanstack/react-table'
import type { ColumnMeta } from '../components/VirtualGridTable'
import type { UserRecord } from '../data'
import { INERT_ATTR } from '../scrollport/platform'
import { IndexedText } from '../scrollport/react'
import { formatDate, formatDateTime, hostOf, webUrl, type NumberFormat, type NumericKey } from './format'
import { Highlight } from './highlight'
import { isDepartment, type TableRow } from './tableModel'

/** One entry per column. `text` is the text that the cell shows, and the find index holds the same text (`meta.findText`). */
type Spec = {
  key: Exclude<keyof UserRecord, 'id'> | 'recordId'
  header: string
  size: number
  minSize: number
  meta?: Omit<ColumnMeta<TableRow>, 'findText'>
  text: (row: TableRow) => string
  /** The text of a department row, when it is not a value. */
  summary?: string
  cell?: (row: Row<TableRow>, text: string) => ReactNode
}

const linkCell = (key: 'website' | 'profileUrl') => (row: Row<TableRow>, text: string) => {
  const href = webUrl(row.original[key])
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="link-cell">
      <Highlight text={text} />
    </a>
  ) : (
    <Highlight text={text} />
  )
}

function GroupToggle({ row }: { row: Row<TableRow> }) {
  const users = `${row.original.userCount} users`
  return (
    <button
      className="group-toggle"
      type="button"
      aria-expanded={row.getIsExpanded()}
      aria-label={`${row.original.department} ${users}`}
      onClick={row.getToggleExpandedHandler()}
    >
      <span className={`chevron${row.getIsExpanded() ? ' is-open' : ''}`} aria-hidden="true" {...INERT_ATTR} />
      <span className="group-label">
        <strong>
          <Highlight text={row.original.department} />
        </strong>{' '}
        <IndexedText className="group-count" text={users} />
      </span>
    </button>
  )
}

/** The columns of the demo. They depend only on the number format, so a search or a filter keeps them. */
export function columnsOf(number: NumberFormat): ColumnDef<TableRow>[] {
  const text = (key: 'email' | 'role' | 'country' | 'city' | 'company', header: string, size: number, minSize: number): Spec => ({
    key,
    header,
    size,
    minSize,
    text: (row) => row[key],
  })
  const numeric = (key: Exclude<NumericKey, 'id'>, header: string, size: number, minSize: number): Spec => ({
    key,
    header,
    size,
    minSize,
    meta: { numeric: true },
    text: (row) => number(key, row[key]),
  })
  const pill = (key: 'status' | 'plan', header: string, size: number, classOf: (row: TableRow) => string): Spec => ({
    key,
    header,
    size,
    minSize: 120,
    meta: { skeleton: 'pill' },
    summary: 'Mixed',
    text: (row) => row[key],
    cell: (row, value) => (
      <span className={`pill ${classOf(row.original)}`}>
        <Highlight text={value} />
      </span>
    ),
  })
  const date = (key: 'signupDate' | 'renewalDate', header: string): Spec => ({
    key,
    header,
    size: 150,
    minSize: 130,
    meta: { numeric: true },
    text: (row) => formatDate(row[key]),
  })

  const specs: Spec[] = [
    {
      key: 'department',
      header: 'Department',
      size: 260,
      minSize: 220,
      meta: { fixed: true, sticky: true },
      text: (row) => (isDepartment(row) ? `${row.department} ${row.userCount} users` : row.department),
      cell: (row, value) =>
        isDepartment(row.original) ? (
          <GroupToggle row={row} />
        ) : (
          <span className="subrow-indent">
            <Highlight text={value} />
          </span>
        ),
    },
    { key: 'recordId', header: 'ID', size: 90, minSize: 70, meta: { fixed: true, numeric: true }, summary: '-', text: (row) => number('id', Number(row.id)) },
    {
      key: 'username',
      header: 'User',
      size: 260,
      minSize: 220,
      meta: { fixed: true, sticky: true, skeleton: 'user' },
      summary: 'Department Summary',
      text: (row) => `@${row.username} ${row.fullName}`,
      cell: (row) => (
        <div className="user-cell">
          <img src={row.original.avatarUrl} alt="" loading="lazy" />
          <div className="user-text">
            <span className="user-primary">
              <span dir="ltr">
                <Highlight text={`@${row.original.username}`} />
              </span>
            </span>{' '}
            <span className="user-secondary">
              <Highlight text={row.original.fullName} />
            </span>
          </div>
        </div>
      ),
    },
    {
      ...text('email', 'Email', 240, 220),
      cell: (row, value) =>
        isDepartment(row.original) ? null : (
          <span className="email-cell" title={value}>
            <Highlight text={value} />
          </span>
        ),
    },
    text('role', 'Role', 190, 180),
    text('country', 'Country', 170, 160),
    text('city', 'City', 140, 130),
    pill('status', 'Status', 130, (row) => `pill-${row.status.toLowerCase()}`),
    pill('plan', 'Plan', 140, () => 'pill-plan'),
    date('signupDate', 'Signup Date'),
    { key: 'lastLoginAt', header: 'Last Login', size: 210, minSize: 190, meta: { numeric: true }, text: (row) => formatDateTime(row.lastLoginAt) },
    { key: 'website', header: 'Website', size: 230, minSize: 210, summary: '-', text: (row) => hostOf(row.website), cell: linkCell('website') },
    { key: 'profileUrl', header: 'Profile Link', size: 160, minSize: 130, summary: '-', text: () => 'Open profile', cell: linkCell('profileUrl') },
    text('company', 'Company', 200, 180),
    numeric('orders', 'Orders', 120, 100),
    numeric('sessions', 'Sessions', 135, 110),
    numeric('conversionRate', 'Conv. Rate', 145, 120),
    numeric('revenue', 'Revenue', 165, 130),
    numeric('balance', 'Balance', 150, 130),
    numeric('mrr', 'MRR', 140, 120),
    numeric('arr', 'ARR', 150, 130),
    numeric('expense', 'Expense', 150, 130),
    numeric('score', 'Score', 100, 90),
    numeric('ticketsOpen', 'Tickets', 110, 100),
    date('renewalDate', 'Renewal'),
  ]

  return specs.map(({ key, header, size, minSize, meta, text: valueText, summary, cell }): ColumnDef<TableRow> => {
    const summaryOf = (row: TableRow) => (isDepartment(row) ? summary : undefined)
    const textOf = (row: TableRow) => summaryOf(row) ?? valueText(row)
    return {
      id: key,
      accessorFn: (row) => (key === 'recordId' ? (isDepartment(row) ? 0 : row.id) : row[key]),
      header,
      size,
      minSize,
      meta: { ...meta, findText: (row) => textOf(row.original) } satisfies ColumnMeta<TableRow>,
      cell: ({ row }) => {
        const value = textOf(row.original)
        if (summaryOf(row.original) !== undefined) return <IndexedText className="summary-label" text={value} />
        return cell ? cell(row, value) : <Highlight text={value} />
      },
    }
  })
}
