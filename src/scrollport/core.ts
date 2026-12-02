/**
 * Scrollport core: native find in a virtual list, without a framework.
 *
 * The browser find bar can only match text that is in the DOM. A virtual list draws only the rows near the view, so this
 * module keeps the text of all rows in the DOM as hidden index chunks (`hidden="until-found"`, one text node per band of
 * rows). The index only prompts the native match. It is never shown.
 *
 * The rows are in bands of `rowsPerChunk` rows. After a reveal settles, the text of each row lies in one place only: in
 * real cells that the caller draws in the band host (`bandHost`), or in the hidden index, never in both and never in
 * neither. The caller marks real bands with `setRealBands`.
 *
 * When the find bar matches text in a hidden chunk, the browser fires `beforematch` before it shows the match. Scrollport
 * calls `onReveal(band)` so the caller renders real cells into `bandHost(band)` synchronously and calls `setRealBands`.
 * In Chrome (where the find selection is not exposed), the matched chunk keeps its text during `beforematch` so Chrome
 * finishes scrolling and highlighting without collapsing the active range; the next animation frame clears the index copy
 * and re-hides the chunk. In Firefox (where the find selection is exposed), Scrollport moves the selection onto the same
 * match in the real cell and scrolls it into view.
 */

export const DEFAULT_ROWS_PER_CHUNK = 10
export const DEFAULT_SPARSE_MAX_CHUNKS = 1000

export type NativeFindMode = 'full' | 'sparse'

export type NativeFindSource =
  | {
      /** Text of one row. Separate the cells with a tab. Line breaks become spaces. */
      getRowText: (row: number) => string
      getRowCells?: undefined
    }
  | {
      getRowText?: undefined
      /** Text of the cells of one row, in column order. Tabs and line breaks become spaces. */
      getRowCells: (row: number) => readonly string[]
    }

export type NativeFindBase = {
  /** The element inside the scroller with `position: relative` and the full height of the list. The index chunks go here. */
  host: HTMLElement
  rowCount: number
  /** Row height in px. The index uses it as its line height, so a revealed line lies on its row. */
  rowHeight: number
  /** Distance in px from the top of the host to the top of row 0 (for example a sticky header above the rows). Default 0. */
  rowTop?: number
  /** Rows per band and per index chunk. Default 10. */
  rowsPerChunk?: number
  /** Most chunks that a query may touch to switch to sparse mode (Firefox). */
  sparseMaxChunks?: number
  /**
   * The browser matched text in the hidden chunk of `band` (rows `first` to `end`, not included). Draw those rows as real
   * cells in `bandHost(band)` now, before this function returns, and call `setRealBands`. In React use `flushSync`.
   */
  onReveal?: (band: number, first: number, end: number) => void
  /** Called when the browser moves the selection onto a row. Firefox does this for the find match. Chrome does not. */
  onActiveRow?: (row: number) => void
  /** Called when the find ends (Escape) or the page resets it: release the band that was kept real for the last match. */
  onReset?: () => void
}

export type NativeFindOptions = NativeFindBase & NativeFindSource

export type NativeFindAudit = {
  /** Rows that hold the query in the data. */
  expected: number
  expectedOccurrences: number
  /** Rows whose text the browser can match, in real cells or in the index. */
  findable: number
  /** Matches that the browser would count. */
  total: number
  /** Rows with the query in the data that no text in the page holds. */
  missing: number[]
  /** Rows with more matches in the page than in the data (a row in both places, or text that the data does not hold). */
  duplicates: number[]
  /** Rows with matches in the page and none in the data. */
  extra: number[]
  /** Findable text outside the index and the real rows that holds the query. */
  other: string[]
  /** Rows whose index line is not what the data says: it must be the data when the band is in the index, empty when it is real. */
  corrupt: number[]
  /** Findable matches that lie in real cells. */
  realMatches: number
}

export type NativeFind = {
  readonly mode: NativeFindMode
  /** Text of the last find query that the browser gave to the page (Firefox only). Empty in Chrome. */
  readonly query: string
  readonly chunkCount: number
  readonly rowsPerChunk: number
  readonly rowCount: number
  /** Characters of index text in the page (all rows, with the tabs). */
  readonly textLength: number
  /** Time in ms that the index took to build: row text, chunks and DOM. */
  readonly buildMs: number
  /** Chunks that are in the DOM now. All of them in full mode, a few in sparse mode. */
  readonly attachedChunks: number
  /** The bands that are real now. */
  readonly realBands: ReadonlySet<number>
  /** The element for the real rows of `band`. The caller draws the rows inside it. It is in the page while the band is real. */
  bandHost: (band: number) => HTMLElement
  /**
   * Say which bands the caller draws as real rows. Call it in the same task as the DOM change.
   * `cells` are the columns that the real rows draw (a table that draws only the columns in view): the index keeps the
   * text of the other columns of a real row, so that no text is lost. Without `cells` the real rows draw all columns.
   * `fullBands` draw all columns whatever `cells` says (the band of the last hit).
   */
  setRealBands: (bands: Iterable<number>, cells?: readonly number[] | null, fullBands?: Iterable<number>) => void
  /** Go back to full mode and forget the query. Escape does the same. */
  reset: () => void
  /** Count what native find can match for `query`, and compare it with the data. For tests. */
  audit: (query: string) => NativeFindAudit
  destroy: () => void
}

/** Number of chunks for `rowCount` rows. */
export const chunkCount = (rowCount: number, rowsPerChunk: number): number => Math.ceil(rowCount / rowsPerChunk)

/** Index of the chunk (band) that holds `row`. */
export const chunkOfRow = (row: number, rowsPerChunk: number): number => Math.floor(row / rowsPerChunk)

/** First row of a chunk and the row after its last row. */
export const rowsOfChunk = (chunk: number, rowCount: number, rowsPerChunk: number): [first: number, end: number] => [
  chunk * rowsPerChunk,
  Math.min(rowCount, (chunk + 1) * rowsPerChunk),
]

/** Row text with line breaks removed: the index keeps one line per row. */
export const cleanLine = (text: string): string => String(text ?? '').replace(/[\r\n]+/g, ' ')

/** Cell text with tabs and line breaks removed: a tab separates the cells in the index. */
export const cleanCell = (text: string): string => String(text ?? '').replace(/[\t\r\n]+/g, ' ')

/** Row that holds a text offset inside a chunk. Count the line breaks before the offset. */
export function rowAtOffset(chunkText: string, offset: number, firstRow: number): number {
  let row = firstRow
  let p = -1
  while ((p = chunkText.indexOf('\n', p + 1)) >= 0 && p < offset) row++
  return row
}

/**
 * Chunks that hold the query, or `null` when the query is empty, holds a space, or touches more than `max` chunks.
 * `lowerLines` and `query` must be lower case.
 */
export function chunksOfQuery(lowerLines: readonly string[], query: string, rowsPerChunk: number, max: number): Set<number> | null {
  if (!query || /\s/.test(query)) return null
  const out = new Set<number>()
  for (let i = 0; i < lowerLines.length; i++) {
    if (lowerLines[i].includes(query)) {
      out.add(chunkOfRow(i, rowsPerChunk))
      if (out.size > max) return null
    }
  }
  return out
}

const CHUNK_ATTR = 'data-sp-chunk'
const ROW_CHUNK_ATTR = 'data-sp-row'
const HOST_ATTR = 'data-sp-rows'

/** The index line of a row that draws the cells `cells` as real text: those cells are empty, the tabs stay. `null`: an empty line. */
export function realLine(line: string, cells: readonly number[] | null): string {
  if (!cells) return ''
  const parts = line.split('\t')
  for (const c of cells) if (c >= 0 && c < parts.length) parts[c] = ''
  return parts.join('\t')
}

/** Number of times `needle` (lower case) occurs in `text` (lower case), without overlap. */
function countOf(text: string, needle: string): number {
  let c = 0
  if (!needle) return 0
  for (let p = text.indexOf(needle); p >= 0; p = text.indexOf(needle, p + needle.length)) c++
  return c
}

/**
 * The find hit that the browser holds in the selection when it fires `beforematch` (Firefox does this, Chrome does not):
 * the query text, the row, and which match of the query in the row it is.
 */
export type SelectedHit = { query: string; row: number; nth: number }

export function hitOfSelection(range: Range, chunkText: string, firstRow: number, fullRowText?: string): SelectedHit | null {
  if (range.collapsed || range.startContainer !== range.endContainer || range.startContainer.nodeType !== 3) return null
  const query = chunkText.slice(range.startOffset, range.endOffset).toLowerCase()
  if (!query || /[\t\n]/.test(query)) return null
  const row = rowAtOffset(chunkText, range.startOffset, firstRow)
  const lineStart = chunkText.lastIndexOf('\n', range.startOffset - 1) + 1
  const lineEnd = chunkText.indexOf('\n', lineStart)
  const chunkLine = chunkText.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
  const before = chunkText.slice(lineStart, range.startOffset).toLowerCase().split('\t')
  const col = before.length - 1
  // Count prior matches against the full row text so already-rendered columns are not skipped on partial-column bands.
  const fullCells = (fullRowText ?? chunkLine).toLowerCase().split('\t')
  const chunkCells = chunkLine.toLowerCase().split('\t')
  let nth = 0
  for (let c = 0; c < col; c++) nth += countOf(fullCells[c] ?? '', query)
  nth += countOf((chunkCells[col] ?? '').slice(0, before[col].length), query)
  return { query, row, nth }
}

/**
 * The range of the `nth` match (from 0) of `query` (lower case) in the text of a real row, cell by cell (the direct
 * children of the row), in DOM order. `null` when the row holds fewer matches.
 */
export function rangeOfHit(rowEl: Element, query: string, nth: number): Range | null {
  const doc = rowEl.ownerDocument
  let left = nth
  for (const cell of Array.from(rowEl.children)) {
    if (cell.hasAttribute(CHUNK_ATTR) || cell.closest('[inert]')) continue
    const nodes: Text[] = []
    const walker = doc.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if ((n as Text).parentElement?.closest('[inert]')) continue
      nodes.push(n as Text)
    }
    const text = nodes.map((t) => t.data).join('').toLowerCase()
    const here = countOf(text, query)
    if (left >= here) {
      left -= here
      continue
    }
    let at = -1
    for (let i = 0; i <= left; i++) at = text.indexOf(query, at < 0 ? 0 : at + query.length)
    const place = (offset: number, end: boolean): [Text, number] => {
      let pos = 0
      for (const t of nodes) {
        if (offset < pos + t.data.length || (end && offset === pos + t.data.length)) return [t, offset - pos]
        pos += t.data.length
      }
      return [nodes[nodes.length - 1], nodes[nodes.length - 1].data.length]
    }
    const r = doc.createRange()
    const [a, ao] = place(at, false)
    const [b, bo] = place(at + query.length, true)
    r.setStart(a, ao)
    r.setEnd(b, bo)
    return r
  }
  return null
}

/** Change a text node with the least edit, so that the browser keeps its find marks on the text that stays. */
function setText(node: Text, next: string) {
  const old = node.data
  if (old === next) return
  const max = Math.min(old.length, next.length)
  let a = 0
  while (a < max && old.charCodeAt(a) === next.charCodeAt(a)) a++
  let b = 0
  while (b < max - a && old.charCodeAt(old.length - 1 - b) === next.charCodeAt(next.length - 1 - b)) b++
  node.replaceData(a, old.length - a - b, next.slice(a, next.length - b))
}

export function createNativeFind(options: NativeFindOptions): NativeFind {
  const { host, rowCount, rowHeight, onActiveRow, onReveal, onReset } = options
  const per = options.rowsPerChunk ?? DEFAULT_ROWS_PER_CHUNK
  if (!Number.isInteger(per) || per <= 0) throw new RangeError('rowsPerChunk must be a positive integer')
  const sparseMax = options.sparseMaxChunks ?? DEFAULT_SPARSE_MAX_CHUNKS
  const rowTop = options.rowTop ?? 0
  const doc = host.ownerDocument
  const win = doc.defaultView as Window
  const startedAt = win.performance.now()
  const count = chunkCount(rowCount, per)

  // The cells of a row, as the data holds them (tabs and line breaks removed).
  const cellsOf = (i: number): string[] =>
    options.getRowCells ? options.getRowCells(i).map(cleanCell) : cleanLine(options.getRowText(i)).split('\t')
  // The index line of a row.
  const lineOf = (i: number): string =>
    options.getRowCells ? options.getRowCells(i).map(cleanCell).join('\t') : cleanLine(options.getRowText(i))
  const lines = Array.from({ length: rowCount }, (_, i) => lineOf(i))
  let lower: string[] | null = null // built on the first query that the browser gives us (Firefox only)

  // Real bands now: band -> the columns that its real rows draw (`null`: all). The index keeps the other columns.
  let real = new Map<number, readonly number[] | null>()
  const lineNow = (i: number): string => {
    const cells = real.get(chunkOfRow(i, per))
    return cells === undefined ? lines[i] : realLine(lines[i], cells)
  }
  const bandText = (k: number): string => {
    const [first, end] = rowsOfChunk(k, rowCount, per)
    const out: string[] = []
    for (let i = first; i < end; i++) out.push(lineNow(i))
    return out.join('\n')
  }

  // One hidden chunk per band: one text node, one line per row, a tab between the cells. The chunk is never shown.
  const chunks: HTMLElement[] = []
  const texts: Text[] = []
  const fragment = doc.createDocumentFragment()
  for (let k = 0; k < count; k++) {
    const [first] = rowsOfChunk(k, rowCount, per)
    const d = doc.createElement('div')
    d.setAttribute(CHUNK_ATTR, String(k))
    d.setAttribute('hidden', 'until-found')
    d.setAttribute('aria-hidden', 'true')
    d.style.cssText =
      `position:absolute;left:0;top:${rowTop + first * rowHeight}px;margin:0;padding:0;white-space:pre;` +
      `font:12px/${rowHeight}px monospace;color:transparent;pointer-events:none;user-select:none`
    const t = doc.createTextNode(bandText(k))
    d.append(t)
    texts.push(t)
    chunks.push(d)
    fragment.append(d)
  }
  host.append(fragment)
  const textLength = lines.reduce((n, l) => n + l.length + 1, 0)
  const buildMs = win.performance.now() - startedAt

  // "full": every chunk is in the page. "sparse": a browser that gives the typed text through the selection (Firefox)
  // lets the page drop the chunks that hold no match, when the query touches few chunks. That keeps the document small.
  let mode: NativeFindMode = 'full'
  let keep = new Set<number>()
  let attached: number[] = [] // sorted attached chunk indices while in sparse mode
  let query = ''
  let hasReveal = false
  let lastRevealBand = -1
  let lastFindDirection: 'next' | 'back' | null = null
  const revealed = new Set<HTMLElement>() // chunks that the browser showed: hide them again on the next frame
  const pendingClear = new Set<number>() // bands revealed in Chrome: clear their index text on the next frame
  const hostBeforeChunk = new Set<number>() // bands revealed while traversing backwards: place bandHost before chunk
  const hosts = new Map<number, HTMLElement>()
  const rowChunks = new Map<number, Map<number, { el: HTMLElement; text: Text }>>() // per-row hidden chunks for partial bands
  let hideFrame = 0
  let destroyed = false

  const chunkOf = (n: Node | null): HTMLElement | null => {
    const e = n && (n.nodeType === 1 ? (n as Element) : n.parentElement)
    return e ? e.closest<HTMLElement>(`[${CHUNK_ATTR}]`) : null
  }

  function bandHost(k: number): HTMLElement {
    let h = hosts.get(k)
    if (!h) {
      h = doc.createElement('div')
      h.setAttribute(HOST_ATTR, String(k))
      h.style.cssText = `position:absolute;left:0;top:${rowTop + k * per * rowHeight}px;min-width:100%;width:max-content`
      hosts.set(k, h)
    }
    return h
  }

  // Place the band host right next to its chunk: after for forward traversal, before for backward traversal.
  function placeHost(k: number) {
    const c = chunks[k]
    if (!c) return
    const h = bandHost(k)
    if (c.parentNode === host) {
      if (hostBeforeChunk.has(k)) {
        if (c.previousSibling !== h) c.before(h)
      } else {
        if (c.nextSibling !== h) c.after(h)
      }
    } else if (h.parentNode !== host) {
      host.append(h)
    }
  }

  function clearRowChunks(k: number) {
    const map = rowChunks.get(k)
    if (!map) return
    for (const { el } of map.values()) {
      revealed.delete(el)
      el.remove()
    }
    rowChunks.delete(k)
  }

  function syncBandText(k: number) {
    if (pendingClear.has(k)) return
    const cells = real.get(k)
    const [first, end] = rowsOfChunk(k, rowCount, per)
    if (cells !== undefined && cells !== null && end > first) {
      const h = hosts.get(k)
      const byRow = new Map<number, HTMLElement>()
      if (h) {
        for (const child of Array.from(h.children)) {
          const attr = child.getAttribute('data-row')
          if (attr !== null) byRow.set(Number(attr), child as HTMLElement)
        }
      }
      let allPresent = byRow.size >= end - first
      if (allPresent) {
        for (let i = first; i < end; i++) {
          if (!byRow.has(i)) {
            allPresent = false
            break
          }
        }
      }
      if (allPresent) {
        // Place each row's non-rendered columns inside that row so native Find visits rows in ascending order.
        let map = rowChunks.get(k)
        if (!map) {
          map = new Map()
          rowChunks.set(k, map)
        }
        for (let i = first; i < end; i++) {
          const rowEl = byRow.get(i)!
          const textVal = realLine(lines[i], cells)
          let entry = map.get(i)
          if (!entry) {
            const d = doc.createElement('div')
            d.setAttribute(CHUNK_ATTR, String(k))
            d.setAttribute(ROW_CHUNK_ATTR, String(i))
            d.setAttribute('hidden', 'until-found')
            d.setAttribute('aria-hidden', 'true')
            d.style.cssText =
              `position:absolute;left:0;top:0;margin:0;padding:0;white-space:pre;` +
              `font:12px/${rowHeight}px monospace;color:transparent;pointer-events:none;user-select:none`
            const t = doc.createTextNode(textVal)
            d.append(t)
            entry = { el: d, text: t }
            map.set(i, entry)
          } else {
            setText(entry.text, textVal)
          }
          if (entry.el.parentNode !== rowEl) rowEl.append(entry.el)
        }
        setText(texts[k], '\n'.repeat(Math.max(0, end - first - 1)))
        return
      }
    }
    clearRowChunks(k)
    setText(texts[k], bandText(k))
  }

  function findInsertIdx(k: number): number {
    let lo = 0
    let hi = attached.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (attached[mid] < k) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  // Incremental sparse-mode chunk attach: O(log attached) instead of scanning all chunks.
  function attachChunk(k: number) {
    const d = chunks[k]
    if (!d || d.parentNode === host) return
    const idx = findInsertIdx(k)
    if (idx < attached.length) {
      const nextK = attached[idx]
      const nextHost = hostBeforeChunk.has(nextK) ? hosts.get(nextK) : undefined
      const ref = nextHost && nextHost.parentNode === host ? nextHost : chunks[nextK]
      host.insertBefore(d, ref)
    } else {
      host.append(d)
    }
    attached.splice(idx, 0, k)
  }

  function detachChunk(k: number) {
    const d = chunks[k]
    if (!d || d.parentNode !== host) return
    d.remove()
    const idx = findInsertIdx(k)
    if (attached[idx] === k) attached.splice(idx, 1)
  }

  // Attach the chunks that the mode wants, in row order. One pass from the last chunk to the first keeps it linear.
  function reconcile() {
    if (destroyed) return
    let next: Node | null = null
    const nextAttached: number[] = []
    for (let k = count - 1; k >= 0; k--) {
      const d = chunks[k]
      const isAttached = d.parentNode === host
      if (mode !== 'full' && !keep.has(k) && !real.has(k)) {
        if (isAttached) d.remove()
        continue
      }
      if (!isAttached) host.insertBefore(d, next)
      if (mode === 'sparse') nextAttached.push(k)
      const h = hostBeforeChunk.has(k) ? hosts.get(k) : undefined
      next = h && h.parentNode === host ? h : d
    }
    if (mode === 'sparse') {
      nextAttached.reverse()
      attached = nextAttached
    } else {
      attached = []
    }
    for (const k of real.keys()) placeHost(k)
  }

  const sameCells = (a: readonly number[] | null | undefined, b: readonly number[] | null | undefined) =>
    a === b || (!!a && !!b && a.length === b.length && a.every((c, i) => c === b[i]))

  function setRealBands(bands: Iterable<number>, cells: readonly number[] | null = null, fullBands: Iterable<number> = []) {
    if (destroyed) return
    const full = new Set(fullBands)
    const sorted = cells ? [...cells].sort((x, y) => x - y) : null
    const next = new Map<number, readonly number[] | null>()
    for (const k of bands) if (k >= 0 && k < count) next.set(k, full.has(k) ? null : sorted)
    for (const k of full) if (k >= 0 && k < count) next.set(k, null)
    const old = real
    const changed: number[] = []
    for (const [k, c] of next) if (!old.has(k) || !sameCells(old.get(k), c)) changed.push(k)
    for (const k of old.keys()) if (!next.has(k)) changed.push(k)
    if (!changed.length) return
    real = next
    for (const k of changed) {
      if (next.has(k)) {
        // Attach the chunk before placing the band host so sparse mode does not move the host twice.
        if (mode === 'sparse') attachChunk(k)
        placeHost(k)
        syncBandText(k)
      } else {
        // Restore hidden="until-found" synchronously so a same-frame jump back to this band still fires beforematch.
        pendingClear.delete(k)
        hostBeforeChunk.delete(k)
        clearRowChunks(k)
        const d = chunks[k]
        revealed.delete(d)
        if (!d.hasAttribute('hidden')) d.setAttribute('hidden', 'until-found')
        setText(texts[k], bandText(k))
        const h = hosts.get(k)
        if (h) {
          h.remove()
          hosts.delete(k)
        }
        if (mode === 'sparse' && !keep.has(k)) detachChunk(k)
      }
    }
  }

  function setQuery(q: string) {
    lower ??= lines.map((l) => l.toLowerCase())
    const set = chunksOfQuery(lower, q, per, sparseMax)
    mode = set && set.size ? 'sparse' : 'full'
    keep = set ?? new Set()
    reconcile()
  }

  // The browser shows a hidden chunk after `beforematch`. Clear deferred text and hide revealed chunks on the next frame.
  function hideRevealed() {
    hideFrame = 0
    const toSettle = [...pendingClear]
    pendingClear.clear()
    for (const k of toSettle) syncBandText(k)
    for (const d of revealed) {
      if (d.parentNode && !d.hasAttribute('hidden')) d.setAttribute('hidden', 'until-found')
    }
    revealed.clear()
  }

  function reset() {
    query = ''
    mode = 'full'
    keep = new Set()
    hasReveal = false
    lastRevealBand = -1
    lastFindDirection = null
    hostBeforeChunk.clear()
    if (hideFrame) {
      win.cancelAnimationFrame(hideFrame)
      hideFrame = 0
    }
    const toSettle = [...pendingClear]
    pendingClear.clear()
    for (const k of toSettle) syncBandText(k)
    for (const d of revealed) {
      if (d.parentNode && !d.hasAttribute('hidden')) d.setAttribute('hidden', 'until-found')
    }
    revealed.clear()
    reconcile()
    onReset?.()
  }

  // A find hit inside a hidden chunk, before the browser shows the match: draw the band as real cells now.
  const onBeforeMatch = (e: Event) => {
    const c = chunkOf(e.target as Node)
    if (!c) return
    const k = Number(c.getAttribute(CHUNK_ATTR))
    const rowAttr = c.getAttribute(ROW_CHUNK_ATTR)
    const [first, end] = rowsOfChunk(k, rowCount, per)
    // Firefox holds the find hit in the selection already: read it before the swap, using full row text for exact nth.
    const sel = doc.getSelection()
    let hit: SelectedHit | null = null
    if (sel && sel.rangeCount && c.firstChild && c.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0)
      const chunkText = (c.firstChild as Text).data
      const firstRow = rowAttr !== null ? Number(rowAttr) : first
      const hitRow = rowAttr !== null ? Number(rowAttr) : rowAtOffset(chunkText, r.startOffset, firstRow)
      hit = hitOfSelection(r, chunkText, firstRow, lines[hitRow])
    }
    const back = lastFindDirection === 'back' || (lastFindDirection === null && lastRevealBand >= 0 && k < lastRevealBand)
    lastFindDirection = null
    lastRevealBand = k
    if (rowAttr === null) {
      if (back) hostBeforeChunk.add(k)
      else hostBeforeChunk.delete(k)
    }
    revealed.add(c)
    // In Chrome (no exposed selection), keep the matched chunk text intact during beforematch so the active range does not collapse.
    if (!hit) pendingClear.add(k)
    hasReveal = true
    onReveal?.(k, first, end)
    if (real.has(k)) placeHost(k)
    if (hit && sel) {
      const rowEl = host.querySelector(`[data-row="${hit.row}"]`)
      const r = rowEl ? rangeOfHit(rowEl, hit.query, hit.nth) : null
      if (r) {
        sel.removeAllRanges()
        sel.addRange(r)
        const targetEl = r.startContainer.nodeType === 1 ? (r.startContainer as Element) : r.startContainer.parentElement
        targetEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      }
    }
    if (!hideFrame) hideFrame = win.requestAnimationFrame(hideRevealed)
  }

  // Firefox moves the page selection onto the find match: that gives the row and the exact query text.
  const onSelection = () => {
    const s = doc.getSelection()
    const a = s && s.anchorNode
    const text = s ? s.toString() : ''
    if (!s || !a || !text) return
    const c = chunkOf(a)
    let row = -1
    if (c && c.firstChild) {
      const rowAttr = c.getAttribute(ROW_CHUNK_ATTR)
      row =
        rowAttr !== null
          ? Number(rowAttr)
          : rowAtOffset((c.firstChild as Text).data, s.anchorOffset, Number(c.getAttribute(CHUNK_ATTR)) * per)
    } else {
      const el = (a.nodeType === 1 ? (a as Element) : a.parentElement)?.closest<HTMLElement>('[data-row]')
      if (el && el.closest(`[${HOST_ATTR}]`)) row = Number(el.getAttribute('data-row'))
    }
    if (row >= 0) onActiveRow?.(row)
    if (!doc.hasFocus()) {
      const q = text.toLowerCase()
      if (q !== query) {
        query = q
        setQuery(q)
      }
    }
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (query || mode !== 'full' || hasReveal)) {
      reset()
      return
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
      if (mode === 'sparse') reset()
      return
    }
    if (e.key === 'Enter' || e.key === 'F3' || ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'g')) {
      lastFindDirection = e.shiftKey ? 'back' : 'next'
    }
  }

  host.addEventListener('beforematch', onBeforeMatch)
  doc.addEventListener('selectionchange', onSelection)
  win.addEventListener('keydown', onKey, true)

  function audit(q: string): NativeFindAudit {
    q = q.toLowerCase()
    const occurrences = (text: string): number => {
      let c = 0
      if (!q) return 0
      for (let p = text.indexOf(q); p >= 0; p = text.indexOf(q, p + (q.length || 1))) c++
      return c
    }
    const expected = new Map<number, number>()
    let expectedOccurrences = 0
    for (let i = 0; i < rowCount; i++) {
      let c = 0
      for (const cell of cellsOf(i)) c += occurrences(cell.toLowerCase())
      if (c) {
        expected.set(i, c)
        expectedOccurrences += c
      }
    }
    const seen = new Map<number, number>()
    const other: string[] = []
    const corrupt: number[] = []
    let total = 0
    let realMatches = 0
    const skipped = (el: Element | null) => !el || !!el.closest('script,style,template,[inert]')
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    // Text of one real cell can lie in several text nodes (a mark inside a cell). Group them by the cell.
    const cellText = new Map<Element, { row: number; text: string }>()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = (n as Text).parentElement
      if (skipped(el)) continue
      const hid = el!.closest('[hidden]')
      if (hid && hid.getAttribute('hidden') !== 'until-found') continue
      const text = (n as Text).data.toLowerCase()
      const ck = el!.closest<HTMLElement>(`[${CHUNK_ATTR}]`)
      if (ck) {
        const k = Number(ck.getAttribute(CHUNK_ATTR))
        const rowAttr = ck.getAttribute(ROW_CHUNK_ATTR)
        if (rowAttr !== null) {
          const row = Number(rowAttr)
          const want = row < rowCount ? lineNow(row).toLowerCase() : ''
          if (text !== want && corrupt.length < 5) corrupt.push(row)
          for (const cell of text.split('\t')) {
            const c = occurrences(cell)
            if (c) {
              total += c
              seen.set(row, (seen.get(row) ?? 0) + c)
            }
          }
          continue
        }
        const base = k * per
        const ls = text.split('\n')
        const useRowChunks = rowChunks.has(k)
        for (let j = 0; j < ls.length; j++) {
          const row = base + j
          const want = useRowChunks ? '' : row < rowCount ? lineNow(row).toLowerCase() : ''
          if (ls[j] !== want && corrupt.length < 5) corrupt.push(row)
          for (const cell of ls[j].split('\t')) {
            const c = occurrences(cell)
            if (c) {
              total += c
              seen.set(row, (seen.get(row) ?? 0) + c)
            }
          }
        }
        continue
      }
      const rowEl = el!.closest<HTMLElement>('[data-row]')
      if (rowEl && rowEl.closest(`[${HOST_ATTR}]`)) {
        // The cell is the child of the row that holds the text.
        let cell: Element = el!
        while (cell.parentElement && cell.parentElement !== rowEl) cell = cell.parentElement
        const rec = cellText.get(cell) ?? { row: Number(rowEl.getAttribute('data-row')), text: '' }
        rec.text += text
        cellText.set(cell, rec)
        continue
      }
      const c = occurrences(text)
      if (!c) continue
      total += c
      other.push(`${el!.id || el!.tagName.toLowerCase()} ${JSON.stringify(text.slice(0, 20))}`)
    }
    for (const { row, text } of cellText.values()) {
      const c = occurrences(text)
      if (c) {
        total += c
        realMatches += c
        seen.set(row, (seen.get(row) ?? 0) + c)
      }
    }
    return {
      expected: expected.size,
      expectedOccurrences,
      findable: seen.size,
      total,
      missing: [...expected.keys()].filter((i) => !seen.has(i)),
      duplicates: [...seen].filter(([i, n]) => n > (expected.get(i) ?? 0)).map((x) => x[0]),
      extra: [...seen.keys()].filter((i) => !expected.has(i)),
      other,
      corrupt,
      realMatches,
    }
  }

  return {
    get mode() {
      return mode
    },
    get query() {
      return query
    },
    chunkCount: count,
    rowsPerChunk: per,
    rowCount,
    textLength,
    buildMs,
    get attachedChunks() {
      if (destroyed) return 0
      return mode === 'full' ? count : attached.length
    },
    get realBands() {
      return new Set(real.keys())
    },
    bandHost,
    setRealBands,
    reset,
    audit,
    destroy() {
      destroyed = true
      host.removeEventListener('beforematch', onBeforeMatch)
      doc.removeEventListener('selectionchange', onSelection)
      win.removeEventListener('keydown', onKey, true)
      win.cancelAnimationFrame(hideFrame)
      for (const k of [...rowChunks.keys()]) clearRowChunks(k)
      for (const c of chunks) c.remove()
      for (const h of hosts.values()) h.remove()
      hosts.clear()
      revealed.clear()
      pendingClear.clear()
      hostBeforeChunk.clear()
      attached = []
    },
  }
}
