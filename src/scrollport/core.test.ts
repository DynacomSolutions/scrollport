import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chunkCount,
  chunkOfRow,
  chunksOfQuery,
  cleanLine,
  createNativeFind,
  hitOfSelection,
  rangeOfHit,
  rowAtOffset,
  rowsOfChunk,
  type NativeFind,
  type NativeFindOptions,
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

  it('removes line breaks from row text', () => {
    expect(cleanLine('a\r\nb\nc')).toBe('a b c')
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

  it('returns null when the query touches too many chunks', () => {
    expect(chunksOfQuery(lines, 'row', 100, 3)).toBeNull()
  })
})

describe('hitOfSelection and rangeOfHit (Firefox holds the hit in the selection)', () => {
  const chunkText = 'alpha\tfoo foo\nbeta\tbar foo\ngamma'
  const rangeIn = (offset: number, len: number) => {
    const node = document.createTextNode(chunkText)
    document.body.append(node)
    const r = document.createRange()
    r.setStart(node, offset)
    r.setEnd(node, offset + len)
    return r
  }

  it('gives the query, the row, and which match of the row it is', () => {
    expect(hitOfSelection(rangeIn(chunkText.indexOf('foo'), 3), chunkText, 10)).toEqual({ query: 'foo', row: 10, nth: 0 })
    expect(hitOfSelection(rangeIn(chunkText.indexOf('foo', 10), 3), chunkText, 10)).toEqual({ query: 'foo', row: 10, nth: 1 })
    expect(hitOfSelection(rangeIn(chunkText.lastIndexOf('foo'), 3), chunkText, 10)).toEqual({ query: 'foo', row: 11, nth: 0 })
  })

  it('ignores a collapsed range and a range that spans a tab or a line break', () => {
    expect(hitOfSelection(rangeIn(2, 0), chunkText, 0)).toBeNull()
    expect(hitOfSelection(rangeIn(3, 4), chunkText, 0)).toBeNull()
  })

  it('finds the same match in the real cells of the row', () => {
    const row = document.createElement('div')
    row.innerHTML = '<div>alpha</div><div>foo <mark>foo</mark></div><div>x</div>'
    document.body.append(row)
    const second = rangeOfHit(row, 'foo', 1)!
    expect(second.toString()).toBe('foo')
    expect(second.startContainer.parentElement?.tagName).toBe('MARK')
    expect(rangeOfHit(row, 'foo', 2)).toBeNull()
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
  const chunk = (k: number) => host.querySelector<HTMLElement>(`[data-sp-chunk="${k}"]`)
  const select = (k: number, needle: string) => {
    const node = chunk(k)!.firstChild as Text
    const at = node.data.indexOf(needle)
    document.getSelection()!.setBaseAndExtent(node, at, node, at + needle.length)
    document.dispatchEvent(new Event('selectionchange'))
  }
  /** What a caller does for a real band: draw its rows in the band host. */
  const drawBand = (k: number) => {
    const [first, end] = rowsOfChunk(k, ROWS, PER)
    const h = find.bandHost(k)
    h.replaceChildren()
    for (let i = first; i < end; i++) {
      const r = document.createElement('div')
      r.setAttribute('data-row', String(i))
      for (const cell of text(i).split('\t')) {
        const c = document.createElement('span')
        c.textContent = cell
        r.append(c)
      }
      h.append(r)
    }
  }
  const real = (bands: number[]) => {
    find.setRealBands(bands)
    for (const k of bands) drawBand(k)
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

  const make = (extra: Partial<NativeFindOptions> = {}) =>
    (find = createNativeFind({ host, rowCount: ROWS, rowHeight: RH, getRowText: text, rowsPerChunk: PER, ...extra }))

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
    expect(find.audit('needle')).toMatchObject({ expected: 2, findable: 2, total: 2, realMatches: 2, missing: [], duplicates: [], corrupt: [] })
    real([])
    expect((c.firstChild as Text).data.split('\n')[50]).toBe('row 450\tneedle')
    expect(find.bandHost(4).parentNode).toBeNull() // a new host is made when the band is real again
    expect(find.audit('needle')).toMatchObject({ expected: 2, findable: 2, total: 2, realMatches: 0, missing: [], duplicates: [], corrupt: [] })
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
    const fire = (k: number) => {
      chunk(k)!.removeAttribute('hidden') // the browser shows the chunk before it fires beforematch
      chunk(k)!.dispatchEvent(new Event('beforematch', { bubbles: true }))
    }

    it('calls onReveal with the band while the event runs, and the band can be swapped in the same call', () => {
      const seen: string[] = []
      make({
        onReveal: (band, first, end) => {
          seen.push(`${band}:${first}-${end}`)
          real([band])
        },
      })
      fire(4)
      expect(seen).toEqual(['4:400-500'])
      expect((chunk(4)!.firstChild as Text).data).toBe('\n'.repeat(99))
      expect(find.audit('needle')).toMatchObject({ total: 2, realMatches: 2, duplicates: [], missing: [] })
    })

    it('hides the chunk again in the next frame, so its text is never shown', async () => {
      make({ onReveal: (band) => real([band]) })
      fire(7)
      expect(chunk(7)!.hasAttribute('hidden')).toBe(false)
      await frame()
      await frame()
      expect(chunk(7)!.getAttribute('hidden')).toBe('until-found')
    })

    it('ignores a beforematch outside the chunks', () => {
      const onReveal = vi.fn()
      make({ onReveal })
      const other = document.createElement('div')
      host.append(other)
      other.dispatchEvent(new Event('beforematch', { bubbles: true }))
      expect(onReveal).not.toHaveBeenCalled()
    })

    it('moves the Firefox selection onto the same match in the real cell', () => {
      make({
        onReveal: (band) => {
          real([band])
        },
      })
      const node = chunk(4)!.firstChild as Text
      const at = node.data.indexOf('needle')
      document.getSelection()!.setBaseAndExtent(node, at, node, at + 6)
      fire(4)
      const sel = document.getSelection()!
      expect(sel.toString()).toBe('needle')
      expect(sel.anchorNode?.parentElement?.closest('[data-row]')?.getAttribute('data-row')).toBe('450')
    })
  })

  describe('sparse mode', () => {
    it('switches when the browser gives a query that touches few chunks, and reports the row', () => {
      const onActiveRow = vi.fn()
      make({ onActiveRow })
      select(4, 'needle')
      expect(find.mode).toBe('sparse')
      expect(find.query).toBe('needle')
      expect(onActiveRow).toHaveBeenCalledWith(450)
      expect(find.attachedChunks).toBe(1) // the chunk with the match
      expect(chunk(1)).toBeNull()
      expect(chunk(4)).not.toBeNull()
    })

    it('keeps the chunk of a real band, so the order of the rows holds', () => {
      make()
      real([1])
      select(4, 'needle')
      expect(find.attachedChunks).toBe(2)
      expect(chunk(1)).not.toBeNull()
    })

    it('reports the row of a match in a real cell', () => {
      const onActiveRow = vi.fn()
      make({ onActiveRow })
      real([4])
      const cell = find.bandHost(4).querySelector('[data-row="451"] span:last-child')!.firstChild as Text
      document.getSelection()!.setBaseAndExtent(cell, 0, cell, 6)
      document.dispatchEvent(new Event('selectionchange'))
      expect(onActiveRow).toHaveBeenCalledWith(451)
      expect(find.mode).toBe('sparse')
    })

    it('does not switch while the page has focus (the user types in the page)', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      make()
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
      make()
      select(4, 'row 450')
      expect(find.mode).toBe('full')
    })

    it('keeps the order of the chunks when they come back', () => {
      make()
      select(4, 'needle')
      find.reset()
      const order = [...host.querySelectorAll('[data-sp-chunk]')].map((e) => e.getAttribute('data-sp-chunk'))
      expect(order).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
    })
  })

  describe('reset', () => {
    it('returns to full mode with reset(), and tells the caller', () => {
      const onReset = vi.fn()
      make({ onReset })
      select(4, 'needle')
      find.reset()
      expect(find.mode).toBe('full')
      expect(find.query).toBe('')
      expect(find.attachedChunks).toBe(10)
      expect(onReset).toHaveBeenCalledTimes(1)
    })

    it('returns to full mode on Escape', () => {
      make()
      select(4, 'needle')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(find.mode).toBe('full')
      expect(find.attachedChunks).toBe(10)
    })
  })

  describe('audit (each row text lies in exactly one place)', () => {
    it('finds every row that has the query, once', () => {
      make()
      expect(find.audit('needle')).toMatchObject({ expected: 2, findable: 2, total: 2, missing: [], duplicates: [], extra: [], other: [], corrupt: [] })
    })

    it('counts a real row once: in its cells, not in the index', () => {
      make()
      real([4, 5])
      for (const q of ['needle', 'row 45', 'plain', 'row', 'zzz']) {
        const a = find.audit(q)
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
      const a = find.audit('needle')
      expect(a.corrupt.length).toBeGreaterThan(0)
    })

    it('reports a row that lies in neither place', () => {
      make()
      real([4])
      find.bandHost(4).replaceChildren() // the caller forgot to draw the rows
      const a = find.audit('needle')
      expect(a.missing).toEqual([450, 451])
    })

    it('counts the rows that native find can reach in sparse mode too', () => {
      make()
      select(4, 'needle')
      expect(find.audit('needle').findable).toBe(2)
    })

    it('does not count inert text, which the find bar skips, but counts other text of the page', () => {
      make()
      host.insertAdjacentHTML('beforeend', '<span inert>needle</span><span id="plain">needle</span>')
      const a = find.audit('needle')
      expect(a.other).toHaveLength(1)
      expect(a.other[0]).toContain('plain')
    })

    it('reports a chunk that no longer matches the data', () => {
      make()
      ;(chunk(4)!.firstChild as Text).data = 'changed'
      const a = find.audit('needle')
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
      expect(find.audit('needle')).toMatchObject({ total: 5, expectedOccurrences: 5, duplicates: [], missing: [] })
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
    make({ getRowText: undefined, getRowCells: (i) => [`a${i}`, 'b\tc', 'd\ne'] })
    expect((chunk(0)!.firstChild as Text).data.split('\n')[1]).toBe('a1\tb c\td e')
  })

  it('numbers the index lines from rowTop', () => {
    make({ rowTop: 46 })
    expect(chunk(2)!.style.top).toBe(`${46 + 200 * RH}px`)
  })
})
