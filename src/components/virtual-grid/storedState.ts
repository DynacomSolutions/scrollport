import { useCallback, useEffect, useState } from 'react'
import type { ColumnSizingState } from '@tanstack/react-table'

/** Which group rows are open: a default for all rows, and the rows that the user changed. Unknown and hidden rows keep their state. */
export type Expansion = { base: boolean; overrides: ReadonlyMap<string, boolean> }

const NO_OVERRIDES: ReadonlyMap<string, boolean> = new Map()

function read(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null // blocked storage or broken text: use the defaults
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Ignore storage errors when localStorage is unavailable or full.
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const booleansOf = (record: Record<string, unknown>) =>
  new Map(Object.entries(record).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'))

export function loadExpansion(key: string, defaultExpanded: boolean): Expansion {
  const saved = read(key)
  if (saved === true) return { base: true, overrides: NO_OVERRIDES }
  if (!isRecord(saved)) return { base: defaultExpanded, overrides: NO_OVERRIDES }
  if (saved.version === 2 && typeof saved.base === 'boolean') {
    return { base: saved.base, overrides: isRecord(saved.overrides) ? booleansOf(saved.overrides) : NO_OVERRIDES }
  }
  // The first format: a list of every expanded row.
  return { base: false, overrides: booleansOf(saved) }
}

export function saveExpansion(key: string, { base, overrides }: Expansion) {
  write(key, { version: 2, base, overrides: Object.fromEntries(overrides) })
}

export function loadColumnSizing(key: string): ColumnSizingState {
  const saved = read(key)
  if (!isRecord(saved)) return {}
  return Object.fromEntries(
    Object.entries(saved).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0),
  )
}

export const saveColumnSizing: (key: string, value: ColumnSizingState) => void = write

/**
 * State that lives under a storage key. A new key loads its own value during the same render, so one table never writes over
 * the state of another. Only a change by the user is saved. `load` and `save` must be stable for one key.
 */
export function useStoredState<T>(key: string, load: (key: string) => T, save: (key: string, value: T) => void) {
  const [stored, setStored] = useState(() => ({ key, value: load(key), changed: false }))
  let current = stored
  if (stored.key !== key) {
    current = { key, value: load(key), changed: false }
    setStored(current)
  }
  useEffect(() => {
    if (current.changed) save(current.key, current.value)
  }, [current, save])
  const setValue = useCallback((next: T | ((value: T) => T)) => {
    setStored((prev) => {
      const value = typeof next === 'function' ? (next as (value: T) => T)(prev.value) : next
      return Object.is(value, prev.value) ? prev : { key: prev.key, value, changed: true }
    })
  }, [])
  return [current.value, setValue] as const
}
