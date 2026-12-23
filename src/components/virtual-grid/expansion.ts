import { useCallback, useMemo, useState } from 'react'
import type { ExpandedState, Row, Updater } from '@tanstack/react-table'
import { loadExpansion, saveExpansion, useStoredState } from './storedState'

type Overrides = ReadonlyMap<string, boolean>
const NONE: Overrides = new Map()

/**
 * Which group rows are open. The user state is a default plus the rows that the user changed, so a hidden group keeps its
 * state, and one collapse saves one ID. `autoIds` (the groups of a search result) are open until the user closes them. That
 * choice ends with the search, and it does not change the saved state.
 */
export function useExpansion(storageKey: string, defaultExpanded: boolean, autoIds: readonly string[] | undefined) {
  const load = useCallback((key: string) => loadExpansion(key, defaultExpanded), [defaultExpanded])
  const [saved, setSaved] = useStoredState(storageKey, load, saveExpansion)
  const auto = useMemo(() => new Set(autoIds), [autoIds])
  const [autoOverrides, setAutoOverrides] = useState(NONE)
  if (auto.size === 0 && autoOverrides.size > 0) setAutoOverrides(NONE)

  const isExpanded = useCallback(
    (id: string) => (auto.has(id) ? (autoOverrides.get(id) ?? true) : (saved.overrides.get(id) ?? saved.base)),
    [auto, autoOverrides, saved],
  )
  // `getIsRowExpanded` answers for each row. The table needs only a new, non-empty state value to build its rows again.
  const state = useMemo<ExpandedState>(() => ({ '': isExpanded('') }), [isExpanded])

  const change = <TData>(updater: Updater<ExpandedState>, rows: readonly Row<TData>[]) => {
    const setAll = (value: ExpandedState) => {
      setSaved({ base: value === true, overrides: value === true ? NONE : new Map(Object.entries(value)) })
      setAutoOverrides(new Map([...auto].map((id) => [id, value === true || Boolean(value[id])])))
    }
    if (typeof updater !== 'function') return setAll(updater)

    const expandable = rows.filter((row) => row.getCanExpand())
    const before = Object.fromEntries(expandable.filter((row) => isExpanded(row.id)).map((row) => [row.id, true]))
    const after = updater(before)
    if (after === true) return setAll(after)

    const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((id) => Boolean(before[id]) !== Boolean(after[id]))
      .map((id) => [id, Boolean(after[id])] as const)
    const savedChanges = changes.filter(([id]) => !auto.has(id))
    if (savedChanges.length < changes.length) {
      setAutoOverrides((prev) => new Map([...prev, ...changes.filter(([id]) => auto.has(id))]))
    }
    if (savedChanges.length > 0) {
      setSaved((prev) => {
        const overrides = new Map([...prev.overrides, ...savedChanges])
        // The first storage format listed every row. Rows without children need no entry.
        if (overrides.size > expandable.length) for (const row of rows) if (!row.getCanExpand()) overrides.delete(row.id)
        for (const [id, open] of overrides) if (open === prev.base) overrides.delete(id)
        return { base: prev.base, overrides }
      })
    }
  }

  return { isExpanded, state, change }
}
