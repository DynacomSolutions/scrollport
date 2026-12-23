import type { SortingState } from '@tanstack/react-table'
import { RAW_SEARCH_PILL_ID, type OmniSearchColumn, type OmniSearchPill, type OmniSearchState } from '../components/OmniSearchBar'
import type { UserRecord } from '../data'
import { foldText } from '../scrollport/text'
import { formatDate, formatDateTime, hostOf, type NumberFormat } from './format'
import { departmentId } from './tableModel'

/** `shown` is the text that the table shows, when it differs from the value. A search matches both. */
export type SearchColumn = OmniSearchColumn<UserRecord> & { shown?: (row: UserRecord) => string }

const ENUM_IDS = ['department', 'country', 'city', 'status', 'plan'] as const
const isEnumId = (id: string) => (ENUM_IDS as readonly string[]).includes(id)

export function searchColumnsOf(records: readonly UserRecord[], number: NumberFormat): SearchColumn[] {
  const optionsOf = (id: (typeof ENUM_IDS)[number]) => [...new Set<string>(records.map((row) => row[id]))].sort((a, b) => a.localeCompare(b))
  const option = (id: (typeof ENUM_IDS)[number], label: string): SearchColumn => ({ id, label, kind: 'enum', enumOptions: optionsOf(id), getValue: (row) => row[id] })
  const text = (id: keyof UserRecord, label: string, shown?: (row: UserRecord) => string): SearchColumn => ({ id, label, kind: 'text', getValue: (row) => row[id], shown })
  const count = (id: Parameters<NumberFormat>[0], label: string): SearchColumn => ({
    id: id === 'id' ? 'recordId' : id,
    label,
    kind: 'number',
    getValue: (row) => row[id],
    shown: (row) => number(id, row[id]),
  })
  return [
    option('department', 'Department'),
    count('id', 'ID'),
    text('username', 'User', (row) => `@${row.username} ${row.fullName}`),
    text('fullName', 'Full Name'),
    text('email', 'Email'),
    text('role', 'Role'),
    option('country', 'Country'),
    option('city', 'City'),
    option('status', 'Status'),
    option('plan', 'Plan'),
    { ...text('signupDate', 'Signup Date', (row) => formatDate(row.signupDate)), kind: 'date' },
    { ...text('lastLoginAt', 'Last Login', (row) => formatDateTime(row.lastLoginAt)), kind: 'date' },
    text('website', 'Website', (row) => hostOf(row.website)),
    text('profileUrl', 'Profile Link'),
    text('company', 'Company'),
    count('orders', 'Orders'),
    count('sessions', 'Sessions'),
    count('conversionRate', 'Conv. Rate'),
    count('revenue', 'Revenue'),
    count('balance', 'Balance'),
    count('mrr', 'MRR'),
    count('arr', 'ARR'),
    count('expense', 'Expense'),
    count('score', 'Score'),
    count('ticketsOpen', 'Tickets'),
    { ...text('renewalDate', 'Renewal', (row) => formatDate(row.renewalDate)), kind: 'date' },
  ]
}

type Matcher = (row: UserRecord, column: SearchColumn) => boolean

/** Matches a row when its cell has one of the values. The text of the cell is made once for all values. */
function matcherOf(values: readonly string[]): Matcher {
  const needles = [...new Set(values.map((value) => foldText(value.trim())))]
  // A word is never in a number format.
  const numberNeedles = needles.filter((needle) => /^[\d\s$,.%-]+$/.test(needle))
  return (row, column) => {
    const value = foldText(String(column.getValue(row) ?? ''))
    if (needles.some((needle) => value.includes(needle))) return true
    const shownNeedles = column.kind === 'number' ? numberNeedles : needles
    if (!column.shown || shownNeedles.length === 0) return false
    const shown = foldText(column.shown(row))
    return shownNeedles.some((needle) => shown.includes(needle))
  }
}

/** The filter of one field. A list has few different values, so each of them is checked once. */
function filterOf(column: SearchColumn, values: readonly string[]): (row: UserRecord) => boolean {
  const matches = matcherOf(values)
  if (column.kind !== 'enum') return (row) => matches(row, column)
  const known = new Map<unknown, boolean>()
  return (row) => {
    const value = column.getValue(row)
    let result = known.get(value)
    if (result === undefined) known.set(value, (result = matches(row, column)))
    return result
  }
}

const valuesOf = (pill: OmniSearchPill) => (pill.values?.length ? pill.values : [pill.value]).map((value) => value.trim()).filter(Boolean)

/** The text that all fields are searched for. */
export const rawQueryOf = (state: OmniSearchState) => state.pills.find((pill) => pill.columnId === RAW_SEARCH_PILL_ID)?.value.trim() ?? ''

export type SearchResult = {
  records: readonly UserRecord[]
  /** The groups to open: they hold a match that is not the name of the group. */
  openIds: string[]
}

export function searchRecords(records: readonly UserRecord[], state: OmniSearchState, columns: readonly SearchColumn[]): SearchResult {
  const query = rawQueryOf(state)
  const filters = state.pills.flatMap((pill) => {
    const column = columns.find((item) => item.id === pill.columnId)
    const values = valuesOf(pill)
    return column && values.length > 0 ? [{ column, matches: filterOf(column, values) }] : []
  })
  if (!query && filters.length === 0) return { records, openIds: [] }

  const matchesQuery = matcherOf([query])
  const found = records.filter(
    (row) => filters.every(({ matches }) => matches(row)) && (!query || columns.some((column) => matchesQuery(row, column))),
  )

  const inGroup = columns.filter((column) => column.id !== 'department')
  const opensAll = filters.some(({ column }) => column.id !== 'department')
  const open = new Set<string>()
  for (const row of found) {
    if (open.has(row.department)) continue
    if (opensAll || (query && inGroup.some((column) => matchesQuery(row, column)))) open.add(row.department)
  }
  return { records: found, openIds: [...open].map(departmentId) }
}

export type ScrollX = 'left' | 'right' | 'off'
export type UrlState = { search: OmniSearchState; sorting: SortingState; scrollX: ScrollX }

const FIELD_LABELS: Readonly<Record<string, string>> = Object.fromEntries(searchColumnsOf([], () => '').map((column) => [column.id, column.label]))
const isField = (id: string) => Object.hasOwn(FIELD_LABELS, id)

/** Read the state of a table. Each value of a filter is its own parameter: `users.status=Active&users.status=Pending`. */
export function readUrl(tableId: string, query: string): UrlState {
  const params = new URLSearchParams(query)
  const of = (name: string) => (params.get(`${tableId}.${name}`) ?? '').trim()

  const pills = Object.keys(FIELD_LABELS).flatMap((columnId): OmniSearchPill[] => {
    const all = params.getAll(`${tableId}.${columnId}`)
    // Old links hold all options of a list in one parameter, with commas.
    const values = [...new Set((isEnumId(columnId) ? all.flatMap((value) => value.split(',')) : all).map((value) => value.trim()).filter(Boolean))]
    if (values.length === 0) return []
    const isList = isEnumId(columnId) || values.length > 1
    return [{ columnId, label: FIELD_LABELS[columnId], value: values.join(' OR '), values: isList ? values : undefined }]
  })
  if (of('search')) pills.push({ columnId: RAW_SEARCH_PILL_ID, label: 'Search', value: of('search') })

  const sorting = of('sort')
    .split(',')
    .map((item) => item.trim().split(':'))
    .filter(([id, direction]) => isField(id) && (direction === 'asc' || direction === 'desc'))
    // A field sorts once: a second entry has no effect on the order, but each entry costs time.
    .filter(([id], index, all) => all.findIndex((entry) => entry[0] === id) === index)
    .map(([id, direction]) => ({ id, desc: direction === 'desc' }))

  const scrollX = of('xScroll').toLowerCase()
  return { search: { globalQuery: '', pills }, sorting, scrollX: scrollX === 'left' || scrollX === 'right' ? scrollX : 'off' }
}

/** The query string with the new state of the table. It keeps the parameters of others. */
export function writeUrl(tableId: string, query: string, { search, sorting, scrollX }: UrlState): string {
  const params = new URLSearchParams(query)
  for (const name of ['search', 'sort', 'xScroll', ...Object.keys(FIELD_LABELS)]) params.delete(`${tableId}.${name}`)

  if (rawQueryOf(search)) params.set(`${tableId}.search`, rawQueryOf(search))
  for (const pill of search.pills) {
    if (isField(pill.columnId)) for (const value of valuesOf(pill)) params.append(`${tableId}.${pill.columnId}`, value)
  }
  const sort = sorting.filter((entry) => isField(entry.id)).map((entry) => `${entry.id}:${entry.desc ? 'desc' : 'asc'}`)
  if (sort.length > 0) params.set(`${tableId}.sort`, sort.join(','))
  if (scrollX !== 'off') params.set(`${tableId}.xScroll`, scrollX)
  return params.toString()
}
