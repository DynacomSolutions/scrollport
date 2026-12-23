/** A group row, and the group row that sticks while this one is the last at or above the top of the view (`-1`: none). */
export type StickyGroup = { index: number; stickyIndex: number }

/**
 * The group rows in row order. A group that cannot stick (a collapsed one) ends the range of the group before it. A nested
 * group that cannot stick leaves the place to the group around it.
 */
export function stickyGroups(groups: Iterable<{ index: number; depth: number; sticks: boolean }>): StickyGroup[] {
  const out: StickyGroup[] = []
  const open: { depth: number; stickyIndex: number }[] = []
  for (const { index, depth, sticks } of groups) {
    while (open.length > 0 && open[open.length - 1].depth >= depth) open.pop()
    const stickyIndex = sticks ? index : (open[open.length - 1]?.stickyIndex ?? -1)
    open.push({ depth, stickyIndex })
    out.push({ index, stickyIndex })
  }
  return out
}

/** The row index of the group that sticks at `top`, a distance from the first row, or `-1`. */
export function stickyIndexAt(groups: readonly StickyGroup[], top: number, rowHeight: number): number {
  let lo = 0
  let hi = groups.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (groups[mid].index * rowHeight <= top) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best >= 0 ? groups[best].stickyIndex : -1
}
