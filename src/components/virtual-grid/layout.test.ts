import { describe, expect, it } from 'vitest'
import { columnWidths, rowLayout } from './columnLayout'
import { stickyGroups, stickyIndexAt } from './stickyGroups'

describe('columnWidths', () => {
  it('shares the free space between the flexible columns, in whole px, without a rest', () => {
    const widths = columnWidths([100, 100, 100], [false, true, true], 401)
    expect(widths).toEqual([100, 151, 150])
    expect(widths.reduce((a, b) => a + b)).toBe(401)
  })

  it('keeps the set widths without free space or without a flexible column', () => {
    expect(columnWidths([100, 200], [true, true], 250)).toEqual([100, 200])
    expect(columnWidths([100, 200], [false, false], 900)).toEqual([100, 200])
  })
})

describe('rowLayout', () => {
  const layout = rowLayout([0, 2, 3], [0, 100, 200, 300, 400], [100, 100, 100, 100, 100], 500, 10)

  it('leaves the space of the columns that are not drawn', () => {
    expect(layout.gridTemplateColumns).toBe('10px 0px 100px 100px 100px 100px 100px 10px')
  })

  it('joins neighbours with one key, and says where a gap lies', () => {
    expect(layout.spans((i) => (i < 3 ? 'a' : 'b'))).toEqual([
      { key: 'a', first: 0, last: 2, tracks: 3, gapBefore: false },
      { key: 'b', first: 3, last: 3, tracks: 1, gapBefore: false },
    ])
    expect(layout.spans((i) => (i < 2 ? 'a' : 'b'))).toEqual([
      { key: 'a', first: 0, last: 0, tracks: 1, gapBefore: false },
      { key: 'b', first: 2, last: 3, tracks: 2, gapBefore: true },
    ])
  })
})

describe('sticky groups', () => {
  it('ends the range of a group at the next group, also when that one cannot stick', () => {
    const groups = stickyGroups([
      { index: 0, depth: 0, sticks: true },
      { index: 5, depth: 0, sticks: false },
      { index: 6, depth: 0, sticks: true },
    ])
    expect([0, 4, 5, 6, 90].map((row) => stickyIndexAt(groups, row * 10, 10))).toEqual([0, 0, -1, 6, 6])
    expect(stickyIndexAt([], 50, 10)).toBe(-1)
  })

  it('keeps the outer group over a nested group that cannot stick', () => {
    const groups = stickyGroups([
      { index: 0, depth: 0, sticks: true },
      { index: 3, depth: 1, sticks: false },
      { index: 9, depth: 0, sticks: false },
    ])
    expect([3, 8, 9].map((row) => stickyIndexAt(groups, row * 10, 10))).toEqual([0, 0, -1])
  })
})
