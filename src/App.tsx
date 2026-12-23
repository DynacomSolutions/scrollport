import './styles.css'
import { useCallback, useDeferredValue, useEffect, useMemo, useState, type MouseEvent } from 'react'
import type { Row, SortingState } from '@tanstack/react-table'
import { OmniSearchBar } from './components/OmniSearchBar'
import { VirtualGridTable, type TableDisplayMode } from './components/VirtualGridTable'
import type { UserRecord } from './data'
import { columnsOf } from './demo/columns'
import { publishFindTest } from './demo/findTest'
import { numberFormatOf } from './demo/format'
import { HighlightQuery } from './demo/highlight'
import { rawQueryOf, readUrl, searchColumnsOf, searchRecords, writeUrl, type ScrollX } from './demo/search'
import { groupRecords, isDepartment, loadRecords, rowIdOf, type TableRow } from './demo/tableModel'
import type { NativeFind } from './scrollport/core'

const TABLE_ID = 'users'
const DEMO_ROWS = 100_000
const ASYNC_LOAD_ROWS = 5_000
const NO_RECORDS: UserRecord[] = []
const integerFormatter = new Intl.NumberFormat('en-US')

const subRowsOf = (row: TableRow) => row.subRows
const isDepartmentRow = (row: Row<TableRow>) => isDepartment(row.original)
const canDepartmentStick = (row: Row<TableRow>) => row.getIsExpanded()

/** `?rows=N` shrinks the demo (tests and tools): the cost of native find grows with the number of rows. */
function rowCountFromUrl(): number {
  const rows = Number(new URLSearchParams(window.location.search).get('rows'))
  return Math.min(DEMO_ROWS, Math.max(100, rows || DEMO_ROWS))
}

function readStorage<T extends string>(key: string, values: readonly T[], fallback: T): T {
  try {
    const saved = window.localStorage.getItem(key)
    return values.find((value) => value === saved) ?? fallback
  } catch {
    return fallback
  }
}

/** Save a choice of the user. Blocked storage is not an error. */
function useSavedChoice(key: string, value: string) {
  useEffect(() => {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // Ignore storage errors when localStorage is unavailable.
    }
  }, [key, value])
}

function useRecords(rowCount: number, isAsync: boolean, isBlocked: boolean): UserRecord[] | null {
  const [loaded, setLoaded] = useState<{ rowCount: number; records: UserRecord[] } | null>(null)
  const isReady = loaded?.rowCount === rowCount
  useEffect(() => {
    if (isBlocked || !isAsync || isReady) return
    let timer: ReturnType<typeof setTimeout> | undefined
    // The browser paints the skeleton first.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setLoaded({ rowCount, records: loadRecords(rowCount) }), 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [isBlocked, isAsync, isReady, rowCount])
  const direct = useMemo(() => (isBlocked || isAsync ? null : loadRecords(rowCount)), [isBlocked, isAsync, rowCount])
  return direct ?? (isReady && !isBlocked ? loaded.records : null)
}

type Option<T extends string> = { value: T; icon: string; label: string }

const DISPLAY_OPTIONS: Option<TableDisplayMode>[] = [
  { value: 'auto', icon: '◌', label: 'Auto' },
  { value: 'table', icon: '▦', label: 'Table' },
  { value: 'card', icon: '▤', label: 'Card' },
]
const SCROLL_OPTIONS: Option<ScrollX>[] = [
  { value: 'off', icon: '↔', label: 'Off' },
  { value: 'left', icon: '⬅', label: 'Left' },
  { value: 'right', icon: '➡', label: 'Right' },
]

type OptionMenuProps<T extends string> = { label: string; options: Option<T>[]; value: T; onSelect: (value: T) => void }

function OptionMenu<T extends string>({ label, options, value, onSelect }: OptionMenuProps<T>) {
  const select = (event: MouseEvent<HTMLButtonElement>, next: T) => {
    const details = event.currentTarget.closest('details')
    onSelect(next)
    details?.removeAttribute('open')
    details?.querySelector('summary')?.focus()
  }
  return (
    <details className="icon-dropdown">
      <summary className="icon-dropdown-trigger" aria-label={label} title={label}>
        <span>{options.find((option) => option.value === value)?.icon}</span>
      </summary>
      <div className="icon-dropdown-menu" role="group" aria-label={`${label} options`}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            className={option.value === value ? 'is-selected' : undefined}
            onClick={(event) => select(event, option.value)}
          >
            {option.icon} {option.label}
          </button>
        ))}
      </div>
    </details>
  )
}

function App({ rowCount: rowCountProp, deferInitialLoad }: { rowCount?: number; deferInitialLoad?: boolean } = {}) {
  const [initial] = useState(() => {
    const url = readUrl(TABLE_ID, window.location.search)
    const loading = (new URLSearchParams(window.location.search).get('loading') ?? '').trim().toLowerCase()
    return { ...url, rowCount: rowCountFromUrl(), forceLoading: loading === '1' || loading === 'true' }
  })
  const rowCount = rowCountProp ?? initial.rowCount
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.dataset.theme === 'light' ? 'light' : readStorage('dynacom-theme', ['dark', 'light'], 'dark'),
  )
  const [searchState, setSearchState] = useState(initial.search)
  const [sorting, setSorting] = useState<SortingState>(initial.sorting)
  const [autoScrollX, setAutoScrollX] = useState<ScrollX>(() =>
    initial.scrollX !== 'off' ? initial.scrollX : readStorage(`table.${TABLE_ID}.xScroll`, ['left', 'right'], 'off' as ScrollX),
  )
  const [autoScrollXTrigger, setAutoScrollXTrigger] = useState(0)
  const [displayMode, setDisplayMode] = useState(() => readStorage<TableDisplayMode>(`table.${TABLE_ID}.displayMode`, ['auto', 'table', 'card'], 'auto'))

  const records = useRecords(rowCount, deferInitialLoad ?? rowCount >= ASYNC_LOAD_ROWS, initial.forceLoading)
  const isLoading = records === null
  const allRecords = records ?? NO_RECORDS

  const numberFormat = useMemo(() => numberFormatOf(allRecords), [allRecords])
  const columns = useMemo(() => columnsOf(numberFormat), [numberFormat])
  const searchColumns = useMemo(() => searchColumnsOf(allRecords, numberFormat), [allRecords, numberFormat])

  // The search bar draws first. The table follows in a render that a new key can replace.
  const appliedSearch = useDeferredValue(searchState)
  const { records: found, openIds } = useMemo(() => searchRecords(allRecords, appliedSearch, searchColumns), [allRecords, appliedSearch, searchColumns])
  const data = useMemo(() => groupRecords(found), [found])

  const total = integerFormatter.format(allRecords.length)
  const usersCountLabel = isLoading ? 'Loading...' : found.length === allRecords.length ? total : `${integerFormatter.format(found.length)} / ${total}`

  useEffect(() => {
    const { pathname, search, hash } = window.location
    const query = writeUrl(TABLE_ID, search, { search: searchState, sorting, scrollX: autoScrollX })
    const next = `${pathname}${query ? `?${query}` : ''}${hash}`
    if (next !== `${pathname}${search}${hash}`) window.history.replaceState(null, '', next)
  }, [autoScrollX, searchState, sorting])

  useSavedChoice(`table.${TABLE_ID}.displayMode`, displayMode)
  useSavedChoice(`table.${TABLE_ID}.xScroll`, autoScrollX)
  useSavedChoice('dynacom-theme', theme)
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  const onFind = useCallback((find: NativeFind | null) => publishFindTest(find), [])
  const toggleTheme = () => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))
  const selectScrollX = (value: ScrollX) => {
    setAutoScrollX(value)
    setAutoScrollXTrigger((n) => n + 1)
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
            <OmniSearchBar columns={searchColumns} onChange={setSearchState} initialState={initial.search} />
            <div className="toolbar-dropdowns">
              <OptionMenu label="Display mode" options={DISPLAY_OPTIONS} value={displayMode} onSelect={setDisplayMode} />
              <OptionMenu label="Horizontal auto scroll" options={SCROLL_OPTIONS} value={autoScrollX} onSelect={selectScrollX} />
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
          <HighlightQuery.Provider value={rawQueryOf(appliedSearch)}>
            <VirtualGridTable<TableRow>
              tableId={TABLE_ID}
              ariaLabel="Users"
              data={data}
              columns={columns}
              displayMode={displayMode}
              sorting={sorting}
              onSortingChange={setSorting}
              autoScrollX={autoScrollX}
              autoScrollXTrigger={autoScrollXTrigger}
              getRowId={rowIdOf}
              getSubRows={subRowsOf}
              isSubheaderRow={isDepartmentRow}
              canSubheaderStick={canDepartmentStick}
              autoExpandedRowIds={openIds}
              nativeFind
              defaultExpanded
              isLoading={isLoading}
              onFind={onFind}
            />
          </HighlightQuery.Provider>
        </div>
      </section>
    </div>
  )
}

export default App
