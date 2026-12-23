import { generateData, type UserRecord } from '../data'

/** A user record as it is, or the summary row of a department, which has `subRows`. */
export type TableRow = Omit<UserRecord, 'id'> & { id: number | string; userCount?: number; subRows?: UserRecord[] }

export const isDepartment = (row: TableRow) => row.subRows !== undefined
export const departmentId = (department: string) => `department-${department.toLowerCase()}`
export const rowIdOf = (row: TableRow) => (isDepartment(row) ? String(row.id) : `user-${row.id}`)

/** The records of the demo in table order: department, then username. A filter keeps this order. */
export function loadRecords(rowCount: number): UserRecord[] {
  const { compare } = new Intl.Collator()
  return generateData(rowCount).sort((a, b) => compare(a.department, b.department) || compare(a.username, b.username))
}

function roundTo(value: number, decimals: number): number {
  const scale = 10 ** decimals
  return Math.round((value + Number.EPSILON) * scale) / scale
}

function summaryOf(department: string, users: UserRecord[]): TableRow {
  const sum = (key: 'orders' | 'sessions' | 'conversionRate' | 'revenue' | 'balance' | 'mrr' | 'arr' | 'expense' | 'score' | 'ticketsOpen') =>
    users.reduce((total, user) => total + user[key], 0)
  return {
    id: departmentId(department),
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
    signupDate: users[0].signupDate,
    lastLoginAt: users[0].lastLoginAt,
    website: '',
    profileUrl: '',
    company: '',
    orders: sum('orders'),
    sessions: sum('sessions'),
    conversionRate: roundTo(sum('conversionRate') / users.length, 4),
    revenue: roundTo(sum('revenue'), 2),
    balance: roundTo(sum('balance'), 2),
    mrr: roundTo(sum('mrr'), 2),
    arr: roundTo(sum('arr'), 2),
    expense: roundTo(sum('expense'), 2),
    score: Math.round(sum('score') / users.length),
    ticketsOpen: sum('ticketsOpen'),
    renewalDate: users[0].renewalDate,
    userCount: users.length,
    subRows: users,
  }
}

/** One summary row for each department. `records` are in the order of `loadRecords`. */
export function groupRecords(records: readonly UserRecord[]): TableRow[] {
  const groups = new Map<string, UserRecord[]>()
  for (const record of records) {
    const users = groups.get(record.department)
    if (users) users.push(record)
    else groups.set(record.department, [record])
  }
  return [...groups].map(([department, users]) => summaryOf(department, users))
}
