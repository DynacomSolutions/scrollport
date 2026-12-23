import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditNativeFind } from './audit'
import {
  chunkCount,
  chunkOfRow,
  chunksOfQuery,
  cleanCell,
  cleanLine,
  createNativeFind,
  hitOfSelection,
  rangeOfHit,
  realLine,
  rowAtOffset,
  rowsOfChunk,
  type NativeFind,
  type NativeFindBase,
  type NativeFindOptions,
  type NativeFindSource,
} from './core'

describe('chunk maths', () => {
  it('counts chunks, with a short last chunk', () => {
    expect(chunkCount(100_000, 100)).toBe(1000)
    expect(chunkCount(101, 100)).toBe(2)
    expect(chunkCount(0, 100)).toBe(0)
  })

  it('maps a row to its chunk', () => {
    expect(chunkOfRow(0, 100)).toBe(0)
    expect(chunkOfRow(99, 100)).toBe(0)
    expect(chunkOfRow(100, 100)).toBe(1)
    expect(chunkOfRow(99_999, 100)).toBe(999)
  })

  it('gives the rows of a chunk', () => {
    expect(rowsOfChunk(0, 100_000, 100)).toEqual([0, 100])
    expect(rowsOfChunk(999, 100_000, 100)).toEqual([99_900, 100_000])
    expect(rowsOfChunk(2, 250, 100)).toEqual([200, 250])
  })

  it('finds the row of a text offset by counting line breaks', () => {
    const text = 'a\tb\nccc\tdd\neee'
    expect(rowAtOffset(text, 0, 300)).toBe(300)
    expect(rowAtOffset(text, 4, 300)).toBe(301)
    expect(rowAtOffset(text, 12, 300)).toBe(302)
  })

  it('removes line breaks and tabs cleanly', () => {
    expect(cleanLine('a\r\nb\nc')).toBe('a b c')
    expect(cleanCell('a\tb\r\nc')).toBe('a b c')
    expect(cleanLine(null as unknown as string)).toBe('')
    expect(cleanCell(undefined as unknown as string)).toBe('')
  })

  it('clears only rendered columns in realLine and keeps tab boundaries', () => {
    expect(realLine('c0\tc1\tc2\tc3', [0, 2])).toBe('\tc1\t\tc3')
    expect(realLine('c0\tc1\tc2', null)).toBe('')
    expect(realLine('c0\tc1', [-1, 5, 1])).toBe('c0\t')
  })
})

describe('chunksOfQuery', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => (i === 450 ? 'row needle' : `row ${i}`))
  it('returns the chunks that hold the query', () => {
    expect([...chunksOfQuery(lines, 'needle', 100, 10)!]).toEqual([4])
  })

  it('returns null for an empty query or a query with a space', () => {
    expect(chunksOfQuery(lines, '', 100, 10)).toBeNull()
    expect(chunksOfQuery(lines, 'row needle', 100, 10)).toBeNull()
  })

  it('returns null when the query touches too many chunks or sparse mode is disabled', () => {
    expect(chunksOfQuery(lines, 'row', 100, 3)).toBeNull()
    expect(chunksOfQuery(lines, 'needle', 100, 0)).toBeNull()
    expect(chunksOfQuery(lines, 'needle', 100, -1)).toBeNull()
    expect(chunksOfQuery(lines, 'needle', 100, Number.NaN)).toBeNull()
  })

  it('rejects invalid geometry in chunk helpers', () => {
    expect(() => chunkCount(10, 0)).toThrow(RangeError)
    expect(() => chunkCount(10, -1)).toThrow(RangeError)
    expect(() => chunkCount(10, Number.NaN)).toThrow(RangeError)
    expect(() => chunkCount(-1, 10)).toThrow(RangeError)
    expect(() => chunkCount(1.5, 10)).toThrow(RangeError)
    expect(() => chunkOfRow(5, 0)).toThrow(RangeError)
    expect(() => chunkOfRow(-1, 10)).toThrow(RangeError)
    expect(() => rowsOfChunk(-1, 10, 5)).toThrow(RangeError)
    expect(() => rowsOfChunk(0, 10, 0)).toThrow(RangeError)
    expect(() => chunksOfQuery(lines, 'needle', 0, 10)).toThrow(RangeError)
    expect(() => chunkCount(2 ** 53, 1)).toThrow(RangeError)
    expect(() => chunkCount(10, 2 ** 53)).toThrow(RangeError)
    expect(() => chunkOfRow(2 ** 53, 1)).toThrow(RangeError)
    expect(() => rowsOfChunk(2 ** 53, 10, 1)).toThrow(RangeError)
  })
})

describe('hitOfSelection and rangeOfHit (Firefox holds the hit in the selection)', () => {
  const chunkText = 'alpha\tfoo foo\nbeta\tbar foo\ngamma'
  const rangeIn = (text: string, offset: number, len: number) => {
    const node = document.createTextNode(text)
    document.body.append(node)
    const r = document.createRange()
    r.setStart(node, offset)
    r.setEnd(node, offset + len)
    return r
  }

  it('gives the query, the row, and which match of the row it is', () => {
    expect(hitOfSelection(rangeIn(chunkText, chunkText.indexOf('foo'), 3), chunkText, 10)).toEqual({ query: 'foo', row: 10, nth: 0 })
    expect(hitOfSelection(rangeIn(chunkText, chunkText.indexOf('foo', 10), 3), chunkText, 10)).toEqual({ query: 'foo', row: 10, nth: 1 })
    expect(hitOfSelection(rangeIn(chunkText, chunkText.lastIndexOf('foo'), 3), chunkText, 10)).toEqual({ query: 'foo', row: 11, nth: 0 })
  })

  it('counts matches in already-real columns when fullRowText is supplied (partial-column bands)', () => {
    const fullRow = 'foo one\tfoo two\tbar foo baz foo'
    const partial = realLine(fullRow, [0, 1]) // '\t\tbar foo baz foo'
    const firstInCol2 = partial.indexOf('foo')
    const secondInCol2 = partial.indexOf('foo', firstInCol2 + 3)
    expect(hitOfSelection(rangeIn(partial, firstInCol2, 3), partial, 7, fullRow)).toEqual({ query: 'foo', row: 7, nth: 2 })
    expect(hitOfSelection(rangeIn(partial, secondInCol2, 3), partial, 7, fullRow)).toEqual({ query: 'foo', row: 7, nth: 3 })
  })

  it('ignores a collapsed range and a range that spans a tab or a line break', () => {
    expect(hitOfSelection(rangeIn(chunkText, 2, 0), chunkText, 0)).toBeNull()
    expect(hitOfSelection(rangeIn(chunkText, 3, 4), chunkText, 0)).toBeNull()
  })

  it('finds the same match in the real cells of the row and skips inert elements and row chunks', () => {
    const row = document.createElement('div')
    row.innerHTML =
      '<div><span inert>foo</span>alpha</div><div>foo <mark>foo</mark></div><div>x</div><div data-sp-chunk="0" data-sp-row="0">foo</div>'
    document.body.append(row)
    const second = rangeOfHit(row, 'foo', 1)!
    expect(second.toString()).toBe('foo')
    expect(second.startContainer.parentElement?.tagName).toBe('MARK')
    expect(rangeOfHit(row, 'foo', 2)).toBeNull()
    row.remove()
  })

  it('maps exact UTF-16 source offsets when case folding changes string length (Unicode İX)', () => {
    const row = document.createElement('div')
    row.innerHTML = '<div><span>\u0130X</span></div><div><span>\u0130nee<mark>dle</mark></span></div><div><span>😀foo</span></div>'
    document.body.append(row)

    const hitX = rangeOfHit(row, 'x', 0)!
    expect(hitX).not.toBeNull()
    expect(hitX.collapsed).toBe(false)
    expect(hitX.toString()).toBe('X')

    const hitDottedI = rangeOfHit(row, '\u0130'.toLowerCase(), 0)!
    expect(hitDottedI).not.toBeNull()
    expect(hitDottedI.toString()).toBe('\u0130')

    const hitNeedle = rangeOfHit(row, 'needle', 0)!
    expect(hitNeedle).not.toBeNull()
    expect(hitNeedle.toString()).toBe('needle')

    const hitAfterEmoji = rangeOfHit(row, 'foo', 0)!
    expect(hitAfterEmoji).not.toBeNull()
    expect(hitAfterEmoji.toString()).toBe('foo')

    row.remove()
  })

  it('recovers exact ranges for Greek final sigma across single and split text nodes', () => {
    const row = document.createElement('div')
    row.innerHTML = '<div><span>ΟΣ</span></div><div><span>Ο</span><span>Σ</span></div><div><span>\u0130ΟΣ</span></div>'
    document.body.append(row)

    const first = rangeOfHit(row, 'ΟΣ', 0)!
    expect(first).not.toBeNull()
    expect(first.collapsed).toBe(false)
    expect(first.toString()).toBe('ΟΣ')

    const second = rangeOfHit(row, 'ΟΣ', 1)!
    expect(second).not.toBeNull()
    expect(second.collapsed).toBe(false)
    expect(second.toString()).toBe('ΟΣ')

    const third = rangeOfHit(row, 'ΟΣ', 2)!
    expect(third).not.toBeNull()
    expect(third.collapsed).toBe(false)
    expect(third.toString()).toBe('ΟΣ')

    expect(rangeOfHit(row, 'ΟΣ', 3)).toBeNull()

    // Searching the literal final sigma `Σ` on cells containing `ΟΣ` must also match exact non-collapsed ranges.
    const sigma0 = rangeOfHit(row, 'Σ', 0)!
    expect(sigma0).not.toBeNull()
    expect(sigma0.collapsed).toBe(false)
    expect(sigma0.toString()).toBe('Σ')

    const sigma1 = rangeOfHit(row, 'Σ', 1)!
    expect(sigma1).not.toBeNull()
    expect(sigma1.collapsed).toBe(false)
    expect(sigma1.toString()).toBe('Σ')

    const sigma2 = rangeOfHit(row, 'Σ', 2)!
    expect(sigma2).not.toBeNull()
    expect(sigma2.collapsed).toBe(false)
    expect(sigma2.toString()).toBe('Σ')

    expect(rangeOfHit(row, 'Σ', 3)).toBeNull()
    expect(rangeOfHit(row, 'ς', 0)?.toString()).toBe('Σ')
    expect(rangeOfHit(row, 'σ', 1)?.toString()).toBe('Σ')
    row.remove()
  })

  it('skips hidden descendants and does not join text across block boundaries in rangeOfHit', () => {
    const row = document.createElement('div')
    row.innerHTML =
      '<div><span hidden>X</span><span style="display:none">X</span><span style="visibility:hidden">X</span><span id="vis">X</span></div>' +
      '<div><div style="visibility:hidden"><span id="override" style="visibility:visible">Y</span></div></div>' +
      '<div><div>foo</div><div>bar</div></div>' +
      '<div>baz<br>quz</div>'
    document.body.append(row)

    const hitX = rangeOfHit(row, 'x', 0)!
    expect(hitX).not.toBeNull()
    expect(hitX.startContainer.parentElement?.id).toBe('vis')
    expect(rangeOfHit(row, 'x', 1)).toBeNull()

    const hitY = rangeOfHit(row, 'y', 0)!
    expect(hitY).not.toBeNull()
    expect(hitY.startContainer.parentElement?.id).toBe('override')

    expect(rangeOfHit(row, 'foobar', 0)).toBeNull()
    expect(rangeOfHit(row, 'bar', 0)?.toString()).toBe('bar')
    expect(rangeOfHit(row, 'bazquz', 0)).toBeNull()
    expect(rangeOfHit(row, 'quz', 0)?.toString()).toBe('quz')

    row.remove()
  })
})

describe('createNativeFind', () => {
  const ROWS = 1000
  const RH = 20
  const PER = 100
  const text = (i: number) => (i === 450 || i === 451 ? `row ${i}\tneedle` : `row ${i}\tplain`)
  let scroller: HTMLDivElement
  let host: HTMLDivElement
  let find: NativeFind
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
  const chunk = (k: number) => host.querySelector<HTMLElement>(`[data-sp-chunk="${k}"]:not([data-sp-row])`)
  const select = (k: number, needle: string) => {
    const node = chunk(k)!.firstChild as Text
    const at = node.data.indexOf(needle)
    document.getSelection()!.setBaseAndExtent(node, at, node, at + needle.length)
    document.dispatchEvent(new Event('selectionchange'))
  }
  /** What a caller does for a real band: draw its rows in the band host. */
  const drawBand = (k: number, cells: readonly number[] | null = null, rowCells: (i: number) => readonly string[] = (i) => text(i).split('\t')) => {
    const [first, end] = rowsOfChunk(k, find.rowCount, find.rowsPerChunk)
    const h = find.bandHost(k)
    h.replaceChildren()
    for (let i = first; i < end; i++) {
      const r = document.createElement('div')
      r.setAttribute('data-row', String(i))
      const all = rowCells(i)
      const cols = cells ?? all.map((_, idx) => idx)
      for (const idx of cols) {
        const c = document.createElement('span')
        c.textContent = all[idx] ?? ''
        r.append(c)
      }
      h.append(r)
    }
  }
  const real = (bands: number[]) => {
    for (const k of bands) drawBand(k)
    find.setRealBands(bands)
  }

  beforeEach(() => {
    scroller = document.createElement('div')
    host = document.createElement('div')
    scroller.append(host)
    document.body.append(scroller)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  })

  afterEach(() => {
    find?.destroy()
    scroller.remove()
    vi.restoreAllMocks()
  })

  const make = (extra: Partial<NativeFindBase> & Partial<NativeFindSource> = {}) => {
    const source: NativeFindSource = extra.getRowCells
      ? { getRowCells: extra.getRowCells }
      : { getRowText: extra.getRowText ?? text }
    const base: NativeFindBase = { host, rowCount: ROWS, rowHeight: RH, rowsPerChunk: PER, ...extra }
    return (find = createNativeFind({ ...base, ...source } as NativeFindOptions))
  }

  it('rejects invalid geometry options and ignores invalid band indices in setRealBands', () => {
    expect(() => make({ rowsPerChunk: 0 })).toThrow(RangeError)
    expect(() => make({ rowsPerChunk: -5 })).toThrow(RangeError)
    expect(() => make({ rowsPerChunk: 2.5 })).toThrow(RangeError)
    expect(() => make({ rowsPerChunk: Number.NaN })).toThrow(RangeError)
    expect(() => make({ rowCount: -1 })).toThrow(RangeError)
    expect(() => make({ rowCount: 1.5 })).toThrow(RangeError)
    expect(() => make({ rowHeight: 0 })).toThrow(RangeError)
    expect(() => make({ rowHeight: -10 })).toThrow(RangeError)
    expect(() => make({ rowHeight: Number.NaN })).toThrow(RangeError)
    expect(() => make({ rowHeight: Number.POSITIVE_INFINITY })).toThrow(RangeError)
    expect(() => make({ rowTop: Number.NaN })).toThrow(RangeError)
    expect(() => make({ sparseMaxChunks: -1 })).toThrow(RangeError)
    expect(() => make({ sparseMaxChunks: 1.5 })).toThrow(RangeError)

    make({ rowCount: 20, rowsPerChunk: 10 })
    find.setRealBands([-1, 0, 1.5, Number.NaN, 2, Number.POSITIVE_INFINITY])
    expect([...find.realBands]).toEqual([0])
    expect(() => find.bandHost(-1)).toThrow(RangeError)
    expect(() => find.bandHost(2)).toThrow(RangeError)
    expect(() => find.bandHost(0.5)).toThrow(RangeError)
  })

  it('reports exact built index textLength without phantom trailing separators', () => {
    make({ rowCount: 2, rowsPerChunk: 10, getRowText: (i) => `r${i}` })
    // Single chunk holds "r0\nr1" -> 5 characters.
    expect(find.textLength).toBe(5)
    find.destroy()

    make({ rowCount: 2, rowsPerChunk: 1, getRowText: (i) => `r${i}` })
    // Two chunks hold "r0" and "r1" -> 4 characters.
    expect(find.textLength).toBe(4)
  })

  it('handles rowCount === 0 and empty or null cells cleanly', () => {
    make({ rowCount: 0, rowsPerChunk: 10 })
    expect(find.chunkCount).toBe(0)
    expect(find.attachedChunks).toBe(0)
    find.setRealBands([0])
    expect(find.realBands.size).toBe(0)
    expect(auditNativeFind(find, 'anything')).toMatchObject({ expected: 0, findable: 0, total: 0, missing: [], duplicates: [], corrupt: [] })
    find.reset()
    find.destroy()

    make({
      rowCount: 3,
      rowsPerChunk: 10,
      getRowCells: (i) => (i === 0 ? ['', '', ''] : [null as unknown as string, undefined as unknown as string, `val${i}`]),
    })
    expect(auditNativeFind(find, 'val1')).toMatchObject({ expected: 1, findable: 1, total: 1, missing: [], duplicates: [], corrupt: [] })
  })

  it('puts the text of all rows in the DOM, one line per row, in hidden chunks', () => {
    make()
    expect(find.chunkCount).toBe(10)
    expect(find.attachedChunks).toBe(10)
    const c = chunk(4)!
    expect(c.getAttribute('hidden')).toBe('until-found')
    expect(c.firstChild?.nodeType).toBe(3)
    expect(c.childNodes).toHaveLength(1)
    const lines = (c.firstChild as Text).data.split('\n')
    expect(lines).toHaveLength(100)
    expect(lines[0]).toBe('row 400\tplain')
    expect(lines[50]).toBe('row 450\tneedle')
  })

  it('takes the line of a real band out of the index, and puts it back', () => {
    make()
    const c = chunk(4)!
    real([4])
    expect((c.firstChild as Text).data).toBe('\n'.repeat(99))
    expect(find.realBands.has(4)).toBe(true)
    expect(find.bandHost(4).parentNode).toBe(host)
    expect(auditNativeFind(find, 'needle')).toMatchObject({ expected: 2, findable: 2, total: 2, realMatches: 2, missing: [], duplicates: [], corrupt: [] })
    real([])
    expect((c.firstChild as Text).data.split('\n')[50]).toBe('row 450\tneedle')
    expect(find.bandHost(4).parentNode).toBeNull() // a new host is made when the band is real again
    expect(auditNativeFind(find, 'needle')).toMatchObject({ expected: 2, findable: 2, total: 2, realMatches: 0, missing: [], duplicates: [], corrupt: [] })
  })

  it('keeps the host of a real band next to its chunk, so the order of the text is the row order', () => {
    make()
    real([2, 7])
    const order = [...host.children].map((e) => e.getAttribute('data-sp-chunk') ?? `h${e.getAttribute('data-sp-rows')}`)
    expect(order).toEqual(['0', '1', '2', 'h2', '3', '4', '5', '6', '7', 'h7', '8', '9'])
  })

  it('does not change the text node of a band that stays real or stays in the index', () => {
    make()
    const before = chunk(3)!.firstChild
    real([4])
    expect(chunk(3)!.firstChild).toBe(before)
    real([4, 5])
    expect(chunk(4)!.firstChild).toBe(chunk(4)!.firstChild)
  })

  it('edits only the changed line range of a chunk (the browser keeps its marks on the text that stays)', () => {
    make()
    const node = chunk(4)!.firstChild as Text
    const spy = vi.spyOn(node, 'replaceData')
    real([4])
    real([])
    expect(spy).toHaveBeenCalled()
    expect(chunk(4)!.firstChild).toBe(node)
  })

  describe('beforematch', () => {
    const fire = (target: HTMLElement | number) => {
      const el = typeof target === 'number' ? chunk(target)! : target
      el.removeAttribute('hidden') // the browser shows the chunk before it fires beforematch
      el.dispatchEvent(new Event('beforematch', { bubbles: true }))
    }

    it('clears chunk text synchronously during Chrome beforematch and re-hides on next frame', async () => {
      const seen: string[] = []
      make({
        onReveal: (band, first, end) => {
          seen.push(`${band}:${first}-${end}`)
          real([band])
        },
      })
      // Simulate Chrome: selection is empty.
      document.getSelection()!.removeAllRanges()

      fire(4)
      expect(seen).toEqual(['4:400-500'])
      expect(find.bandHost(4).querySelector('[data-row="450"]')?.textContent).toContain('needle')
      // Chunk text leaves the index immediately inside beforematch so Chrome searches onto bandHost(4).
      expect((chunk(4)!.firstChild as Text).data).toBe('\n'.repeat(99))
      expect(chunk(4)!.hasAttribute('hidden')).toBe(false)
      expect(auditNativeFind(find, 'needle')).toMatchObject({ total: 2, realMatches: 2, duplicates: [], missing: [], corrupt: [] })

      await frame()
      expect(chunk(4)!.getAttribute('hidden')).toBe('until-found')
      expect(auditNativeFind(find, 'needle')).toMatchObject({ total: 2, realMatches: 2, duplicates: [], missing: [], corrupt: [] })
    })

    it('places bandHost after chunk on forward jumps and before chunk on backward jumps without keydown tracking', async () => {
      make({
        onReveal: (band) => {
          real([band])
        },
      })
      const orderAround = (k: number) =>
        [...host.children]
          .map((e) => {
            const c = e.getAttribute('data-sp-chunk')
            const h = e.getAttribute('data-sp-rows')
            if (c !== null && Math.abs(Number(c) - k) <= 1) return `c${c}`
            if (h !== null && Number(h) === k) return `h${h}`
            return null
          })
          .filter(Boolean)

      // Forward jump from visible band 6 to band 8 -> host sits after chunk 8.
      real([6])
      fire(8)
      await frame()
      expect(orderAround(8)).toEqual(['c7', 'c8', 'h8', 'c9'])

      // Backward jump from active band 8 to band 4 -> host sits before chunk 4.
      fire(4)
      await frame()
      expect(orderAround(4)).toEqual(['c3', 'h4', 'c4', 'c5'])

      // First backward jump from a visible band after reset (lastRevealBand === -1) -> uses visible real bands.
      find.reset()
      real([7])
      fire(3)
      await frame()
      expect(orderAround(3)).toEqual(['c2', 'h3', 'c3', 'c4'])

      // Keydown Shift+Enter on window does not force backward placement on a forward jump (3 -> 9).
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }))
      fire(9)
      await frame()
      expect(orderAround(9)).toEqual(['c8', 'c9', 'h9'])

      // Wrap-around behaviour: without a native direction signal from beforematch, wrapping 9 -> 0 evaluates k < lastRevealBand
      // (backward placement) and 0 -> 9 evaluates k > lastRevealBand (forward placement), clearing chunk text synchronously in both cases.
      fire(0)
      expect((chunk(0)!.firstChild as Text).data).toBe('\n'.repeat(99))
      await frame()
      expect(orderAround(0)).toEqual(['h0', 'c0', 'c1'])

      fire(9)
      expect((chunk(9)!.firstChild as Text).data).toBe('\n'.repeat(99))
      await frame()
      expect(orderAround(9)).toEqual(['c8', 'c9', 'h9'])
    })

    it('stops safely when onReveal destroys the instance synchronously', () => {
      make({
        onReveal: () => {
          find.destroy()
        },
      })
      expect(() => fire(4)).not.toThrow()
      expect(host.children).toHaveLength(0)
      expect(find.attachedChunks).toBe(0)
    })

    it('handles same-frame rapid hits by restoring hidden="until-found" synchronously when a band is unpinned', async () => {
      const seen: number[] = []
      make({
        onReveal: (band) => {
          seen.push(band)
          real([band])
        },
      })
      // Hit band 4, then hit band 7 in the same frame before requestAnimationFrame fires.
      fire(4)
      expect(chunk(4)!.hasAttribute('hidden')).toBe(false)
      fire(7)
      // Band 4 is no longer real: its chunk must immediately regain hidden="until-found" and full text.
      expect(chunk(4)!.getAttribute('hidden')).toBe('until-found')
      expect((chunk(4)!.firstChild as Text).data.split('\n')[50]).toBe('row 450\tneedle')
      // Jumping back to band 4 in the same frame still triggers beforematch and reveals band 4.
      fire(4)
      expect(seen).toEqual([4, 7, 4])
      expect(find.realBands.has(4)).toBe(true)
      expect(chunk(7)!.getAttribute('hidden')).toBe('until-found')
      await frame()
      expect(chunk(4)!.getAttribute('hidden')).toBe('until-found')
      expect(auditNativeFind(find, 'needle')).toMatchObject({ total: 2, realMatches: 2, duplicates: [], missing: [], corrupt: [] })
    })

    it('hides the chunk again in the next frame, so its text is never shown', async () => {
      make({ onReveal: (band) => real([band]) })
      fire(7)
      expect(chunk(7)!.hasAttribute('hidden')).toBe(false)
      await frame()
      expect(chunk(7)!.getAttribute('hidden')).toBe('until-found')
    })

    it('ignores a beforematch outside the chunks or belonging to another Scrollport instance', () => {
      const onReveal = vi.fn()
      make({ onReveal })
      const other = document.createElement('div')
      host.append(other)
      other.dispatchEvent(new Event('beforematch', { bubbles: true }))
      expect(onReveal).not.toHaveBeenCalled()

      // A foreign chunk nested or mounted elsewhere must never trigger this instance.
      const foreignChunk = document.createElement('div')
      foreignChunk.setAttribute('data-sp-chunk', '0')
      host.append(foreignChunk)
      foreignChunk.dispatchEvent(new Event('beforematch', { bubbles: true }))
      expect(onReveal).not.toHaveBeenCalled()
    })

    it('moves the Firefox selection onto the same match in the real cell and scrolls it into view', () => {
      const scrollSpy = vi.fn()
      make({
        onReveal: (band) => {
          real([band])
          const cell = find.bandHost(band).querySelector('[data-row="450"] span:last-child')!
          cell.scrollIntoView = scrollSpy
        },
      })
      const node = chunk(4)!.firstChild as Text
      const at = node.data.indexOf('needle')
      document.getSelection()!.setBaseAndExtent(node, at, node, at + 6)
      fire(4)
      const sel = document.getSelection()!
      expect(sel.toString()).toBe('needle')
      expect(sel.anchorNode?.parentElement?.closest('[data-row]')?.getAttribute('data-row')).toBe('450')
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    })
  })

  describe('partial-column bands', () => {
    const rowCells = (i: number) => [`tag a${i}`, `tag b${i}`, `tag c${i}`, `tag d${i} tag`]

    it('places hidden off-screen columns inside each row in ascending row order and audits cleanly', () => {
      make({ rowCount: 30, rowsPerChunk: 10, getRowCells: rowCells })
      drawBand(0, [0, 1], rowCells)
      find.setRealBands([0], [0, 1])

      // Verify ascending row order in document tree across real cells and hidden per-row chunks.
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
      const visitedRows: number[] = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = (n as Text).parentElement!
        const rowChunk = el.closest<HTMLElement>('[data-sp-row]')
        const realRow = el.closest<HTMLElement>('[data-row]')
        if (rowChunk) visitedRows.push(Number(rowChunk.getAttribute('data-sp-row')))
        else if (realRow) visitedRows.push(Number(realRow.getAttribute('data-row')))
      }
      expect(visitedRows.length).toBeGreaterThan(20)
      for (let i = 1; i < visitedRows.length; i++) {
        expect(visitedRows[i]).toBeGreaterThanOrEqual(visitedRows[i - 1])
      }

      for (const q of ['tag', 'a0', 'c9', 'd3', 'a25']) {
        const a = auditNativeFind(find, q)
        expect([a.missing, a.duplicates, a.extra, a.corrupt], q).toEqual([[], [], [], []])
        expect(a.total, q).toBe(a.expectedOccurrences)
      }
    })

    it('selects the exact off-screen column in Firefox when earlier rendered columns also match', () => {
      const scrollSpy = vi.fn()
      make({
        rowCount: 30,
        rowsPerChunk: 10,
        getRowCells: rowCells,
        onReveal: (band) => {
          drawBand(band, null, rowCells)
          const rowEl = find.bandHost(band).querySelector('[data-row="4"]')!
          rowEl.children[3].scrollIntoView = scrollSpy
          find.setRealBands([0], [0, 1], [band])
        },
      })
      drawBand(0, [0, 1], rowCells)
      find.setRealBands([0], [0, 1])

      // Select the last "tag" in column 3 of row 4 inside its per-row hidden chunk.
      const rowChunk = host.querySelector<HTMLElement>('[data-sp-chunk="0"][data-sp-row="4"]')!
      const node = rowChunk.firstChild as Text
      const at = node.data.lastIndexOf('tag')
      document.getSelection()!.setBaseAndExtent(node, at, node, at + 3)
      rowChunk.removeAttribute('hidden')
      rowChunk.dispatchEvent(new Event('beforematch', { bubbles: true }))

      const sel = document.getSelection()!
      expect(sel.toString()).toBe('tag')
      const matchedCell = sel.anchorNode!.parentElement!
      const rowEl = matchedCell.closest('[data-row="4"]')!
      expect(Array.from(rowEl.children).indexOf(matchedCell)).toBe(3)
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
      expect(auditNativeFind(find, 'tag')).toMatchObject({ missing: [], duplicates: [], extra: [], corrupt: [] })
    })

    it('restores hidden per-row chunks cleanly when a partial-column band unpins in the same frame', () => {
      make({
        rowCount: 30,
        rowsPerChunk: 10,
        getRowCells: rowCells,
        onReveal: (band) => {
          drawBand(band, null, rowCells)
          if (band !== 0) drawBand(0, [0, 1], rowCells)
          find.setRealBands([0, band], [0, 1], [band])
        },
      })
      drawBand(0, [0, 1], rowCells)
      find.setRealBands([0], [0, 1])

      // Reveal band 0 via a per-row hidden chunk, then reveal band 2 in the same frame.
      const rowChunk = host.querySelector<HTMLElement>('[data-sp-chunk="0"][data-sp-row="4"]')!
      rowChunk.removeAttribute('hidden')
      rowChunk.dispatchEvent(new Event('beforematch', { bubbles: true }))
      expect(host.querySelector('[data-sp-chunk="0"][data-sp-row="4"]')).toBeNull()

      chunk(2)!.removeAttribute('hidden')
      chunk(2)!.dispatchEvent(new Event('beforematch', { bubbles: true }))
      const restored = host.querySelector<HTMLElement>('[data-sp-chunk="0"][data-sp-row="4"]')!
      expect(restored).not.toBeNull()
      expect(restored.getAttribute('hidden')).toBe('until-found')
      expect(auditNativeFind(find, 'tag')).toMatchObject({ missing: [], duplicates: [], extra: [], corrupt: [] })
    })

    it('preserves ascending logical column order for interleaved omitted columns and spacer-based rows', () => {
      const cols5 = (i: number) => [`r${i}c0`, `r${i}c1`, `r${i}c2`, `r${i}c3`, `r${i}c4`]
      make({ rowCount: 10, rowsPerChunk: 10, getRowCells: cols5 })

      // Render columns [1, 3] so omitted runs are [0], [2], and [4].
      drawBand(0, [1, 3], cols5)
      find.setRealBands([0], [1, 3])

      const row0 = find.bandHost(0).querySelector<HTMLElement>('[data-row="0"]')!
      const walker = document.createTreeWalker(row0, NodeFilter.SHOW_TEXT)
      const tokens: string[] = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        tokens.push(...(n as Text).data.split('\t').filter(Boolean))
      }
      expect(tokens).toEqual(['r0c0', 'r0c1', 'r0c2', 'r0c3', 'r0c4'])
      expect(row0.querySelectorAll('[data-sp-row="0"]')).toHaveLength(3)

      // Also verify rows with aria-hidden edge/gap spacers and .td cells (VirtualGridTable shape).
      const h = find.bandHost(0)
      h.replaceChildren()
      for (let i = 0; i < 10; i++) {
        const r = document.createElement('div')
        r.setAttribute('data-row', String(i))
        r.innerHTML =
          `<div aria-hidden="true"></div><div class="td">r${i}c1</div>` +
          `<div aria-hidden="true"></div><div class="td">r${i}c3</div><div aria-hidden="true"></div>`
        h.append(r)
      }
      find.setRealBands([0], [1, 3])
      const spacedRow = h.querySelector<HTMLElement>('[data-row="2"]')!
      const spacedWalker = document.createTreeWalker(spacedRow, NodeFilter.SHOW_TEXT)
      const spacedTokens: string[] = []
      for (let n = spacedWalker.nextNode(); n; n = spacedWalker.nextNode()) {
        spacedTokens.push(...(n as Text).data.split('\t').filter(Boolean))
      }
      expect(spacedTokens).toEqual(['r2c0', 'r2c1', 'r2c2', 'r2c3', 'r2c4'])

      for (const q of ['r0c0', 'r0c1', 'r0c2', 'r0c3', 'r0c4', 'r2c2']) {
        const a = auditNativeFind(find, q)
        expect([a.missing, a.duplicates, a.extra, a.corrupt], q).toEqual([[], [], [], []])
        expect(a.total, q).toBe(1)
      }
    })

    it('recovers the exact Firefox range when hitting a middle omitted-column run after an earlier rendered match', () => {
      const cols5 = (i: number) => [`hit a${i}`, `hit b${i}`, `hit c${i}`, `hit d${i}`, `hit e${i}`]
      make({
        rowCount: 10,
        rowsPerChunk: 10,
        getRowCells: cols5,
        onReveal: (band) => {
          drawBand(band, null, cols5)
          find.setRealBands([0], [1, 3], [band])
        },
      })
      drawBand(0, [1, 3], cols5)
      find.setRealBands([0], [1, 3])

      // Select "hit" in the middle omitted run (column 2) of row 4.
      const middleRun = host.querySelector<HTMLElement>('[data-sp-row="4"][data-sp-col="2"]')!
      expect(middleRun).not.toBeNull()
      const node = middleRun.firstChild as Text
      document.getSelection()!.setBaseAndExtent(node, 0, node, 3)
      middleRun.removeAttribute('hidden')
      middleRun.dispatchEvent(new Event('beforematch', { bubbles: true }))

      const sel = document.getSelection()!
      expect(sel.toString()).toBe('hit')
      const matchedCell = sel.anchorNode!.parentElement!
      const rowEl = matchedCell.closest('[data-row="4"]')!
      expect(Array.from(rowEl.children).indexOf(matchedCell)).toBe(2)
    })

    it('reattaches per-row hidden runs when a real row element is replaced and setRealBands is called with the same bands', () => {
      make({ rowCount: 10, rowsPerChunk: 10, getRowCells: rowCells })
      drawBand(0, [0, 2], rowCells)
      find.setRealBands([0], [0, 2])
      expect(auditNativeFind(find, 'd3')).toMatchObject({ total: 1, missing: [], duplicates: [], corrupt: [] })

      // Replace row 3 with a fresh equivalent DOM element, which removes the attached hidden runs.
      const h = find.bandHost(0)
      const oldRow = h.querySelector<HTMLElement>('[data-row="3"]')!
      const freshRow = document.createElement('div')
      freshRow.setAttribute('data-row', '3')
      for (const idx of [0, 2]) {
        const c = document.createElement('span')
        c.textContent = rowCells(3)[idx]
        freshRow.append(c)
      }
      oldRow.replaceWith(freshRow)
      expect(auditNativeFind(find, 'd3').missing).toEqual([3])

      // Calling setRealBands with the exact same bands and cells must detect the replaced row and reattach its runs.
      find.setRealBands([0], [0, 2])
      expect(freshRow.querySelectorAll('[data-sp-row="3"]')).toHaveLength(2)
      expect(auditNativeFind(find, 'd3')).toMatchObject({ total: 1, missing: [], duplicates: [], corrupt: [] })
      expect(auditNativeFind(find, 'b3')).toMatchObject({ total: 1, missing: [], duplicates: [], corrupt: [] })
    })
  })

  describe('sparse mode and selection scoping', () => {
    it('keeps all chunks attached by default so a new query in an open find bar can still match any band', () => {
      const onActiveRow = vi.fn()
      make({ onActiveRow })
      select(4, 'needle')
      expect(find.mode).toBe('full')
      expect(find.query).toBe('needle')
      expect(onActiveRow).toHaveBeenCalledWith(450)
      expect(find.attachedChunks).toBe(10)
      expect(chunk(1)).not.toBeNull()
      expect(chunk(4)).not.toBeNull()
    })

    it('switches to sparse mode only when sparseMaxChunks is explicitly positive', () => {
      const onActiveRow = vi.fn()
      make({ onActiveRow, sparseMaxChunks: 1000 })
      select(4, 'needle')
      expect(find.mode).toBe('sparse')
      expect(find.query).toBe('needle')
      expect(onActiveRow).toHaveBeenCalledWith(450)
      expect(find.attachedChunks).toBe(1) // the chunk with the match
      expect(chunk(1)).toBeNull()
      expect(chunk(4)).not.toBeNull()
    })

    it('isolates selectionchange strictly to the owning host across unrelated text and a second grid', () => {
      const onActiveRow1 = vi.fn()
      const onActiveRow2 = vi.fn()
      const find1 = make({ onActiveRow: onActiveRow1, sparseMaxChunks: 1000 })

      const host2 = document.createElement('div')
      document.body.append(host2)
      const find2 = createNativeFind({
        host: host2,
        rowCount: ROWS,
        rowHeight: RH,
        rowsPerChunk: PER,
        getRowText: text,
        onActiveRow: onActiveRow2,
        sparseMaxChunks: 1000,
      })

      const outside = document.createElement('p')
      outside.textContent = 'needle outside'
      document.body.append(outside)

      try {
        // Selecting text in an unrelated paragraph outside both hosts affects neither grid.
        const outNode = outside.firstChild as Text
        document.getSelection()!.setBaseAndExtent(outNode, 0, outNode, 6)
        document.dispatchEvent(new Event('selectionchange'))
        expect(find1.mode).toBe('full')
        expect(find1.query).toBe('')
        expect(find1.attachedChunks).toBe(10)
        expect(onActiveRow1).not.toHaveBeenCalled()
        expect(find2.mode).toBe('full')
        expect(find2.query).toBe('')
        expect(onActiveRow2).not.toHaveBeenCalled()

        // Selecting text in grid 2 affects only grid 2, never grid 1.
        const grid2Chunk4 = host2.querySelector<HTMLElement>('[data-sp-chunk="4"]')!.firstChild as Text
        const at = grid2Chunk4.data.indexOf('needle')
        document.getSelection()!.setBaseAndExtent(grid2Chunk4, at, grid2Chunk4, at + 6)
        document.dispatchEvent(new Event('selectionchange'))
        expect(find2.mode).toBe('sparse')
        expect(find2.query).toBe('needle')
        expect(onActiveRow2).toHaveBeenCalledWith(450)
        expect(find1.mode).toBe('full')
        expect(find1.query).toBe('')
        expect(find1.attachedChunks).toBe(10)
        expect(onActiveRow1).not.toHaveBeenCalled()
      } finally {
        find2.destroy()
        host2.remove()
        outside.remove()
      }
    })

    it('stops safely when onActiveRow destroys the instance synchronously', () => {
      make({
        sparseMaxChunks: 1000,
        onActiveRow: () => {
          find.destroy()
        },
      })
      expect(() => select(4, 'needle')).not.toThrow()
      expect(find.attachedChunks).toBe(0)
      expect(find.query).toBe('')
      expect(find.mode).toBe('full')
    })

    it('keeps the chunk of a real band, updates incrementally without moving unrelated chunks, and keeps row order', () => {
      make({ sparseMaxChunks: 1000 })
      real([1])
      select(4, 'needle')
      expect(find.attachedChunks).toBe(2)
      expect(chunk(1)).not.toBeNull()

      // Switch real bands from [1] to [2, 6] while staying in sparse mode.
      const chunk4Before = chunk(4)
      real([2, 6])
      expect(chunk(4)).toBe(chunk4Before)
      expect(find.attachedChunks).toBe(3) // 2, 4, 6
      const order = [...host.children].map((e) => e.getAttribute('data-sp-chunk') ?? `h${e.getAttribute('data-sp-rows')}`)
      expect(order).toEqual(['2', 'h2', '4', '6', 'h6'])
    })

    it('reports the row of a match in a real cell', () => {
      const onActiveRow = vi.fn()
      make({ onActiveRow, sparseMaxChunks: 1000 })
      real([4])
      const cell = find.bandHost(4).querySelector('[data-row="451"] span:last-child')!.firstChild as Text
      document.getSelection()!.setBaseAndExtent(cell, 0, cell, 6)
      document.dispatchEvent(new Event('selectionchange'))
      expect(onActiveRow).toHaveBeenCalledWith(451)
      expect(find.mode).toBe('sparse')
    })

    it('does not switch while the page has focus (the user types in the page)', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      make({ sparseMaxChunks: 1000 })
      select(4, 'needle')
      expect(find.mode).toBe('full')
      expect(find.query).toBe('')
      expect(find.attachedChunks).toBe(10)
    })

    it('stays in full mode when the query touches more chunks than the limit', () => {
      make({ sparseMaxChunks: 3 })
      select(4, 'row 4')
      expect(find.mode).toBe('full')
      expect(find.attachedChunks).toBe(10)
    })

    it('stays in full mode for a query with a space', () => {
      make({ sparseMaxChunks: 1000 })
      select(4, 'row 450')
      expect(find.mode).toBe('full')
    })

    it('keeps the order of the chunks when they come back', () => {
      make({ sparseMaxChunks: 1000 })
      select(4, 'needle')
      find.reset()
      const order = [...host.querySelectorAll('[data-sp-chunk]')].map((e) => e.getAttribute('data-sp-chunk'))
      expect(order).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
    })

    it('resets sparse mode on Ctrl+F and Cmd+F so a new query can match detached chunks', () => {
      const onReset = vi.fn()
      make({ onReset, sparseMaxChunks: 1000 })
      select(4, 'needle')
      expect(find.mode).toBe('sparse')
      expect(find.attachedChunks).toBe(1)

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))
      expect(find.mode).toBe('full')
      expect(find.attachedChunks).toBe(10)
      expect(onReset).toHaveBeenCalledTimes(1)

      select(4, 'needle')
      expect(find.mode).toBe('sparse')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))
      expect(find.mode).toBe('full')
      expect(find.attachedChunks).toBe(10)
      expect(onReset).toHaveBeenCalledTimes(2)
    })
  })

  describe('reset', () => {
    it('returns to full mode with reset(), and tells the caller', () => {
      const onReset = vi.fn()
      make({ onReset, sparseMaxChunks: 1000 })
      select(4, 'needle')
      find.reset()
      expect(find.mode).toBe('full')
      expect(find.query).toBe('')
      expect(find.attachedChunks).toBe(10)
      expect(onReset).toHaveBeenCalledTimes(1)
    })

    it('returns to full mode on Escape in Firefox sparse mode', () => {
      make({ sparseMaxChunks: 1000 })
      select(4, 'needle')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(find.mode).toBe('full')
      expect(find.attachedChunks).toBe(10)
    })

    it('calls onReset on Escape, Ctrl+F, and Cmd+F in full mode after a beforematch reveal', () => {
      const onReset = vi.fn()
      make({
        onReveal: (band) => real([band]),
        onReset,
      })
      document.getSelection()!.removeAllRanges()
      const revealBand = (k: number) => {
        chunk(k)!.removeAttribute('hidden')
        chunk(k)!.dispatchEvent(new Event('beforematch', { bubbles: true }))
      }

      revealBand(4)
      expect(find.query).toBe('')
      expect(find.mode).toBe('full')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(onReset).toHaveBeenCalledTimes(1)
      // Pressing Escape again with no new reveal is a no-op.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(onReset).toHaveBeenCalledTimes(1)

      // Ctrl+F resets active full-mode reveal/direction state too.
      revealBand(6)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))
      expect(onReset).toHaveBeenCalledTimes(2)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))
      expect(onReset).toHaveBeenCalledTimes(2)

      // Cmd+F also resets active full-mode reveal state.
      revealBand(7)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))
      expect(onReset).toHaveBeenCalledTimes(3)
    })

    it('makes reset() and setRealBands() inert after destroy()', () => {
      const onReset = vi.fn()
      make({ onReset })
      find.destroy()
      expect(() => find.reset()).not.toThrow()
      expect(() => find.setRealBands([0])).not.toThrow()
      expect(onReset).not.toHaveBeenCalled()
      expect(find.attachedChunks).toBe(0)
      expect(find.realBands.size).toBe(0)
      expect(host.children).toHaveLength(0)
    })
  })

  describe('audit (each row text lies in exactly one place)', () => {
    it('finds every row that has the query, once', () => {
      make()
      expect(auditNativeFind(find, 'needle')).toMatchObject({ expected: 2, findable: 2, total: 2, missing: [], duplicates: [], extra: [], other: [], corrupt: [] })
    })

    it('counts a real row once: in its cells, not in the index', () => {
      make()
      real([4, 5])
      for (const q of ['needle', 'row 45', 'plain', 'row', 'zzz']) {
        const a = auditNativeFind(find, q)
        expect(a.missing, q).toEqual([])
        expect(a.duplicates, q).toEqual([])
        expect(a.corrupt, q).toEqual([])
        expect(a.total, q).toBe(a.expectedOccurrences)
      }
    })

    it('reports a row that lies in both places', () => {
      make()
      real([4])
      ;(chunk(4)!.firstChild as Text).data = text(450).split('\n').join('') // the index still holds a line of a real band
      const a = auditNativeFind(find, 'needle')
      expect(a.corrupt.length).toBeGreaterThan(0)
    })

    it('reports a row that lies in neither place', () => {
      make()
      real([4])
      find.bandHost(4).replaceChildren() // the caller forgot to draw the rows
      const a = auditNativeFind(find, 'needle')
      expect(a.missing).toEqual([450, 451])
    })

    it('counts the rows that native find can reach in sparse mode too', () => {
      make({ sparseMaxChunks: 1000 })
      select(4, 'needle')
      expect(auditNativeFind(find, 'needle').findable).toBe(2)
    })

    it('scopes audit to this host so a second equal grid produces zero false duplicates', () => {
      const find1 = make()
      const host2 = document.createElement('div')
      document.body.append(host2)
      const find2 = createNativeFind({
        host: host2,
        rowCount: ROWS,
        rowHeight: RH,
        rowsPerChunk: PER,
        getRowText: text,
      })
      try {
        expect(auditNativeFind(find1, 'needle')).toMatchObject({
          expected: 2,
          expectedOccurrences: 2,
          total: 2,
          missing: [],
          duplicates: [],
          other: [],
          corrupt: [],
        })
        expect(auditNativeFind(find2, 'needle')).toMatchObject({
          expected: 2,
          expectedOccurrences: 2,
          total: 2,
          missing: [],
          duplicates: [],
          other: [],
          corrupt: [],
        })
      } finally {
        find2.destroy()
        host2.remove()
      }
    })

    it('reports per-row occurrence deficits in missing and skips visibility:hidden or display:none real cells', () => {
      make({
        rowCount: 3,
        rowsPerChunk: 3,
        getRowCells: (i) => (i === 0 ? ['dup', 'dup'] : i === 1 ? ['hidden-vis', 'ok'] : ['hidden-disp', 'ok']),
      })
      find.setRealBands([0])
      const h = find.bandHost(0)
      h.innerHTML =
        '<div data-row="0"><span>dup</span><span>missing-second</span></div>' +
        '<div data-row="1" style="visibility:hidden"><span>hidden-vis</span><span>ok</span></div>' +
        '<div data-row="2"><span style="display:none">hidden-disp</span><span>ok</span></div>'

      // Row 0 expects 2 occurrences of "dup" but renders only 1 -> must be reported in missing.
      const dupAudit = auditNativeFind(find, 'dup')
      expect(dupAudit.expectedOccurrences).toBe(2)
      expect(dupAudit.total).toBe(1)
      expect(dupAudit.missing).toEqual([0])

      // Row 1 inherits visibility:hidden -> not findable.
      const visAudit = auditNativeFind(find, 'hidden-vis')
      expect(visAudit.total).toBe(0)
      expect(visAudit.realMatches).toBe(0)
      expect(visAudit.missing).toEqual([1])

      // Row 2 has display:none cell -> not findable.
      const dispAudit = auditNativeFind(find, 'hidden-disp')
      expect(dispAudit.total).toBe(0)
      expect(dispAudit.realMatches).toBe(0)
      expect(dispAudit.missing).toEqual([2])
    })

    it('reports zero visible matches in audit when host or an ancestor is hidden via display:none, visibility:hidden, or hidden', () => {
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['alpha'] })
      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 1, total: 1, missing: [] })

      host.style.display = 'none'
      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      host.style.display = ''

      scroller.style.display = 'none'
      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      scroller.style.display = ''

      host.style.visibility = 'hidden'
      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      host.style.visibility = ''

      scroller.style.visibility = 'hidden'
      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      scroller.style.visibility = ''

      scroller.hidden = true
      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      scroller.hidden = false

      expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 1, total: 1, missing: [] })
    })

    it('excludes chunks in audit when an author stylesheet sets display:none !important on an until-found ancestor or chunk', () => {
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['alpha'] })
      const style = document.createElement('style')
      document.head.append(style)
      try {
        // An ordinary hidden="until-found" ancestor remains searchable.
        scroller.setAttribute('hidden', 'until-found')
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 1, total: 1, missing: [] })

        // Author stylesheet setting display:none !important on that hidden="until-found" ancestor must hide matches.
        scroller.classList.add('hide-me')
        style.textContent = '.hide-me { display: none !important; }'
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // Removing the ancestor class restores findability.
        scroller.classList.remove('hide-me')
        scroller.removeAttribute('hidden')
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 1, total: 1, missing: [] })

        // Author stylesheet setting display:none !important on the chunk itself must also hide matches.
        style.textContent = '[data-sp-chunk="0"] { display: none !important; }'
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      } finally {
        scroller.classList.remove('hide-me')
        scroller.removeAttribute('hidden')
        style.remove()
      }
    })

    it('calculates CSS specificity for :is(), :not(), :has(), and :where() using maximum single-argument specificity', () => {
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['alpha'] })
      const chunkEl = chunk(0)!
      chunkEl.classList.add('a', 'b')
      chunkEl.id = 'chunk-spec-test'
      const style = document.createElement('style')
      document.head.append(style)
      try {
        // :is(.a, .b, .c) has specificity (0, 1, 0), so .a.b (0, 2, 0) wins and hides the chunk.
        style.textContent = `
          :is(.a, .b, .c) { display: block !important; }
          .a.b { display: none !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // Reversed source order: .a.b still beats :is(.a, .b, .c) by specificity.
        style.textContent = `
          .a.b { display: none !important; }
          :is(.a, .b, .c) { display: block !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // :not(.x, .y, .z) has max specificity (0, 1, 0), so .a.b (0, 2, 0) wins and hides the chunk.
        style.textContent = `
          .a.b { display: none !important; }
          :not(.x, .y, .z) { display: block !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // :where(...) always has specificity (0, 0, 0), even with nested parentheses and IDs.
        style.textContent = `
          div { display: none !important; }
          :where(#chunk-spec-test, :is(.a, .b.c)) { display: block !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // :is(.a, .a.b) takes the maximum argument specificity (0, 2, 0) and beats an earlier .a.b rule by source order.
        style.textContent = `
          .a.b { display: none !important; }
          :is(.a, .a.b) { display: block !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 1, total: 1, missing: [] })

        // :has(.x, .y, .z) on an until-found ancestor has max specificity (0, 1, 0), so .a.b (0, 2, 0) wins.
        scroller.setAttribute('hidden', 'until-found')
        scroller.classList.add('a', 'b')
        host.classList.add('x')
        style.textContent = `
          :has(.x, .y, .z) { display: block !important; }
          .a.b { display: none !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      } finally {
        scroller.removeAttribute('hidden')
        scroller.classList.remove('a', 'b')
        host.classList.remove('x')
        chunkEl.classList.remove('a', 'b')
        chunkEl.removeAttribute('id')
        style.remove()
      }
    })

    it('skips escaped commas and quoted delimiters when calculating :is() selector list specificity in audit', () => {
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['alpha'] })
      const chunkEl = chunk(0)!
      chunkEl.classList.add('a', 'b', 'a,b')
      const style = document.createElement('style')
      document.head.append(style)
      try {
        // :is(.a, .x\,.y.z) matches via .a and has specificity (0, 3, 0) from .x\,.y.z, beating .a.b (0, 2, 0).
        style.textContent = `
          :is(.a, .x\\,.y.z) { display: none !important; }
          .a.b { display: block !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // Escaped comma class a,b inside :is(.a\,b, .x.y.z) keeps (0, 3, 0) and beats .a\,b.a (0, 2, 0).
        style.textContent = `
          :is(.a\\,b, .x.y.z) { display: none !important; }
          .a\\,b.a { display: block !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })

        // Single escaped comma class :is(.a\,b, .c) has specificity (0, 1, 0), so .a.b (0, 2, 0) wins.
        style.textContent = `
          :is(.a\\,b, .c) { display: block !important; }
          .a.b { display: none !important; }
        `
        expect(auditNativeFind(find, 'alpha')).toMatchObject({ expected: 1, findable: 0, total: 0, missing: [0] })
      } finally {
        chunkEl.classList.remove('a', 'b', 'a,b')
        style.remove()
      }
    })

    it('stops audit, rangeOfHit, and beforematch at nested Scrollport instance boundaries', () => {
      const outerReveal = vi.fn()
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['outer'], onReveal: outerReveal })
      find.setRealBands([0])
      const outerRow = document.createElement('div')
      outerRow.setAttribute('data-row', '0')
      const outerCell = document.createElement('div')
      outerCell.append(document.createTextNode('outer'))
      const innerHost = document.createElement('div')
      outerCell.append(innerHost)
      outerRow.append(outerCell)
      find.bandHost(0).append(outerRow)

      const innerReveal = vi.fn()
      const inner = createNativeFind({
        host: innerHost,
        rowCount: 1,
        rowHeight: RH,
        rowsPerChunk: 1,
        getRowCells: () => ['inner'],
        onReveal: innerReveal,
      })
      try {
        expect(host.hasAttribute('data-sp-host')).toBe(true)
        expect(innerHost.hasAttribute('data-sp-host')).toBe(true)

        // Outer audit must not count matches from the nested instance's chunks or real rows.
        expect(auditNativeFind(find, 'inner')).toMatchObject({
          expected: 0,
          expectedOccurrences: 0,
          findable: 0,
          total: 0,
          realMatches: 0,
          missing: [],
          duplicates: [],
          extra: [],
          other: [],
        })
        expect(auditNativeFind(find, 'outer')).toMatchObject({
          expected: 1,
          total: 1,
          realMatches: 1,
          missing: [],
          duplicates: [],
          other: [],
        })
        expect(auditNativeFind(inner, 'inner')).toMatchObject({
          expected: 1,
          total: 1,
          missing: [],
          duplicates: [],
          other: [],
        })

        // Also test when the nested instance renders real rows inside the outer real cell.
        inner.setRealBands([0])
        const innerRow = document.createElement('div')
        innerRow.setAttribute('data-row', '0')
        innerRow.innerHTML = '<span>inner</span>'
        inner.bandHost(0).append(innerRow)

        expect(auditNativeFind(find, 'inner')).toMatchObject({
          expected: 0,
          total: 0,
          realMatches: 0,
          extra: [],
          other: [],
        })
        expect(auditNativeFind(inner, 'inner')).toMatchObject({
          expected: 1,
          total: 1,
          realMatches: 1,
          missing: [],
          duplicates: [],
          other: [],
        })

        // Outer rangeOfHit must not descend into the nested Scrollport host.
        expect(rangeOfHit(outerRow, 'inner', 0)).toBeNull()
        expect(rangeOfHit(outerRow, 'outer', 0)?.toString()).toBe('outer')

        // A beforematch bubbling from the inner instance must not trigger the outer instance.
        inner.setRealBands([])
        const innerChunk = innerHost.querySelector<HTMLElement>('[data-sp-chunk="0"]')!
        innerChunk.removeAttribute('hidden')
        innerChunk.dispatchEvent(new Event('beforematch', { bubbles: true }))
        expect(innerReveal).toHaveBeenCalledTimes(1)
        expect(outerReveal).not.toHaveBeenCalled()
      } finally {
        inner.destroy()
      }
      expect(innerHost.hasAttribute('data-sp-host')).toBe(false)
    })

    it('ends the current text run at a nested data-sp-host boundary in audit and rangeOfHit', () => {
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['left right'] })
      find.setRealBands([0])
      const outerRow = document.createElement('div')
      outerRow.setAttribute('data-row', '0')
      const outerCell = document.createElement('div')
      outerCell.append(document.createTextNode('left'))
      const innerHost = document.createElement('div')
      outerCell.append(innerHost)
      outerCell.append(document.createTextNode('right'))
      outerRow.append(outerCell)
      find.bandHost(0).append(outerRow)

      const inner = createNativeFind({
        host: innerHost,
        rowCount: 1,
        rowHeight: RH,
        rowsPerChunk: 1,
        getRowCells: () => ['INNER'],
      })
      try {
        inner.setRealBands([0])
        const innerRow = document.createElement('div')
        innerRow.setAttribute('data-row', '0')
        innerRow.innerHTML = '<span>INNER</span>'
        inner.bandHost(0).append(innerRow)

        expect(auditNativeFind(find, 'leftright')).toMatchObject({ expected: 0, findable: 0, total: 0, realMatches: 0, extra: [], other: [] })
        expect(rangeOfHit(outerRow, 'leftright', 0)).toBeNull()
        expect(auditNativeFind(find, 'left')).toMatchObject({ expected: 1, total: 1, realMatches: 1, missing: [], duplicates: [] })
        expect(auditNativeFind(find, 'right')).toMatchObject({ expected: 1, total: 1, realMatches: 1, missing: [], duplicates: [] })
        expect(rangeOfHit(outerRow, 'left', 0)?.toString()).toBe('left')
        expect(rangeOfHit(outerRow, 'right', 0)?.toString()).toBe('right')
      } finally {
        inner.destroy()
      }
    })

    it('does not certify matches that cross block element boundaries inside a real cell', () => {
      make({ rowCount: 1, rowsPerChunk: 1, getRowCells: () => ['foobar'] })
      find.setRealBands([0])
      const h = find.bandHost(0)
      h.innerHTML = '<div data-row="0"><div><div>foo</div><div>bar</div></div></div>'
      const a = auditNativeFind(find, 'foobar')
      expect(a.total).toBe(0)
      expect(a.missing).toEqual([0])
    })

    it('does not count inert text, which the find bar skips, but counts other text of the page', () => {
      make()
      host.insertAdjacentHTML('beforeend', '<span inert>needle</span><span id="plain">needle</span>')
      const a = auditNativeFind(find, 'needle')
      expect(a.other).toHaveLength(1)
      expect(a.other[0]).toContain('plain')
    })

    it('reports a chunk that no longer matches the data', () => {
      make()
      ;(chunk(4)!.firstChild as Text).data = 'changed'
      const a = auditNativeFind(find, 'needle')
      expect(a.missing).toEqual([450, 451])
      expect(a.corrupt.length).toBeGreaterThan(0)
    })

    it('joins the pieces of one cell, so a match across a mark counts once', () => {
      make({ rowCount: 5, getRowText: (i) => `row ${i}\tneedle`, rowsPerChunk: 5 })
      find.setRealBands([0])
      const h = find.bandHost(0)
      for (let i = 0; i < 5; i++) {
        const r = document.createElement('div')
        r.setAttribute('data-row', String(i))
        r.innerHTML = `<span>row ${i}</span><span>nee<mark>dle</mark></span>`
        h.append(r)
      }
      expect(auditNativeFind(find, 'needle')).toMatchObject({ total: 5, expectedOccurrences: 5, duplicates: [], missing: [] })
    })
  })

  it('removes its chunks, band hosts and listeners on destroy', () => {
    make()
    real([1])
    const docOff = vi.spyOn(document, 'removeEventListener')
    const winOff = vi.spyOn(window, 'removeEventListener')
    const hostOff = vi.spyOn(host, 'removeEventListener')
    find.destroy()
    expect(host.children).toHaveLength(0)
    expect(find.attachedChunks).toBe(0)
    expect(docOff).toHaveBeenCalledWith('selectionchange', expect.any(Function))
    expect(winOff).toHaveBeenCalledWith('keydown', expect.any(Function), true)
    expect(hostOff).toHaveBeenCalledWith('beforematch', expect.any(Function))
  })

  it('makes the index again for new data', () => {
    make()
    find.destroy()
    make({ rowCount: 250 })
    expect(find.chunkCount).toBe(3)
    expect(host.querySelectorAll('[data-sp-chunk]')).toHaveLength(3)
  })

  it('takes cells from getRowCells and keeps a tab between them', () => {
    make({ getRowCells: (i) => [`a${i}`, 'b\tc', 'd\ne'] })
    expect((chunk(0)!.firstChild as Text).data.split('\n')[1]).toBe('a1\tb c\td e')
  })

  it('numbers the index lines from rowTop', () => {
    make({ rowTop: 46 })
    expect(chunk(2)!.style.top).toBe(`${46 + 200 * RH}px`)
  })
})
