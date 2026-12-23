import { describe, expect, it } from 'vitest'
import { RAW_SEARCH_PILL_ID, type OmniSearchPill } from '../components/OmniSearchBar'
import { columnsOf } from './columns'
import { formatDate, hostOf, numberFormatOf, webUrl } from './format'
import { WORDS, demoRow } from './rows'
import { readUrl, searchColumnsOf, searchRecords, writeUrl } from './search'
import { groupRecords, loadRecords } from './tableModel'

const records = loadRecords(300)
const number = numberFormatOf(records)
const columns = searchColumnsOf(records, number)
const pill = (columnId: string, ...values: string[]): OmniSearchPill => ({ columnId, label: columnId, value: values.join(' OR '), values })
const find = (...pills: OmniSearchPill[]) => searchRecords(records, { globalQuery: '', pills }, columns)
const search = (value: string) => find({ columnId: RAW_SEARCH_PILL_ID, label: 'Search', value })

describe('search', () => {
  it('BUG-12: matches the text that the table shows and the value behind it', () => {
    const shown = records.filter((row) => formatDate(row.signupDate).startsWith('Nov'))
    expect(shown.length).toBeGreaterThan(0)
    expect(find(pill('signupDate', 'Nov')).records).toEqual(shown)
    expect(find(pill('signupDate', '-11-')).records).toEqual(shown)
    const row = records[7]
    expect(search(number('revenue', row.revenue)).records).toContain(row)
    expect(search(String(row.revenue)).records).toContain(row)
    expect(search(`@${row.username} ${row.fullName}`).records).toEqual([row])
  })

  it('joins the values of one field with OR, and the fields with AND', () => {
    const { records: found } = find(pill('status', 'Active', 'Pending'), pill('city', 'Berlin'))
    expect(found).toEqual(records.filter((row) => row.status !== 'Suspended' && row.city === 'Berlin'))
  })

  it('opens the groups with a match inside, not the groups that match by name', () => {
    expect(find(pill('department', 'Sales')).openIds).toEqual([])
    expect(search('sales').openIds).toContain('department-sales') // the role "Sales Lead"
    expect(find(pill('city', 'Berlin')).openIds.length).toBeGreaterThan(0)
    expect(find().records).toBe(records)
  })

  it('BUG-13: gives the same filters after a reload, with commas and all', () => {
    const state = {
      search: { globalQuery: '', pills: [pill('status', 'Active', 'Pending'), { columnId: 'company', label: 'Company', value: 'Labs, Grid', values: undefined }] },
      sorting: [{ id: 'email', desc: true }],
      scrollX: 'right' as const,
    }
    const url = writeUrl('users', '?rows=300&users.city=Oslo', state)
    expect(url).toContain('rows=300')
    expect(url).not.toContain('Oslo')
    const back = readUrl('users', url)
    expect(back.search.pills.map(({ columnId, value, values }) => [columnId, value, values])).toEqual([
      ['status', 'Active OR Pending', ['Active', 'Pending']],
      ['company', 'Labs, Grid', undefined],
    ])
    expect(back.sorting).toEqual(state.sorting)
    expect(back.scrollX).toBe('right')
  })

  it('reads old links that hold a list in one parameter, and ignores unknown names', () => {
    const { search: state, sorting } = readUrl('users', '?users.status=Active,Pending&users.constructor=x&users.sort=__proto__:asc,city:up')
    expect(state.pills.map((item) => item.values)).toEqual([['Active', 'Pending']])
    expect(sorting).toEqual([])
  })

  it('reads a repeated value or sort field once, so a crafted link stays cheap', () => {
    const query = `?users.city=${'Oslo,'.repeat(500)}Berlin&users.revenue=9&users.revenue=9&users.sort=plan:asc,plan:desc,email:asc,plan:asc`
    const { search: state, sorting } = readUrl('users', query)
    expect(state.pills.map((item) => [item.columnId, item.value])).toEqual([['city', 'Oslo OR Berlin'], ['revenue', '9']])
    expect(sorting).toEqual([{ id: 'plan', desc: false }, { id: 'email', desc: false }])
  })

  it('formats a number once for all values, and checks each list option once', () => {
    let formatted = 0
    const counted = searchColumnsOf(records, (key, value) => (formatted++, number(key, value)))
    const values = Array.from({ length: 50 }, (_, i) => String(99_999_000 + i))
    const run = (...pills: OmniSearchPill[]) => searchRecords(records, { globalQuery: '', pills }, counted)
    expect(run(pill('revenue', ...values)).records).toEqual([])
    expect(formatted).toBe(records.length)

    const city = counted.find((column) => column.id === 'city')!
    let reads = 0
    const folded = { ...city, getValue: (row: (typeof records)[number]) => ({ toString: () => (reads++, row.city) }).toString() }
    expect(searchRecords(records, { globalQuery: '', pills: [pill('city', 'Oslo', 'Berlin')] }, [folded]).records).toEqual(
      records.filter((row) => row.city === 'Oslo' || row.city === 'Berlin'),
    )
    expect(reads).toBeLessThanOrEqual(records.length + city.enumOptions!.length)
  })
})

describe('format', () => {
  it('BUG-15: shows a date on the same day in every time zone', () => {
    expect(formatDate('2026-01-01')).toBe('Jan 01, 2026')
  })

  it('gives the same number text as Intl', () => {
    const intl = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })
    const cents = numberFormatOf([{ ...records[0], revenue: 0.25 }])
    for (const value of [0, 0.5, 7, 999, 1000, 1234.5, -1234.56, 1234567.89, -999999, 12.345, 1.005, 1e15, 2e21, NaN]) {
      expect(cents('revenue', value)).toBe(intl.format(value))
    }
  })

  it('SEC-4: links only to web addresses', () => {
    expect(webUrl('javascript:alert(1)')).toBeUndefined()
    expect(webUrl('data:text/html,x')).toBeUndefined()
    expect(webUrl('no address')).toBeUndefined()
    expect(webUrl('https://www.example.com/a')).toBe('https://www.example.com/a')
    expect(hostOf('no address')).toBe('no address')
  })

  it('SEC-2: uses reserved domains only', () => {
    for (const row of records) expect(hostOf(row.website)).toMatch(/^www\.(example\.com|[a-z]+\.example)$/)
  })
})

describe('table model', () => {
  it('PERF-4: puts the records themselves in the groups', () => {
    const groups = groupRecords(records)
    expect(groups.map((group) => group.department)).toEqual([...new Set(records.map((row) => row.department))])
    expect(groups.flatMap((group) => group.subRows!)).toEqual(records)
    expect(groups[0].subRows![0]).toBe(records[0])
    expect(groups[0].orders).toBe(groups[0].subRows!.reduce((sum, row) => sum + row.orders, 0))
  })

  it('names each search field after a table column', () => {
    expect(columns.filter((column) => column.id !== 'fullName').map((column) => column.id).sort()).toEqual(columnsOf(number).map((column) => column.id).sort())
  })
})

it('ARCH-11: the grid demo uses every word', () => {
  const seen = new Set(Array.from({ length: 5000 }, (_, i) => demoRow(i)).flat())
  for (const word of Object.values(WORDS).flat()) expect(seen).toContain(word)
})
