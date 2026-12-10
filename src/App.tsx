import './styles.css'
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { ColumnDef, Row, SortingState } from '@tanstack/react-table'
import { generateData, type UserRecord } from './data'
import {
  OmniSearchBar,
  RAW_SEARCH_PILL_ID,
  type OmniSearchColumn,
  type OmniSearchPill,
  type OmniSearchState,
} from './components/OmniSearchBar'
import { VirtualGridTable, type ColumnMeta, type TableDisplayMode } from './components/VirtualGridTable'
import type { NativeFind } from './scrollport/core'
import { IndexedText } from './scrollport/react'
import { publishFindTest } from './demo/findTest'

type TableRow = {
  id: string
  recordId: number
  rowType: 'department' | 'user'
  department: string
  username: string
  avatarUrl: string
  fullName: string
  email: string
  role: string
  country: string
  city: string
  status: UserRecord['status']
  plan: UserRecord['plan']
  signupDate: string
  lastLoginAt: string
  website: string
  profileUrl: string
  company: string
  orders: number
  sessions: number
  conversionRate: number
  revenue: number
  balance: number
  mrr: number
  arr: number
  expense: number
  score: number
  ticketsOpen: number
  renewalDate: string
  userCount: number
  subRows?: TableRow[]
}

type NumericColumnKey =
  | 'recordId'
  | 'orders'
  | 'sessions'
  | 'conversionRate'
  | 'revenue'
  | 'balance'
  | 'mrr'
  | 'arr'
  | 'expense'
  | 'score'
  | 'ticketsOpen'

const NUMERIC_COLUMNS: NumericColumnKey[] = [
  'recordId',
  'orders',
  'sessions',
  'conversionRate',
  'revenue',
  'balance',
  'mrr',
  'arr',
  'expense',
  'score',
  'ticketsOpen',
]

const CURRENCY_COLUMNS: NumericColumnKey[] = ['revenue', 'balance', 'mrr', 'arr', 'expense']
const TABLE_ID = 'users'
const ASYNC_HYDRATION_THRESHOLD = 5_000
const EMPTY_RECORDS: UserRecord[] = []

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
})

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const integerFormatter = new Intl.NumberFormat('en-US')

// Dates repeat a lot (a day, a minute), and the find index formats every row, so the formatted text is kept.
const dateCache = new Map<string, string>()
const dateTimeCache = new Map<string, string>()

function formatDate(value: string) {
  let text = dateCache.get(value)
  if (text === undefined) {
    text = dateFormatter.format(new Date(value))
    dateCache.set(value, text)
  }
  return text
}

function formatDateTime(value: string) {
  let text = dateTimeCache.get(value)
  if (text === undefined) {
    text = dateTimeFormatter.format(new Date(value))
    dateTimeCache.set(value, text)
  }
  return text
}

const hostCache = new Map<string, string>()

function hostOf(url: string) {
  let host = hostCache.get(url)
  if (host === undefined) {
    host = new URL(url).host
    hostCache.set(url, host)
  }
  return host
}

/** Rows of the demo. The table draws only the rows in view, and the find bar reaches all of them. */
// `?rows=N` shrinks the demo (tests and tools): the cost of native find grows with the number of rows.
export const DEMO_ROWS = Math.min(100_000, Math.max(100, Number(new URLSearchParams(window.location.search).get('rows')) || 100_000))

function roundTo(value: number, decimals: number): number {
  const scale = 10 ** decimals
  return Math.round((value + Number.EPSILON) * scale) / scale
}

function getDecimalPlaces(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  const text = value.toString()
  if (!text.includes('.')) {
    return 0
  }
  return text.split('.')[1]?.length ?? 0
}

function toText(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }
  return String(value)
}

function includesInsensitive(value: string, query: string): boolean {
  return value.toLowerCase().includes(query.toLowerCase())
}

export function highlightText(text: string, query: string): ReactNode {
  const source = text ?? ''
  const needle = query.trim()
  if (!needle) {
    return <IndexedText text={source} />
  }
  const lowerSource = source.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const parts: ReactNode[] = []
  let cursor = 0
  let matchIndex = lowerSource.indexOf(lowerNeedle)

  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      parts.push(<IndexedText key={`t${cursor}`} text={source.slice(cursor, matchIndex)} />)
    }
    const end = matchIndex + lowerNeedle.length
    parts.push(<IndexedText key={`${matchIndex}-${end}`} as="mark" className="cell-highlight" text={source.slice(matchIndex, end)} />)
    cursor = end
    matchIndex = lowerSource.indexOf(lowerNeedle, cursor)
  }

  if (cursor < source.length) {
    parts.push(<IndexedText key={`t${cursor}`} text={source.slice(cursor)} />)
  }

  // One inline wrapper keeps the text and the marks in one inline formatting context. Without it, a flex parent
  // makes every piece its own flex item, and native Find cannot match text across the pieces.
  return parts.length > 0 ? <span className="cell-text">{parts}</span> : <IndexedText text={source} />
}

function matchesPill(row: UserRecord, pill: OmniSearchPill, columns: OmniSearchColumn<UserRecord>[]): boolean {
  const column = columns.find((item) => item.id === pill.columnId)
  if (!column) {
    return true
  }
  const currentValue = toText(column.getValue(row))
  if (pill.values && pill.values.length > 0) {
    return pill.values.some((value) => includesInsensitive(currentValue, value))
  }
  return includesInsensitive(currentValue, pill.value)
}

const FILTER_PARAM_KEYS = new Set([
  'department',
  'recordId',
  'username',
  'fullName',
  'email',
  'role',
  'country',
  'city',
  'status',
  'plan',
  'signupDate',
  'lastLoginAt',
  'website',
  'profileUrl',
  'company',
  'orders',
  'sessions',
  'conversionRate',
  'revenue',
  'balance',
  'mrr',
  'arr',
  'expense',
  'score',
  'ticketsOpen',
  'renewalDate',
])

function labelFromColumnId(columnId: string): string {
  if (columnId === 'recordId') {
    return 'ID'
  }
  return columnId
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (text) => text.toUpperCase())
    .trim()
}

function parseSearchStateFromUrl(tableId: string): OmniSearchState {
  const params = new URLSearchParams(window.location.search)
  const fromSearch = (params.get(`${tableId}.search`) ?? '').trim()

  const pills = Array.from(params.entries()).reduce<OmniSearchPill[]>((acc, [key, rawValue]) => {
    if (!key.startsWith(`${tableId}.`)) {
      return acc
    }
    const columnId = key.slice(`${tableId}.`.length)
    if (!FILTER_PARAM_KEYS.has(columnId)) {
      return acc
    }
    const values = rawValue
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    const value = values.join(' OR ')
    if (!value) {
      return acc
    }
    acc.push({
      columnId,
      label: labelFromColumnId(columnId),
      value,
      values: values.length > 1 ? values : undefined,
    })
    return acc
  }, [])

  if (fromSearch && !pills.some((pill) => pill.columnId === RAW_SEARCH_PILL_ID)) {
    return {
      globalQuery: '',
      pills: [...pills, { columnId: RAW_SEARCH_PILL_ID, label: 'Search', value: fromSearch }],
    }
  }

  return {
    globalQuery: '',
    pills,
  }
}

function parseSortingStateFromUrl(tableId: string): SortingState {
  const params = new URLSearchParams(window.location.search)
  const sortParam = (params.get(`${tableId}.sort`) ?? '').trim()
  if (!sortParam) {
    return []
  }

  return sortParam
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [field, direction] = item.split(':')
      if (!field || !direction || !FILTER_PARAM_KEYS.has(field)) {
        return null
      }
      if (direction !== 'asc' && direction !== 'desc') {
        return null
      }
      return { id: field, desc: direction === 'desc' }
    })
    .filter((entry): entry is SortingState[number] => entry !== null)
}

function parseAutoScrollXFromUrl(tableId: string): 'left' | 'right' | 'off' {
  const params = new URLSearchParams(window.location.search)
  const value = (params.get(`${tableId}.xScroll`) ?? '').trim().toLowerCase()
  if (value === 'left' || value === 'right') {
    return value
  }
  return 'off'
}

function parseDisplayModeFromStorage(tableId: string): TableDisplayMode {
  try {
    const raw = window.localStorage.getItem(`table.${tableId}.displayMode`)
    if (raw === 'auto' || raw === 'table' || raw === 'card') {
      return raw
    }
  } catch {
    // Ignore storage errors when localStorage is unavailable.
  }
  return 'auto'
}

function parseAutoScrollXFromStorage(tableId: string): 'left' | 'right' | 'off' {
  try {
    const raw = window.localStorage.getItem(`table.${tableId}.xScroll`)
    if (raw === 'left' || raw === 'right' || raw === 'off') {
      return raw
    }
  } catch {
    // Ignore storage errors when localStorage is unavailable.
  }
  return 'off'
}

function writeSearchStateToUrl(tableId: string, state: OmniSearchState, sorting: SortingState, autoScrollX: 'left' | 'right' | 'off') {
  const params = new URLSearchParams(window.location.search)
  params.delete(`${tableId}.search`)
  params.delete(`${tableId}.sort`)
  params.delete(`${tableId}.xScroll`)
  for (const key of FILTER_PARAM_KEYS) {
    params.delete(`${tableId}.${key}`)
  }

  const rawPills = state.pills.filter((pill) => pill.columnId === RAW_SEARCH_PILL_ID)
  const otherPills = state.pills.filter((pill) => pill.columnId !== RAW_SEARCH_PILL_ID)
  const rawQuery = rawPills[rawPills.length - 1]?.value.trim() ?? ''

  if (rawQuery) {
    params.set(`${tableId}.search`, rawQuery)
  }

  for (const pill of otherPills) {
    if (!FILTER_PARAM_KEYS.has(pill.columnId)) {
      continue
    }
    const values = (pill.values && pill.values.length > 0 ? pill.values : [pill.value]).map((item) => item.trim()).filter(Boolean)
    if (values.length === 0) {
      continue
    }
    params.set(`${tableId}.${pill.columnId}`, values.join(','))
  }

  const validSortEntries = sorting
    .filter((entry) => FILTER_PARAM_KEYS.has(entry.id))
    .map((entry) => `${entry.id}:${entry.desc ? 'desc' : 'asc'}`)
  if (validSortEntries.length > 0) {
    params.set(`${tableId}.sort`, validSortEntries.join(','))
  }

  if (autoScrollX !== 'off') {
    params.set(`${tableId}.xScroll`, autoScrollX)
  }

  const nextQuery = params.toString()
  const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (nextUrl !== currentUrl) {
    window.history.replaceState(null, '', nextUrl)
  }
}

const userTableRowCache = new WeakMap<UserRecord, TableRow>()

function toUserTableRow(user: UserRecord): TableRow {
  let cached = userTableRowCache.get(user)
  if (!cached) {
    cached = {
      ...user,
      id: `user-${user.id}`,
      recordId: user.id,
      rowType: 'user',
      userCount: 1,
    }
    userTableRowCache.set(user, cached)
  }
  return cached
}

function updatePrecision(precisionMap: Record<NumericColumnKey, number>, row: TableRow) {
  for (const key of NUMERIC_COLUMNS) {
    const value = row[key]
    if (typeof value === 'number') {
      const decimals = getDecimalPlaces(value)
      if (decimals > precisionMap[key]) {
        precisionMap[key] = decimals
      }
    }
  }
}

function buildTableModel(records: UserRecord[]): { rows: TableRow[]; numericPrecision: Record<NumericColumnKey, number> } {
  const precisionMap = Object.fromEntries(NUMERIC_COLUMNS.map((key) => [key, 0])) as Record<NumericColumnKey, number>
  const grouped = new Map<string, UserRecord[]>()
  for (const record of records) {
    const bucket = grouped.get(record.department)
    if (bucket) {
      bucket.push(record)
    } else {
      grouped.set(record.department, [record])
    }
  }

  const rows = Array.from(grouped.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([department, users]) => {
      const userCount = users.length
      let totalRevenue = 0
      let totalBalance = 0
      let totalMrr = 0
      let totalArr = 0
      let totalExpense = 0
      let totalOrders = 0
      let totalSessions = 0
      let totalConversionRate = 0
      let totalScore = 0
      let totalTicketsOpen = 0

      users.sort((a, b) => a.username.localeCompare(b.username))
      const subRows: TableRow[] = new Array(userCount)

      for (let i = 0; i < userCount; i += 1) {
        const user = users[i]
        totalRevenue += user.revenue
        totalBalance += user.balance
        totalMrr += user.mrr
        totalArr += user.arr
        totalExpense += user.expense
        totalOrders += user.orders
        totalSessions += user.sessions
        totalConversionRate += user.conversionRate
        totalScore += user.score
        totalTicketsOpen += user.ticketsOpen
        const userRow = toUserTableRow(user)
        updatePrecision(precisionMap, userRow)
        subRows[i] = userRow
      }

      const groupRow: TableRow = {
        id: `department-${department.toLowerCase()}`,
        recordId: 0,
        rowType: 'department',
        department,
        username: '',
        avatarUrl: '',
        fullName: '',
        email: '',
        role: '',
        country: '',
        city: '',
        status: 'Active',
        plan: 'Enterprise',
        signupDate: users[0]?.signupDate ?? new Date().toISOString().slice(0, 10),
        lastLoginAt: users[0]?.lastLoginAt ?? new Date().toISOString(),
        website: '',
        profileUrl: '',
        company: '',
        orders: totalOrders,
        sessions: totalSessions,
        conversionRate: roundTo(totalConversionRate / Math.max(userCount, 1), 4),
        revenue: roundTo(totalRevenue, 2),
        balance: roundTo(totalBalance, 2),
        mrr: roundTo(totalMrr, 2),
        arr: roundTo(totalArr, 2),
        expense: roundTo(totalExpense, 2),
        score: Math.round(totalScore / Math.max(userCount, 1)),
        ticketsOpen: totalTicketsOpen,
        renewalDate: users[0]?.renewalDate ?? new Date().toISOString().slice(0, 10),
        userCount,
        subRows,
      }
      updatePrecision(precisionMap, groupRow)
      return groupRow
    })

  return { rows, numericPrecision: precisionMap }
}

const getTableRowId = (row: TableRow) => row.id
const getTableSubRows = (row: TableRow) => row.subRows
const isDepartmentRow = (row: Row<TableRow>) => row.original.rowType === 'department'
const canDepartmentStick = (row: Row<TableRow>) => row.original.rowType === 'department' && row.getIsExpanded()

function parseThemeFromStorage(): 'dark' | 'light' {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') {
    return 'light'
  }
  try {
    return window.localStorage.getItem('dynacom-theme') === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

function parseForceLoadingFromUrl(): boolean {
  const value = (new URLSearchParams(window.location.search).get('loading') ?? '').trim().toLowerCase()
  return value === '1' || value === 'true'
}

function App({ rowCount = DEMO_ROWS, deferInitialLoad }: { rowCount?: number; deferInitialLoad?: boolean } = {}) {
  const initialSearchState = useMemo(() => parseSearchStateFromUrl(TABLE_ID), [])
  const initialSortingState = useMemo(() => parseSortingStateFromUrl(TABLE_ID), [])
  const initialAutoScrollX = useMemo(() => {
    const fromUrl = parseAutoScrollXFromUrl(TABLE_ID)
    return fromUrl !== 'off' ? fromUrl : parseAutoScrollXFromStorage(TABLE_ID)
  }, [])
  const initialDisplayMode = useMemo(() => parseDisplayModeFromStorage(TABLE_ID), [])
  const forceLoading = useMemo(() => parseForceLoadingFromUrl(), [])
  const shouldDeferHydration = !forceLoading && (deferInitialLoad ?? rowCount >= ASYNC_HYDRATION_THRESHOLD)
  const [hydrated, setHydrated] = useState<{ rowCount: number; records: UserRecord[] } | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>(parseThemeFromStorage)
  const [searchState, setSearchState] = useState<OmniSearchState>(initialSearchState)
  const [sorting, setSorting] = useState<SortingState>(initialSortingState)
  const [autoScrollX, setAutoScrollX] = useState<'left' | 'right' | 'off'>(initialAutoScrollX)
  const [autoScrollXTrigger, setAutoScrollXTrigger] = useState(0)
  const [displayMode, setDisplayMode] = useState<TableDisplayMode>(initialDisplayMode)

  useEffect(() => {
    if (!shouldDeferHydration || hydrated?.rowCount === rowCount) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        timer = null
        setHydrated({ rowCount, records: generateData(rowCount) })
      }, 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [shouldDeferHydration, rowCount, hydrated])

  const syncData = useMemo(
    () => (!forceLoading && !shouldDeferHydration ? generateData(rowCount) : EMPTY_RECORDS),
    [forceLoading, shouldDeferHydration, rowCount],
  )
  const isLoading = forceLoading || (shouldDeferHydration && hydrated?.rowCount !== rowCount)
  const baseData = forceLoading
    ? EMPTY_RECORDS
    : shouldDeferHydration
      ? hydrated?.rowCount === rowCount
        ? hydrated.records
        : EMPTY_RECORDS
      : syncData
  const rawSearchPill = searchState.pills.find((pill) => pill.columnId === RAW_SEARCH_PILL_ID)
  const rawQuery = rawSearchPill?.value.trim() ?? (searchState.pills.length === 0 ? searchState.globalQuery.trim() : '')
  // Kept between renders: a new array each time would filter all rows again (and build the find index again) on every render.
  const fieldPills = useMemo(() => searchState.pills.filter((pill) => pill.columnId !== RAW_SEARCH_PILL_ID), [searchState.pills])
  const nonDepartmentPills = useMemo(() => fieldPills.filter((pill) => pill.columnId !== 'department'), [fieldPills])
  const hasActiveSearch = searchState.globalQuery.trim().length > 0 || searchState.pills.length > 0

  const omniColumns = useMemo<OmniSearchColumn<UserRecord>[]>(() => {
    const statusSet = new Set<string>()
    const planSet = new Set<string>()
    const departmentSet = new Set<string>()
    const countrySet = new Set<string>()
    const citySet = new Set<string>()
    for (const row of baseData) {
      statusSet.add(row.status)
      planSet.add(row.plan)
      departmentSet.add(row.department)
      countrySet.add(row.country)
      citySet.add(row.city)
    }
    const statusOptions = Array.from(statusSet).sort((a, b) => a.localeCompare(b))
    const planOptions = Array.from(planSet).sort((a, b) => a.localeCompare(b))
    const departmentOptions = Array.from(departmentSet).sort((a, b) => a.localeCompare(b))
    const countryOptions = Array.from(countrySet).sort((a, b) => a.localeCompare(b))
    const cityOptions = Array.from(citySet).sort((a, b) => a.localeCompare(b))

    return [
      { id: 'department', label: 'Department', kind: 'enum', enumOptions: departmentOptions, getValue: (row) => row.department },
      { id: 'recordId', label: 'ID', kind: 'number', getValue: (row) => row.id },
      { id: 'username', label: 'User', kind: 'text', getValue: (row) => row.username },
      { id: 'fullName', label: 'Full Name', kind: 'text', getValue: (row) => row.fullName },
      { id: 'email', label: 'Email', kind: 'text', getValue: (row) => row.email },
      { id: 'role', label: 'Role', kind: 'text', getValue: (row) => row.role },
      { id: 'country', label: 'Country', kind: 'enum', enumOptions: countryOptions, getValue: (row) => row.country },
      { id: 'city', label: 'City', kind: 'enum', enumOptions: cityOptions, getValue: (row) => row.city },
      { id: 'status', label: 'Status', kind: 'enum', enumOptions: statusOptions, getValue: (row) => row.status },
      { id: 'plan', label: 'Plan', kind: 'enum', enumOptions: planOptions, getValue: (row) => row.plan },
      { id: 'signupDate', label: 'Signup Date', kind: 'date', getValue: (row) => row.signupDate },
      { id: 'lastLoginAt', label: 'Last Login', kind: 'date', getValue: (row) => row.lastLoginAt },
      { id: 'website', label: 'Website', kind: 'text', getValue: (row) => row.website },
      { id: 'profileUrl', label: 'Profile Link', kind: 'text', getValue: (row) => row.profileUrl },
      { id: 'company', label: 'Company', kind: 'text', getValue: (row) => row.company },
      { id: 'orders', label: 'Orders', kind: 'number', getValue: (row) => row.orders },
      { id: 'sessions', label: 'Sessions', kind: 'number', getValue: (row) => row.sessions },
      { id: 'conversionRate', label: 'Conv. Rate', kind: 'number', getValue: (row) => row.conversionRate },
      { id: 'revenue', label: 'Revenue', kind: 'number', getValue: (row) => row.revenue },
      { id: 'balance', label: 'Balance', kind: 'number', getValue: (row) => row.balance },
      { id: 'mrr', label: 'MRR', kind: 'number', getValue: (row) => row.mrr },
      { id: 'arr', label: 'ARR', kind: 'number', getValue: (row) => row.arr },
      { id: 'expense', label: 'Expense', kind: 'number', getValue: (row) => row.expense },
      { id: 'score', label: 'Score', kind: 'number', getValue: (row) => row.score },
      { id: 'ticketsOpen', label: 'Tickets', kind: 'number', getValue: (row) => row.ticketsOpen },
      { id: 'renewalDate', label: 'Renewal', kind: 'date', getValue: (row) => row.renewalDate },
    ]
  }, [baseData])

  const filteredBaseData = useMemo(() => {
    const global = rawQuery.toLowerCase()
    if (!global && fieldPills.length === 0) {
      return baseData
    }

    return baseData.filter((row) => {
      const matchesGlobal =
        !global || omniColumns.some((column) => includesInsensitive(toText(column.getValue(row)), global))

      if (!matchesGlobal) {
        return false
      }

      return fieldPills.every((pill) => matchesPill(row, pill, omniColumns))
    })
  }, [baseData, fieldPills, omniColumns, rawQuery])
  const usersCountLabel = isLoading
    ? 'Loading...'
    : filteredBaseData.length === baseData.length
      ? integerFormatter.format(baseData.length)
      : `${integerFormatter.format(filteredBaseData.length)} / ${integerFormatter.format(baseData.length)}`

  const { rows: data, numericPrecision } = useMemo(() => buildTableModel(filteredBaseData), [filteredBaseData])
  const departmentIdsWithSubrowMatch = useMemo(() => {
    if (!hasActiveSearch) {
      return new Set<string>()
    }

    const global = rawQuery.toLowerCase()
    const hasGlobal = global.length > 0
    const hasNonDepartmentPillFilters = nonDepartmentPills.length > 0
    const matchingDepartmentIds = new Set<string>()

    for (const row of filteredBaseData) {
      const departmentId = `department-${row.department.toLowerCase()}`
      if (matchingDepartmentIds.has(departmentId)) {
        continue
      }
      const matchesGlobalSubrowField =
        hasGlobal && omniColumns.some((column) => column.id !== 'department' && includesInsensitive(toText(column.getValue(row)), global))
      const matchesNonDepartmentPills =
        hasNonDepartmentPillFilters && nonDepartmentPills.every((pill) => matchesPill(row, pill, omniColumns))

      if (matchesGlobalSubrowField || matchesNonDepartmentPills) {
        matchingDepartmentIds.add(departmentId)
        if (matchingDepartmentIds.size >= data.length) {
          break
        }
      }
    }

    return matchingDepartmentIds
  }, [data.length, filteredBaseData, hasActiveSearch, nonDepartmentPills, omniColumns, rawQuery])

  const autoExpandedRowIds = useMemo(
    () =>
      hasActiveSearch
        ? data
            .filter((row) => row.rowType === 'department' && row.userCount > 0 && departmentIdsWithSubrowMatch.has(row.id))
            .map((row) => row.id)
        : [],
    [data, departmentIdsWithSubrowMatch, hasActiveSearch],
  )

  const numberFormatters = useMemo(() => {
    const byKey = {} as Record<NumericColumnKey, Intl.NumberFormat>
    for (const key of NUMERIC_COLUMNS) {
      const digits = numericPrecision[key]
      byKey[key] = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
    }
    return byKey
  }, [numericPrecision])

  const currencyFormatters = useMemo(() => {
    const byKey = {} as Record<(typeof CURRENCY_COLUMNS)[number], Intl.NumberFormat>
    for (const key of CURRENCY_COLUMNS) {
      const digits = numericPrecision[key]
      byKey[key] = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
    }
    return byKey
  }, [numericPrecision])

  // One entry per column. `text` is the text that the cell shows: the cell draws it with IndexedText, and the native find
  // index holds the same text (`meta.findText`). Both read `text`, so they cannot differ.
  const columns = useMemo<ColumnDef<TableRow>[]>(() => {
    type Spec = {
      key: keyof TableRow & string
      header: string
      size: number
      minSize: number
      meta?: Partial<ColumnMeta<TableRow>>
      text: (row: TableRow) => string
      cell?: (row: Row<TableRow>, text: string) => ReactNode
    }
    const summary = (label: string) => <IndexedText className="summary-label" text={label} />
    const num = (key: NumericColumnKey) => (row: TableRow) => numberFormatters[key].format(Number(row[key]))
    const money = (key: (typeof CURRENCY_COLUMNS)[number]) => (row: TableRow) => currencyFormatters[key].format(Number(row[key]))
    const isGroup = (row: Row<TableRow>) => row.original.rowType === 'department'
    const specs: Spec[] = [
      {
        key: 'department',
        header: 'Department',
        size: 260,
        minSize: 220,
        meta: { fixed: true, minPx: 220, sticky: true },
        text: (row) => (row.rowType === 'department' ? `${row.department} ${row.userCount} users` : row.department),
        cell: (row) =>
          isGroup(row) ? (
            <button
              className="group-toggle"
              type="button"
              aria-expanded={row.getIsExpanded()}
              aria-label={`${row.original.department} ${row.original.userCount} users`}
              onClick={row.getToggleExpandedHandler()}
            >
              <span className={`chevron${row.getIsExpanded() ? ' is-open' : ''}`} aria-hidden="true" {...{ inert: '' as unknown as boolean }} />
              <span className="group-label">
                <strong>{highlightText(row.original.department, rawQuery)}</strong>
                {' '}
                <IndexedText className="group-count" text={`${row.original.userCount} users`} />
              </span>
            </button>
          ) : (
            <span className="subrow-indent">{highlightText(row.original.department, rawQuery)}</span>
          ),
      },
      {
        key: 'recordId',
        header: 'ID',
        size: 90,
        minSize: 70,
        meta: { fixed: true, numeric: true, minPx: 70 },
        text: (row) => (row.rowType === 'department' ? '-' : numberFormatters.recordId.format(row.recordId)),
        cell: (row, text) => (isGroup(row) ? <IndexedText text="-" /> : highlightText(text, rawQuery)),
      },
      {
        key: 'username',
        header: 'User',
        size: 260,
        minSize: 220,
        meta: { fixed: true, minPx: 220, sticky: true, skeleton: 'user' },
        text: (row) => (row.rowType === 'department' ? 'Department Summary' : `@${row.username} ${row.fullName}`),
        cell: (row) =>
          isGroup(row) ? (
            summary('Department Summary')
          ) : (
            <div className="user-cell">
              <img src={row.original.avatarUrl} alt="" loading="lazy" />
              <div className="user-text">
                <span className="user-primary">{highlightText(`@${row.original.username}`, rawQuery)}</span>
                {' '}
                <span className="user-secondary">{highlightText(row.original.fullName, rawQuery)}</span>
              </div>
            </div>
          ),
      },
      {
        key: 'email',
        header: 'Email',
        size: 240,
        minSize: 220,
        meta: { minPx: 220 },
        text: (row) => row.email,
        cell: (row, text) =>
          isGroup(row) ? null : (
            <span className="email-cell" title={text}>
              {highlightText(text, rawQuery)}
            </span>
          ),
      },
      { key: 'role', header: 'Role', size: 190, minSize: 180, meta: { minPx: 180 }, text: (row) => row.role },
      { key: 'country', header: 'Country', size: 170, minSize: 160, meta: { minPx: 160 }, text: (row) => row.country },
      { key: 'city', header: 'City', size: 140, minSize: 130, meta: { minPx: 130 }, text: (row) => row.city },
      {
        key: 'status',
        header: 'Status',
        size: 130,
        minSize: 120,
        meta: { minPx: 120, skeleton: 'pill' },
        text: (row) => (row.rowType === 'department' ? 'Mixed' : row.status),
        cell: (row, text) =>
          isGroup(row) ? (
            summary('Mixed')
          ) : (
            <span className={`pill pill-${row.original.status.toLowerCase()}`}>{highlightText(text, rawQuery)}</span>
          ),
      },
      {
        key: 'plan',
        header: 'Plan',
        size: 140,
        minSize: 120,
        meta: { minPx: 120, skeleton: 'pill' },
        text: (row) => (row.rowType === 'department' ? 'Mixed' : row.plan),
        cell: (row, text) =>
          isGroup(row) ? summary('Mixed') : <span className="pill pill-plan">{highlightText(text, rawQuery)}</span>,
      },
      {
        key: 'signupDate',
        header: 'Signup Date',
        size: 150,
        minSize: 130,
        meta: { minPx: 130, numeric: true },
        text: (row) => formatDate(row.signupDate),
      },
      {
        key: 'lastLoginAt',
        header: 'Last Login',
        size: 210,
        minSize: 190,
        meta: { minPx: 190, numeric: true },
        text: (row) => formatDateTime(row.lastLoginAt),
      },
      {
        key: 'website',
        header: 'Website',
        size: 230,
        minSize: 210,
        meta: { minPx: 210 },
        text: (row) => (row.rowType === 'department' ? '-' : hostOf(row.website)),
        cell: (row, text) =>
          isGroup(row) ? (
            summary('-')
          ) : (
            <a href={row.original.website} target="_blank" rel="noreferrer" className="link-cell">
              {highlightText(text, rawQuery)}
            </a>
          ),
      },
      {
        key: 'profileUrl',
        header: 'Profile Link',
        size: 160,
        minSize: 130,
        meta: { minPx: 130 },
        text: (row) => (row.rowType === 'department' ? '-' : 'Open profile'),
        cell: (row, text) =>
          isGroup(row) ? (
            summary('-')
          ) : (
            <a href={row.original.profileUrl} target="_blank" rel="noreferrer" className="link-cell">
              {highlightText(text, rawQuery)}
            </a>
          ),
      },
      { key: 'company', header: 'Company', size: 200, minSize: 180, meta: { minPx: 180 }, text: (row) => row.company },
      { key: 'orders', header: 'Orders', size: 110, minSize: 100, meta: { minPx: 100, numeric: true }, text: num('orders') },
      { key: 'sessions', header: 'Sessions', size: 120, minSize: 110, meta: { minPx: 110, numeric: true }, text: num('sessions') },
      {
        key: 'conversionRate',
        header: 'Conv. Rate',
        size: 130,
        minSize: 120,
        meta: { minPx: 120, numeric: true },
        text: (row) => `${numberFormatters.conversionRate.format(Number(row.conversionRate))}%`,
      },
      { key: 'revenue', header: 'Revenue', size: 150, minSize: 130, meta: { minPx: 130, numeric: true }, text: money('revenue') },
      { key: 'balance', header: 'Balance', size: 150, minSize: 130, meta: { minPx: 130, numeric: true }, text: money('balance') },
      { key: 'mrr', header: 'MRR', size: 140, minSize: 120, meta: { minPx: 120, numeric: true }, text: money('mrr') },
      { key: 'arr', header: 'ARR', size: 150, minSize: 130, meta: { minPx: 130, numeric: true }, text: money('arr') },
      { key: 'expense', header: 'Expense', size: 150, minSize: 130, meta: { minPx: 130, numeric: true }, text: money('expense') },
      { key: 'score', header: 'Score', size: 100, minSize: 90, meta: { minPx: 90, numeric: true }, text: num('score') },
      { key: 'ticketsOpen', header: 'Tickets', size: 110, minSize: 100, meta: { minPx: 100, numeric: true }, text: num('ticketsOpen') },
      {
        key: 'renewalDate',
        header: 'Renewal',
        size: 150,
        minSize: 130,
        meta: { minPx: 130, numeric: true },
        text: (row) => formatDate(row.renewalDate),
      },
    ]
    return specs.map<ColumnDef<TableRow>>((spec) => ({
      accessorKey: spec.key,
      header: spec.header,
      minSize: spec.minSize,
      size: spec.size,
      meta: { ...spec.meta, findText: (row: Row<TableRow>) => spec.text(row.original) } satisfies ColumnMeta<TableRow>,
      cell: ({ row }) => (spec.cell ? spec.cell(row, spec.text(row.original)) : highlightText(spec.text(row.original), rawQuery)),
    }))
  }, [currencyFormatters, numberFormatters, rawQuery])

  useEffect(() => {
    writeSearchStateToUrl(TABLE_ID, searchState, sorting, autoScrollX)
  }, [autoScrollX, searchState, sorting])

  useEffect(() => {
    try {
      window.localStorage.setItem(`table.${TABLE_ID}.displayMode`, displayMode)
    } catch {
      // Ignore storage errors when localStorage is unavailable.
    }
  }, [displayMode])

  useEffect(() => {
    try {
      window.localStorage.setItem(`table.${TABLE_ID}.xScroll`, autoScrollX)
    } catch {
      // Ignore storage errors when localStorage is unavailable.
    }
  }, [autoScrollX])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      window.localStorage.setItem('dynacom-theme', theme)
    } catch {
      // Ignore storage errors when localStorage is unavailable.
    }
  }, [theme])

  const onFind = useCallback((find: NativeFind | null) => publishFindTest(find), [])

  const displayModeIcon = displayMode === 'table' ? '▦' : displayMode === 'card' ? '▤' : '◌'
  const xScrollIcon = autoScrollX === 'left' ? '⬅' : autoScrollX === 'right' ? '➡' : '↔'
  const toggleTheme = () => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))
  const closeDropdown = (event: MouseEvent<HTMLButtonElement>) => {
    const details = event.currentTarget.closest('details')
    if (details) {
      details.removeAttribute('open')
    }
  }

  return (
    <div className="app-shell users-page">
      <section className="users-section">
        <header className="users-toolbar">
          <div className="users-heading">
            <h1 className="users-title">
              <span className="users-title-accent">Scrollport</span>
            </h1>
            <span className="users-count">{usersCountLabel}</span>
          </div>

          <div className="search-toolbar">
            <OmniSearchBar<UserRecord> columns={omniColumns} onChange={setSearchState} initialState={initialSearchState} />
            <div className="toolbar-dropdowns">
              <details className="icon-dropdown">
                <summary className="icon-dropdown-trigger" aria-label="Display mode" title="Display mode">
                  <span>{displayModeIcon}</span>
                </summary>
                <div className="icon-dropdown-menu" role="menu" aria-label="Display mode options">
                  <button type="button" className={displayMode === 'auto' ? 'is-selected' : undefined} onClick={(event) => { setDisplayMode('auto'); closeDropdown(event) }}>
                    ◌ Auto
                  </button>
                  <button type="button" className={displayMode === 'table' ? 'is-selected' : undefined} onClick={(event) => { setDisplayMode('table'); closeDropdown(event) }}>
                    ▦ Table
                  </button>
                  <button type="button" className={displayMode === 'card' ? 'is-selected' : undefined} onClick={(event) => { setDisplayMode('card'); closeDropdown(event) }}>
                    ▤ Card
                  </button>
                </div>
              </details>

              <details className="icon-dropdown">
                <summary className="icon-dropdown-trigger" aria-label="Horizontal auto scroll" title="Horizontal auto scroll">
                  <span>{xScrollIcon}</span>
                </summary>
                <div className="icon-dropdown-menu" role="menu" aria-label="Horizontal auto scroll options">
                  <button type="button" className={autoScrollX === 'off' ? 'is-selected' : undefined} onClick={(event) => { setAutoScrollX('off'); closeDropdown(event) }}>
                    ↔ Off
                  </button>
                  <button type="button" className={autoScrollX === 'left' ? 'is-selected' : undefined} onClick={(event) => { setAutoScrollX('left'); setAutoScrollXTrigger((n) => n + 1); closeDropdown(event) }}>
                    ⬅ Left
                  </button>
                  <button type="button" className={autoScrollX === 'right' ? 'is-selected' : undefined} onClick={(event) => { setAutoScrollX('right'); setAutoScrollXTrigger((n) => n + 1); closeDropdown(event) }}>
                    ➡ Right
                  </button>
                </div>
              </details>

              <button
                type="button"
                className="icon-dropdown-trigger theme-toggle-button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {theme === 'dark' ? (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </header>

        <div className="users-table-slot">
          <VirtualGridTable<TableRow>
            tableId={TABLE_ID}
            data={data}
            columns={columns}
            displayMode={displayMode}
            sorting={sorting}
            onSortingChange={setSorting}
            autoScrollX={autoScrollX}
            autoScrollXTrigger={autoScrollXTrigger}
            getRowId={getTableRowId}
            getSubRows={getTableSubRows}
            isSubheaderRow={isDepartmentRow}
            canSubheaderStick={canDepartmentStick}
            autoExpandedRowIds={autoExpandedRowIds}
            nativeFind
            defaultExpanded
            isLoading={isLoading}
            onFind={onFind}
          />
        </div>
      </section>
    </div>
  )
}

export default App
