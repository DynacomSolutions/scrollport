import type { UserRecord } from '../data'

export const NUMERIC_KEYS = [
  'id',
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
] as const satisfies readonly (keyof UserRecord)[]
export type NumericKey = (typeof NUMERIC_KEYS)[number]

const MONEY_KEYS: ReadonlySet<NumericKey> = new Set(['revenue', 'balance', 'mrr', 'arr', 'expense'])

function memoText(format: (value: string) => string): (value: string) => string {
  const cache = new Map<string, string>()
  return (value) => {
    let text = cache.get(value)
    if (text === undefined) {
      text = format(value)
      cache.set(value, text)
    }
    return text
  }
}

// A date without a time is the same day everywhere, so it is formatted in UTC. A login is a moment, in local time.
const dateFormatter = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: '2-digit', timeZone: 'UTC' })
const dateTimeFormatter = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })

// Dates repeat a lot (a day, a minute), and the find index formats every row, so the formatted text is kept.
export const formatDate = memoText((value) => dateFormatter.format(new Date(value)))
export const formatDateTime = memoText((value) => dateTimeFormatter.format(new Date(value)))

/** The address of a link from the data, or `undefined` when it is not a web address (for example `javascript:`). */
export function webUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch {
    return undefined
  }
}

export const hostOf = memoText((value) => {
  const url = webUrl(value)
  return url ? new URL(url).host : value
})

const decimalsOf = (value: number) => (Number.isFinite(value) ? (String(value).split('.')[1]?.length ?? 0) : 0)

export type NumberFormat = (key: NumericKey, value: number) => string

/** Number formats with the decimals that the records need. They stay the same for each filter of the same records. */
export function numberFormatOf(records: readonly UserRecord[]): NumberFormat {
  const formats = Object.fromEntries(
    NUMERIC_KEYS.map((key) => {
      const digits = records.reduce((max, record) => Math.max(max, decimalsOf(record[key])), 0)
      const money: Intl.NumberFormatOptions = MONEY_KEYS.has(key) ? { style: 'currency', currency: 'USD' } : {}
      const intl = new Intl.NumberFormat('en-US', { ...money, minimumFractionDigits: digits, maximumFractionDigits: digits })
      const symbol = MONEY_KEYS.has(key) ? '$' : ''
      const unit = key === 'conversionRate' ? '%' : ''
      return [
        key,
        (value: number) => {
          // `Intl` is slow for a search in 100,000 rows. It is needed only when the value must be rounded.
          if (!Number.isFinite(value) || Math.abs(value) >= 1e15 || decimalsOf(value) > digits) return intl.format(value) + unit
          const [whole, fraction] = Math.abs(value).toFixed(digits).split('.')
          const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ',')
          return `${value < 0 ? '-' : ''}${symbol}${grouped}${fraction ? `.${fraction}` : ''}${unit}`
        },
      ]
    }),
  ) as Record<NumericKey, (value: number) => string>
  return (key, value) => formats[key](value)
}
