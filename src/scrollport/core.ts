/**
 * Scrollport core: native find in a virtual list, without a framework.
 *
 * The browser find bar can only match text that is in the DOM. A virtual list draws only the rows near the view, so this
 * module keeps the text of all rows in the DOM as hidden index chunks (`hidden="until-found"`, one text node per band of
 * rows). The index only prompts the native match. It is never shown.
 *
 * The rows are in bands of `rowsPerChunk` rows. Each row's text lies in one place only: in real cells that the caller draws
 * in the band host (`bandHost`), or in the hidden index, never in both and never in neither. The caller marks real bands
 * with `setRealBands`.
 *
 * When the find bar matches text in a hidden chunk, the browser fires `beforematch` before it shows the match. Scrollport
 * calls `onReveal(band)` so the caller renders real cells into `bandHost(band)` synchronously and calls `setRealBands`.
 * The band text leaves the index immediately. In Chrome (where the find selection is not exposed), Chrome searches again
 * onto the real cells in `bandHost(band)` and paints its active highlight there. In Firefox (where the find selection is
 * exposed), Scrollport moves the selection onto the same match in the real cell and scrolls it into view.
 */

export const DEFAULT_ROWS_PER_CHUNK = 64
/** Full attachment is the default so a new query in an open find bar always sees every band. Set a positive integer to opt in to sparse mode. */
export const DEFAULT_SPARSE_MAX_CHUNKS = 0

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
  /** Rows per band and per index chunk. Default 64. */
  rowsPerChunk?: number
  /** Most chunks that a query may touch to switch to sparse mode (Firefox). Default 0 (disabled, full attachment). */
  sparseMaxChunks?: number
  /**
   * The browser matched text in the hidden chunk of `band` (rows `first` to `end`, not included). Draw those rows as real
   * cells in `bandHost(band)` now, before this function returns, and call `setRealBands`. In React use `flushSync`.
   */
  onReveal?: (band: number, first: number, end: number) => void
  /** Called when the browser moves the selection onto a row. Firefox does this for the find match. Chrome does not. */
  onActiveRow?: (row: number) => void
  /** Called when the find ends (Escape), a fresh Ctrl+F or Cmd+F starts, or the page calls reset: release the pinned band. */
  onReset?: () => void
}

export type NativeFindOptions = NativeFindBase & NativeFindSource

export type NativeFindAudit = {
  /** Rows that hold the query in the data. */
  expected: number
  expectedOccurrences: number
  /** Rows whose text the browser can match, in real cells or in the index. */
  findable: number
  /** Matches that the browser would count inside this host. */
  total: number
  /** Rows with fewer findable matches in this host than in the data. */
  missing: number[]
  /** Rows with more matches in this host than in the data (a row in both places, or extra text). */
  duplicates: number[]
  /** Rows with matches in this host and none in the data. */
  extra: number[]
  /** Findable text inside this host outside the index and the real rows that holds the query. */
  other: string[]
  /** Rows whose index text is not what the data says: it must match the data when indexed, and be empty when real. */
  corrupt: number[]
  /** Findable matches that lie in real cells. */
  realMatches: number
}

export type NativeFind = {
  readonly mode: NativeFindMode
  /** Text of the last find query that the browser gave to this grid (Firefox only). Empty in Chrome. */
  readonly query: string
  readonly chunkCount: number
  readonly rowsPerChunk: number
  readonly rowCount: number
  /** Total characters placed in the hidden index chunks when the index was built (all rows, tabs, and intra-chunk line breaks, before real-band or sparse transitions). */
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
   * text of the other columns of a real row in logical column order, so that no text is lost. Without `cells` the real
   * rows draw all columns. `fullBands` draw all columns whatever `cells` says (the band of the last hit).
   */
  setRealBands: (bands: Iterable<number>, cells?: readonly number[] | null, fullBands?: Iterable<number>) => void
  /** Go back to full mode, clear the active reveal state, and forget the query. Escape does the same. */
  reset: () => void
  /** Count what native find can match for `query` inside this host, and compare it with the data. For tests. */
  audit: (query: string) => NativeFindAudit
  destroy: () => void
}

function assertRowCount(rowCount: number) {
  if (!Number.isSafeInteger(rowCount) || rowCount < 0) {
    throw new RangeError('rowCount must be a non-negative safe integer')
  }
}

function assertRowsPerChunk(rowsPerChunk: number) {
  if (!Number.isSafeInteger(rowsPerChunk) || rowsPerChunk <= 0) {
    throw new RangeError('rowsPerChunk must be a positive safe integer')
  }
}

function assertPositiveFinite(value: number, name: string) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`)
  }
}

function assertFinite(value: number, name: string) {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`)
  }
}

/** Number of chunks for `rowCount` rows. */
export const chunkCount = (rowCount: number, rowsPerChunk: number): number => {
  assertRowCount(rowCount)
  assertRowsPerChunk(rowsPerChunk)
  return Math.ceil(rowCount / rowsPerChunk)
}

/** Index of the chunk (band) that holds `row`. */
export const chunkOfRow = (row: number, rowsPerChunk: number): number => {
  if (!Number.isFinite(row) || row < 0 || row > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('row must be a non-negative safe finite number')
  }
  assertRowsPerChunk(rowsPerChunk)
  return Math.floor(row / rowsPerChunk)
}

/** First row of a chunk and the row after its last row. */
export const rowsOfChunk = (chunk: number, rowCount: number, rowsPerChunk: number): [first: number, end: number] => {
  if (!Number.isSafeInteger(chunk) || chunk < 0) throw new RangeError('chunk must be a non-negative safe integer')
  assertRowCount(rowCount)
  assertRowsPerChunk(rowsPerChunk)
  return [chunk * rowsPerChunk, Math.min(rowCount, (chunk + 1) * rowsPerChunk)]
}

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
 * Chunks that hold the query, or `null` when sparse mode is disabled (`max <= 0`), the query is empty, holds a space,
 * or touches more than `max` chunks. `lowerLines` and `query` must be lower case.
 */
export function chunksOfQuery(lowerLines: readonly string[], query: string, rowsPerChunk: number, max: number): Set<number> | null {
  assertRowsPerChunk(rowsPerChunk)
  if (!query || /\s/.test(query) || !Number.isFinite(max) || max <= 0) return null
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
const COL_CHUNK_ATTR = 'data-sp-col'
const HOST_ATTR = 'data-sp-rows'
const ROOT_HOST_ATTR = 'data-sp-host'
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'])
let nextHostId = 1

/** The index line of a row that draws the cells `cells` as real text: those cells are empty, the tabs stay. `null`: an empty line. */
export function realLine(line: string, cells: readonly number[] | null): string {
  if (!cells) return ''
  const parts = line.split('\t')
  for (const c of cells) if (c >= 0 && c < parts.length) parts[c] = ''
  return parts.join('\t')
}

/** Fold case for matching, normalising Greek final sigma (`ς`) to medial sigma (`σ`). */
function foldText(text: string): string {
  return text.toLowerCase().replace(/\u03c2/g, '\u03c3')
}

/** Number of times `needle` (case-folded) occurs in `text` (case-folded), without overlap. */
function countOf(text: string, needle: string): number {
  let c = 0
  if (!needle) return 0
  for (let p = text.indexOf(needle); p >= 0; p = text.indexOf(needle, p + needle.length)) c++
  return c
}

type StyleCache = Map<Element, CSSStyleDeclaration>
type AuthorDisplayRule = { selectors: string[]; display: string; important: boolean; order: number }

function isHexDigit(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102)
}

function readEscapeEnd(src: string, backslashIndex: number): number {
  let i = backslashIndex + 1
  if (i >= src.length) return src.length
  if (isHexDigit(src[i])) {
    const maxHexEnd = Math.min(src.length, i + 6)
    while (i < maxHexEnd && isHexDigit(src[i])) i++
    if (i < src.length) {
      if (src[i] === '\r' && src[i + 1] === '\n') i += 2
      else if (src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r' || src[i] === '\f') i++
    }
    return i
  }
  return i + 1
}

function splitSelectorList(selectorText: string): string[] {
  const out: string[] = []
  let depthParen = 0
  let depthBracket = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText[i]
    if (quote) {
      if (ch === '\\') {
        i = readEscapeEnd(selectorText, i) - 1
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '\\') {
      i = readEscapeEnd(selectorText, i) - 1
      continue
    }
    if (ch === '/' && selectorText[i + 1] === '*') {
      const end = selectorText.indexOf('*/', i + 2)
      i = end >= 0 ? end + 1 : selectorText.length - 1
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depthParen++
    else if (ch === ')') {
      if (depthParen > 0) depthParen--
    } else if (ch === '[') depthBracket++
    else if (ch === ']') {
      if (depthBracket > 0) depthBracket--
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      const part = selectorText.slice(start, i).trim()
      if (part) out.push(part)
      start = i + 1
    }
  }
  const last = selectorText.slice(start).trim()
  if (last) out.push(last)
  return out
}

function readBalancedParen(src: string, openIndex: number): { content: string; endIndex: number } {
  let depthParen = 1
  let depthBracket = 0
  let quote = ''
  let i = openIndex + 1
  while (i < src.length && depthParen > 0) {
    const ch = src[i]
    if (quote) {
      if (ch === '\\') {
        i = readEscapeEnd(src, i)
        continue
      }
      if (ch === quote) quote = ''
      i++
      continue
    }
    if (ch === '\\') {
      i = readEscapeEnd(src, i)
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end >= 0 ? end + 2 : src.length
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depthBracket++
    else if (ch === ']' && depthBracket > 0) depthBracket--
    else if (depthBracket === 0) {
      if (ch === '(') depthParen++
      else if (ch === ')') depthParen--
    }
    i++
  }
  const contentEnd = depthParen === 0 ? i - 1 : i
  return { content: src.slice(openIndex + 1, contentEnd), endIndex: i }
}

function readBalancedBracket(src: string, openIndex: number): number {
  let depthBracket = 1
  let quote = ''
  let i = openIndex + 1
  while (i < src.length && depthBracket > 0) {
    const ch = src[i]
    if (quote) {
      if (ch === '\\') {
        i = readEscapeEnd(src, i)
        continue
      }
      if (ch === quote) quote = ''
      i++
      continue
    }
    if (ch === '\\') {
      i = readEscapeEnd(src, i)
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end >= 0 ? end + 2 : src.length
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depthBracket++
    else if (ch === ']') depthBracket--
    i++
  }
  return i
}

function isIdentChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 95 ||
    code >= 0x80
  )
}

function readIdent(src: string, start: number): { ident: string; endIndex: number } {
  let i = start
  let ident = ''
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length) {
      const end = readEscapeEnd(src, i)
      ident += src.slice(i, end)
      i = end
      continue
    }
    if (isIdentChar(ch)) {
      ident += ch
      i++
      continue
    }
    break
  }
  return { ident, endIndex: i }
}

function extractNthOfSelector(arg: string): string | null {
  let depthParen = 0
  let depthBracket = 0
  let quote = ''
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i]
    if (quote) {
      if (ch === '\\') {
        i = readEscapeEnd(arg, i) - 1
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '\\') {
      i = readEscapeEnd(arg, i) - 1
      continue
    }
    if (ch === '/' && arg[i + 1] === '*') {
      const end = arg.indexOf('*/', i + 2)
      i = end >= 0 ? end + 1 : arg.length - 1
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depthParen++
    else if (ch === ')' && depthParen > 0) depthParen--
    else if (ch === '[') depthBracket++
    else if (ch === ']' && depthBracket > 0) depthBracket--
    else if (depthParen === 0 && depthBracket === 0) {
      const prev = i === 0 ? ' ' : arg[i - 1]
      const next = i + 2 < arg.length ? arg[i + 2] : ''
      if (/\s/.test(prev) && (ch === 'o' || ch === 'O') && (arg[i + 1] === 'f' || arg[i + 1] === 'F') && /\s/.test(next)) {
        return arg.slice(i + 2).trim()
      }
    }
  }
  return null
}

function maxSelectorListSpecificity(selectorList: string): [number, number, number] {
  let best: [number, number, number] = [0, 0, 0]
  for (const part of splitSelectorList(selectorList)) {
    const spec = selectorSpecificity(part)
    if (compareSpecificity(spec, best) > 0) best = spec
  }
  return best
}

function selectorSpecificity(selector: string): [number, number, number] {
  let ids = 0
  let classes = 0
  let tags = 0
  let i = 0
  while (i < selector.length) {
    const ch = selector[i]
    if (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~' || ch === ',' || ch === '*' || ch === '|') {
      i++
      continue
    }
    if (ch === '/' && selector[i + 1] === '*') {
      const end = selector.indexOf('*/', i + 2)
      i = end >= 0 ? end + 2 : selector.length
      continue
    }
    if (ch === '"' || ch === "'") {
      const q = ch
      i++
      while (i < selector.length) {
        if (selector[i] === '\\') {
          i = readEscapeEnd(selector, i)
          continue
        }
        if (selector[i] === q) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '[') {
      classes++
      i = readBalancedBracket(selector, i)
      continue
    }
    if (ch === '#') {
      const { ident, endIndex } = readIdent(selector, i + 1)
      if (ident) ids++
      i = endIndex > i + 1 ? endIndex : i + 1
      continue
    }
    if (ch === '.') {
      const { ident, endIndex } = readIdent(selector, i + 1)
      if (ident) classes++
      i = endIndex > i + 1 ? endIndex : i + 1
      continue
    }
    if (ch === ':') {
      const isDoubleColon = selector[i + 1] === ':'
      const nameStart = isDoubleColon ? i + 2 : i + 1
      const { ident, endIndex } = readIdent(selector, nameStart)
      const name = ident.toLowerCase()
      i = endIndex > nameStart ? endIndex : nameStart
      if (isDoubleColon) {
        if (name) tags++
        if (selector[i] === '(') {
          const group = readBalancedParen(selector, i)
          i = group.endIndex
          if (name === 'slotted') {
            const [a, b, c] = maxSelectorListSpecificity(group.content)
            ids += a
            classes += b
            tags += c
          }
        }
        continue
      }
      if (selector[i] === '(') {
        const group = readBalancedParen(selector, i)
        i = group.endIndex
        if (name === 'where') {
          // :where(...) always contributes (0, 0, 0).
        } else if (name === 'is' || name === 'not' || name === 'has' || name === '-webkit-any' || name === '-moz-any') {
          const [a, b, c] = maxSelectorListSpecificity(group.content)
          ids += a
          classes += b
          tags += c
        } else if (name === 'nth-child' || name === 'nth-last-child') {
          classes++
          const ofSelector = extractNthOfSelector(group.content)
          if (ofSelector) {
            const [a, b, c] = maxSelectorListSpecificity(ofSelector)
            ids += a
            classes += b
            tags += c
          }
        } else if (name) {
          classes++
        }
        continue
      }
      if (name === 'before' || name === 'after' || name === 'first-line' || name === 'first-letter') {
        tags++
      } else if (name) {
        classes++
      }
      continue
    }
    if (ch === '\\' || isIdentChar(ch)) {
      const { ident, endIndex } = readIdent(selector, i)
      i = endIndex > i ? endIndex : i + 1
      if (selector[i] === '|') {
        i++
        continue
      }
      if (ident && !/^\d/.test(ident)) tags++
      continue
    }
    i++
  }
  return [ids, classes, tags]
}

function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

function mediaMatches(mediaText: string | undefined, win: Window | null): boolean {
  const trimmed = mediaText?.trim().toLowerCase() ?? ''
  if (!trimmed || trimmed === 'all' || trimmed === 'screen') return true
  if (trimmed === 'print') return false
  if (win && typeof win.matchMedia === 'function') {
    try {
      return win.matchMedia(trimmed).matches
    } catch {
      return true
    }
  }
  return true
}

function collectAuthorDisplayRules(doc: Document, win: Window | null): AuthorDisplayRule[] {
  const collected: AuthorDisplayRule[] = []
  let order = 0
  const walkRules = (rules: CSSRuleList | null | undefined) => {
    if (!rules) return
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as CSSRule & {
        selectorText?: string
        style?: CSSStyleDeclaration
        cssRules?: CSSRuleList
        media?: MediaList
      }
      if (typeof rule.selectorText === 'string' && rule.style) {
        const display = rule.style.getPropertyValue('display').trim().toLowerCase()
        if (display) {
          const selectors = splitSelectorList(rule.selectorText)
          if (selectors.length > 0) {
            collected.push({
              selectors,
              display,
              important: rule.style.getPropertyPriority('display').toLowerCase() === 'important',
              order: order++,
            })
          }
        }
      } else if (rule.cssRules) {
        if (rule.media && !mediaMatches(rule.media.mediaText, win)) continue
        walkRules(rule.cssRules)
      }
    }
  }
  const sheets: CSSStyleSheet[] = []
  if (doc.styleSheets) {
    for (let i = 0; i < doc.styleSheets.length; i++) sheets.push(doc.styleSheets[i])
  }
  const adopted = (doc as Document & { adoptedStyleSheets?: readonly CSSStyleSheet[] }).adoptedStyleSheets
  if (adopted) {
    for (const s of adopted) sheets.push(s)
  }
  for (const sheet of sheets) {
    if (sheet.disabled) continue
    if (sheet.media && !mediaMatches(sheet.media.mediaText, win)) continue
    try {
      walkRules(sheet.cssRules)
    } catch {
      // Cross-origin stylesheets deny cssRules access.
    }
  }
  return collected
}

function isHiddenByAuthorDisplay(el: Element, rules: readonly AuthorDisplayRule[]): boolean {
  const inlineStyle = (el as HTMLElement).style
  const inlineDisplay = inlineStyle?.getPropertyValue?.('display')?.trim().toLowerCase() ?? ''
  const inlineImportant = inlineDisplay ? inlineStyle.getPropertyPriority('display').toLowerCase() === 'important' : false
  if (inlineDisplay && inlineImportant) return inlineDisplay === 'none'

  const bestMatching = (importantOnly: boolean): { display: string; spec: [number, number, number]; order: number } | null => {
    let best: { display: string; spec: [number, number, number]; order: number } | null = null
    for (const rule of rules) {
      if (rule.important !== importantOnly) continue
      let matchedSpec: [number, number, number] | null = null
      for (const sel of rule.selectors) {
        let matched = false
        try {
          matched = el.matches(sel)
        } catch {
          matched = false
        }
        if (matched) {
          const spec = selectorSpecificity(sel)
          if (!matchedSpec || compareSpecificity(spec, matchedSpec) > 0) matchedSpec = spec
        }
      }
      if (!matchedSpec) continue
      if (
        !best ||
        compareSpecificity(matchedSpec, best.spec) > 0 ||
        (compareSpecificity(matchedSpec, best.spec) === 0 && rule.order > best.order)
      ) {
        best = { display: rule.display, spec: matchedSpec, order: rule.order }
      }
    }
    return best
  }

  const bestImportant = bestMatching(true)
  if (bestImportant) return bestImportant.display === 'none'
  if (inlineDisplay) return inlineDisplay === 'none'
  const bestNormal = bestMatching(false)
  if (bestNormal) return bestNormal.display === 'none'
  return false
}

function computedStyleOf(el: Element, win: Window | null, cache?: StyleCache): CSSStyleDeclaration | null {
  if (!win) return null
  if (!cache) return win.getComputedStyle(el)
  let style = cache.get(el)
  if (!style) {
    style = win.getComputedStyle(el)
    cache.set(el, style)
  }
  return style
}

function isBlockBoundary(el: Element, win: Window | null, cache?: StyleCache): boolean {
  if (el.tagName === 'BR') return true
  const display = computedStyleOf(el, win, cache)?.display
  if (!display) return false
  return (
    display === 'block' ||
    display === 'list-item' ||
    display === 'flex' ||
    display === 'grid' ||
    display === 'table' ||
    display === 'table-row' ||
    display === 'table-cell' ||
    display === 'table-caption' ||
    display === 'table-header-group' ||
    display === 'table-row-group' ||
    display === 'table-footer-group' ||
    display === 'flow-root'
  )
}

function isSubtreeSkipped(el: Element, win: Window | null, allowUntilFound: boolean, cache?: StyleCache): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true
  if (el.hasAttribute(CHUNK_ATTR) || el.hasAttribute('inert')) return true
  if (el.hasAttribute('hidden')) {
    if (!allowUntilFound || el.getAttribute('hidden') !== 'until-found') return true
  }
  if (computedStyleOf(el, win, cache)?.display === 'none') return true
  return false
}

function isTextHiddenByVisibility(parent: Element, win: Window | null, cache?: StyleCache): boolean {
  const vis = computedStyleOf(parent, win, cache)?.visibility
  return vis === 'hidden' || vis === 'collapse'
}

function hasHiddenAncestor(el: Element, stopAt: Element | null, win: Window | null, cache?: StyleCache): boolean {
  let cur: Element | null = el
  while (cur) {
    if (isSubtreeSkipped(cur, win, false, cache)) return true
    if (cur === stopAt) break
    cur = cur.parentElement
  }
  return false
}

/** Collect visible text nodes inside `root`, split into separate runs at block-element and `<br>` boundaries. */
function collectSearchableRuns(root: Element, win: Window | null, cache?: StyleCache): Text[][] {
  const runs: Text[][] = []
  let current: Text[] = []
  const flush = () => {
    if (current.length) {
      runs.push(current)
      current = []
    }
  }
  const visit = (node: Element) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        const t = child as Text
        if (t.data.length > 0 && !isTextHiddenByVisibility(node, win, cache)) {
          current.push(t)
        }
      } else if (child.nodeType === 1) {
        const el = child as Element
        if (el.hasAttribute(ROOT_HOST_ATTR)) {
          flush()
          continue
        }
        if (isSubtreeSkipped(el, win, false, cache)) {
          if (el.hasAttribute(CHUNK_ATTR) || isBlockBoundary(el, win, cache)) flush()
          continue
        }
        if (isBlockBoundary(el, win, cache)) {
          flush()
          if (el.tagName !== 'BR') visit(el)
          flush()
        } else {
          visit(el)
        }
      }
    }
  }
  visit(root)
  flush()
  return runs
}

type SourcePoint = { node: Text; offset: number }

/** Lowercase a whole run of text nodes while mapping each folded UTF-16 unit back to its exact source node and offset. */
function foldRun(nodes: readonly Text[]): { text: string; starts: SourcePoint[]; ends: SourcePoint[] } {
  let raw = ''
  const starts: SourcePoint[] = []
  const ends: SourcePoint[] = []
  for (const node of nodes) {
    const src = node.data
    raw += src
    let i = 0
    while (i < src.length) {
      const cp = src.codePointAt(i)!
      const step = cp > 0xffff ? 2 : 1
      const lowLen = src.slice(i, i + step).toLowerCase().length
      for (let j = 0; j < lowLen; j++) {
        starts.push({ node, offset: i })
        ends.push({ node, offset: i + step })
      }
      i += step
    }
  }
  const whole = foldText(raw)
  if (whole.length === starts.length) {
    return { text: whole, starts, ends }
  }
  // Fallback if any context-sensitive lowercasing rule alters UTF-16 length across the run.
  const fbStarts: SourcePoint[] = []
  const fbEnds: SourcePoint[] = []
  let prevLen = 0
  let prefix = ''
  for (const node of nodes) {
    const src = node.data
    let i = 0
    while (i < src.length) {
      const cp = src.codePointAt(i)!
      const step = cp > 0xffff ? 2 : 1
      prefix += src.slice(i, i + step)
      const nextLen = foldText(prefix).length
      const delta = Math.max(0, nextLen - prevLen)
      for (let j = 0; j < delta; j++) {
        fbStarts.push({ node, offset: i })
        fbEnds.push({ node, offset: i + step })
      }
      prevLen = nextLen
      i += step
    }
  }
  return { text: whole, starts: fbStarts, ends: fbEnds }
}

/**
 * The find hit that the browser holds in the selection when it fires `beforematch` (Firefox does this, Chrome does not):
 * the query text, the row, and which match of the query in the row it is.
 */
export type SelectedHit = { query: string; row: number; nth: number }

export function hitOfSelection(
  range: Range,
  chunkText: string,
  firstRow: number,
  fullRowText?: string,
  colStart = 0,
): SelectedHit | null {
  if (range.collapsed || range.startContainer !== range.endContainer || range.startContainer.nodeType !== 3) return null
  const query = foldText(chunkText.slice(range.startOffset, range.endOffset))
  if (!query || /[\t\n]/.test(query)) return null
  const row = rowAtOffset(chunkText, range.startOffset, firstRow)
  const lineStart = chunkText.lastIndexOf('\n', range.startOffset - 1) + 1
  const lineEnd = chunkText.indexOf('\n', lineStart)
  const chunkLine = chunkText.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
  const before = foldText(chunkText.slice(lineStart, range.startOffset)).split('\t')
  const relCol = before.length - 1
  const absCol = colStart + relCol
  // Count prior matches against the full row text so already-rendered columns are not skipped on partial-column bands.
  const fullCells = foldText(fullRowText ?? chunkLine).split('\t')
  let nth = 0
  for (let c = 0; c < absCol; c++) nth += countOf(fullCells[c] ?? '', query)
  nth += countOf(before[relCol] ?? '', query)
  return { query, row, nth }
}

/**
 * The range of the `nth` match (from 0) of `query` (case-folded) in the visible text of a real row, cell by cell
 * (the direct children of the row), in DOM order. Skips hidden, inert, and index descendants, does not join text
 * across block boundaries, and tracks exact UTF-16 source offsets during case folding.
 */
export function rangeOfHit(rowEl: Element, query: string, nth: number): Range | null {
  const q = foldText(query)
  if (!q || !Number.isSafeInteger(nth) || nth < 0) return null
  const doc = rowEl.ownerDocument
  const win = doc.defaultView
  if (hasHiddenAncestor(rowEl, doc.documentElement, win)) return null
  let left = nth
  for (const cell of Array.from(rowEl.children)) {
    if (cell.hasAttribute(ROOT_HOST_ATTR) || isSubtreeSkipped(cell, win, false)) continue
    const runs = collectSearchableRuns(cell, win)
    for (const nodes of runs) {
      const { text, starts, ends } = foldRun(nodes)
      const here = countOf(text, q)
      if (left >= here) {
        left -= here
        continue
      }
      let at = -1
      for (let i = 0; i <= left; i++) at = text.indexOf(q, at < 0 ? 0 : at + q.length)
      const start = starts[at]
      const end = ends[at + q.length - 1]
      if (!start || !end) return null
      const r = doc.createRange()
      r.setStart(start.node, start.offset)
      r.setEnd(end.node, end.offset)
      return r
    }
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

type OmittedRunSpec = { colStart: number; colEnd: number; text: string }
type RowChunkRun = { el: HTMLElement; text: Text; colStart: number; colEnd: number }
type RowChunkMeta = { band: number; row: number; colStart: number; colEnd: number }
type RowChunkEntry = { rowEl: HTMLElement; runs: RowChunkRun[] }

function omittedRunsOf(parts: readonly string[], renderedSet: ReadonlySet<number>): OmittedRunSpec[] {
  const runs: OmittedRunSpec[] = []
  let col = 0
  while (col < parts.length) {
    if (renderedSet.has(col)) {
      col++
      continue
    }
    const colStart = col
    while (col < parts.length && !renderedSet.has(col)) col++
    const colEnd = col - 1
    runs.push({ colStart, colEnd, text: parts.slice(colStart, colEnd + 1).join('\t') })
  }
  return runs
}

function findRenderedCellMap(rowEl: HTMLElement, renderedCols: readonly number[]): Map<number, HTMLElement> {
  const map = new Map<number, HTMLElement>()
  if (renderedCols.length === 0) return map
  const nonChunks = Array.from(rowEl.children).filter(
    (el): el is HTMLElement => el.nodeType === 1 && !el.hasAttribute(CHUNK_ATTR),
  )

  let foundExplicit = false
  for (const child of nonChunks) {
    const attr = child.getAttribute('data-col')
    if (attr !== null) {
      const col = Number(attr)
      if (Number.isSafeInteger(col) && col >= 0) {
        map.set(col, child)
        foundExplicit = true
      }
    }
  }
  if (foundExplicit) return map

  if (nonChunks.length === renderedCols.length) {
    for (let i = 0; i < renderedCols.length; i++) map.set(renderedCols[i], nonChunks[i])
    return map
  }

  const semanticCells = nonChunks.filter(
    (el) => el.classList.contains('td') || el.getAttribute('role') === 'cell' || el.getAttribute('role') === 'gridcell',
  )
  if (semanticCells.length === renderedCols.length) {
    for (let i = 0; i < renderedCols.length; i++) map.set(renderedCols[i], semanticCells[i])
    return map
  }

  const nonHiddenChildren = nonChunks.filter((el) => el.getAttribute('aria-hidden') !== 'true')
  if (nonHiddenChildren.length === renderedCols.length) {
    for (let i = 0; i < renderedCols.length; i++) map.set(renderedCols[i], nonHiddenChildren[i])
    return map
  }

  return map
}

function placeRunInRow(
  rowEl: HTMLElement,
  runEl: HTMLElement,
  colStart: number,
  colEnd: number,
  renderedCols: readonly number[],
  cellMap: ReadonlyMap<number, HTMLElement>,
) {
  let nextAnchor: HTMLElement | undefined
  for (const col of renderedCols) {
    if (col > colEnd) {
      nextAnchor = cellMap.get(col)
      if (nextAnchor) break
    }
  }
  if (nextAnchor) {
    if (runEl.parentNode !== rowEl || runEl.nextSibling !== nextAnchor) {
      nextAnchor.before(runEl)
    }
    return
  }
  let prevAnchor: HTMLElement | undefined
  for (let i = renderedCols.length - 1; i >= 0; i--) {
    const col = renderedCols[i]
    if (col < colStart) {
      prevAnchor = cellMap.get(col)
      if (prevAnchor) break
    }
  }
  if (prevAnchor) {
    if (runEl.parentNode !== rowEl || prevAnchor.nextSibling !== runEl) {
      prevAnchor.after(runEl)
    }
    return
  }
  if (runEl.parentNode !== rowEl) rowEl.append(runEl)
}

export function createNativeFind(options: NativeFindOptions): NativeFind {
  const { host, rowCount, rowHeight, onActiveRow, onReveal, onReset } = options
  assertRowCount(rowCount)
  assertPositiveFinite(rowHeight, 'rowHeight')
  const per = options.rowsPerChunk ?? DEFAULT_ROWS_PER_CHUNK
  assertRowsPerChunk(per)
  const sparseMax = options.sparseMaxChunks ?? DEFAULT_SPARSE_MAX_CHUNKS
  if (!Number.isSafeInteger(sparseMax) || sparseMax < 0) {
    throw new RangeError('sparseMaxChunks must be a non-negative safe integer')
  }
  const rowTop = options.rowTop ?? 0
  assertFinite(rowTop, 'rowTop')

  const doc = host.ownerDocument
  const win = doc.defaultView as Window
  const hostId = String(nextHostId++)
  host.setAttribute(ROOT_HOST_ATTR, hostId)
  const startedAt = win.performance.now()
  const count = chunkCount(rowCount, per)

  // The cells of a row, as the data holds them (tabs and line breaks removed).
  const cellsOf = (i: number): string[] =>
    options.getRowCells ? options.getRowCells(i).map(cleanCell) : cleanLine(options.getRowText(i)).split('\t')
  // The index line of a row.
  const lineOf = (i: number): string =>
    options.getRowCells ? options.getRowCells(i).map(cleanCell).join('\t') : cleanLine(options.getRowText(i))
  const lines = Array.from({ length: rowCount }, (_, i) => lineOf(i))
  let lower: string[] | null = null // built only when sparse mode is enabled and a query arrives (Firefox only)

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
  let textLength = 0
  for (let k = 0; k < count; k++) {
    const [first] = rowsOfChunk(k, rowCount, per)
    const d = doc.createElement('div')
    d.setAttribute(CHUNK_ATTR, String(k))
    d.setAttribute('hidden', 'until-found')
    d.setAttribute('aria-hidden', 'true')
    d.style.cssText =
      `position:absolute;left:0;top:${rowTop + first * rowHeight}px;margin:0;padding:0;white-space:pre;` +
      `font:12px/${rowHeight}px monospace;color:transparent;pointer-events:none;user-select:none`
    const value = bandText(k)
    textLength += value.length
    const t = doc.createTextNode(value)
    d.append(t)
    texts.push(t)
    chunks.push(d)
    fragment.append(d)
  }
  host.append(fragment)
  const buildMs = win.performance.now() - startedAt

  // "full": every chunk is in the page. "sparse": opt-in mode when sparseMaxChunks > 0 and Firefox exposes the query.
  let mode: NativeFindMode = 'full'
  let keep = new Set<number>()
  let attached: number[] = [] // sorted attached chunk indices while in sparse mode
  let query = ''
  let hasReveal = false
  let lastRevealBand = -1
  const revealed = new Set<HTMLElement>() // chunks that the browser showed: hide them again on the next frame
  const hostBeforeChunk = new Set<number>() // bands revealed on a backward jump: place bandHost before chunk
  const hosts = new Map<number, HTMLElement>()
  const bandObservers = new Map<number, MutationObserver>()
  const rowChunks = new Map<number, Map<number, RowChunkEntry>>() // per-row ordered hidden runs for partial bands
  const rowChunkMeta = new Map<HTMLElement, RowChunkMeta>()
  let hideFrame = 0
  let destroyed = false

  // Strict DOM ownership checks: ignore nodes outside host or owned by a nested/sibling Scrollport instance.
  const isInNestedHost = (n: Node | null): boolean => {
    if (!n || !host.contains(n)) return false
    const e = n.nodeType === 1 ? (n as Element) : n.parentElement
    if (!e || e === host) return false
    const nearest = e.closest(`[${ROOT_HOST_ATTR}]`)
    return nearest !== null && nearest !== host
  }

  const ownedChunkOf = (n: Node | null): HTMLElement | null => {
    if (!n || !host.contains(n) || isInNestedHost(n)) return null
    const e = n.nodeType === 1 ? (n as Element) : n.parentElement
    const c = e ? e.closest<HTMLElement>(`[${CHUNK_ATTR}]`) : null
    if (!c || !host.contains(c) || isInNestedHost(c)) return null
    if (c.hasAttribute(ROW_CHUNK_ATTR)) return rowChunkMeta.has(c) ? c : null
    const k = Number(c.getAttribute(CHUNK_ATTR))
    return Number.isSafeInteger(k) && chunks[k] === c ? c : null
  }

  const ownedHostOf = (n: Node | null): HTMLElement | null => {
    if (!n || !host.contains(n) || isInNestedHost(n)) return null
    const e = n.nodeType === 1 ? (n as Element) : n.parentElement
    const h = e ? e.closest<HTMLElement>(`[${HOST_ATTR}]`) : null
    if (!h || !host.contains(h) || isInNestedHost(h)) return null
    const k = Number(h.getAttribute(HOST_ATTR))
    return Number.isSafeInteger(k) && hosts.get(k) === h ? h : null
  }

  const ownedRowOf = (n: Node | null): HTMLElement | null => {
    if (!n || !host.contains(n) || isInNestedHost(n)) return null
    const e = n.nodeType === 1 ? (n as Element) : n.parentElement
    const rowEl = e ? e.closest<HTMLElement>('[data-row]') : null
    if (!rowEl || !host.contains(rowEl) || isInNestedHost(rowEl)) return null
    const h = ownedHostOf(rowEl)
    return h && h.contains(rowEl) ? rowEl : null
  }

  const directRowsOfBand = (k: number, first: number, end: number): Map<number, HTMLElement> => {
    const byRow = new Map<number, HTMLElement>()
    const h = hosts.get(k)
    if (!h) return byRow
    for (const child of Array.from(h.children)) {
      const attr = child.getAttribute('data-row')
      if (attr !== null) {
        const idx = Number(attr)
        if (Number.isSafeInteger(idx) && idx >= first && idx < end) byRow.set(idx, child as HTMLElement)
      }
    }
    return byRow
  }

  function bandHost(k: number): HTMLElement {
    if (!Number.isSafeInteger(k) || k < 0 || k >= count) {
      throw new RangeError('band must be a valid chunk index')
    }
    let h = hosts.get(k)
    if (!h) {
      h = doc.createElement('div')
      h.setAttribute(HOST_ATTR, String(k))
      h.style.cssText = `position:absolute;left:0;top:${rowTop + k * per * rowHeight}px;min-width:100%;width:max-content`
      hosts.set(k, h)
    }
    return h
  }

  // Place each real band host next to its chunk: after for forward reveals, before for backward reveals.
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

  /**
   * Decide whether a beforematch on band `k` places `bandHost(k)` before `chunks[k]` (backward jump) or after it
   * (forward jump). Monotonic jumps compare `k` against `lastRevealBand` while that band stays real, or against the
   * span `[minReal, maxReal]` of currently real bands (defaulting to forward inside the span).
   *
   * Wrap-around note: Chrome `beforematch` exposes no search direction. A forward wrap from a high band to band 0
   * evaluates `k < lastRevealBand` (backward placement), and a reverse wrap from band 0 to a high band evaluates
   * `k > lastRevealBand` (forward placement).
   */
  function isBackwardJump(k: number): boolean {
    if (lastRevealBand >= 0 && real.has(lastRevealBand) && k !== lastRevealBand) {
      return k < lastRevealBand
    }
    if (real.size > 0) {
      let minReal = Infinity
      let maxReal = -1
      for (const b of real.keys()) {
        if (b < minReal) minReal = b
        if (b > maxReal) maxReal = b
      }
      if (k < minReal) return true
      if (k > maxReal) return false
    }
    return false
  }

  function unobserveBand(k: number) {
    const obs = bandObservers.get(k)
    if (obs) {
      obs.disconnect()
      bandObservers.delete(k)
    }
  }

  function observePartialBand(k: number) {
    const ObserverCtor = (win as Window & typeof globalThis).MutationObserver
    if (typeof ObserverCtor !== 'function') return
    const h = hosts.get(k)
    if (!h) {
      unobserveBand(k)
      return
    }
    if (bandObservers.has(k)) return
    const obs = new ObserverCtor(() => {
      if (destroyed) return
      const cells = real.get(k)
      if (cells === undefined || cells === null) {
        unobserveBand(k)
        return
      }
      if (needsPartialResync(k)) syncBandText(k)
    })
    obs.observe(h, { childList: true })
    bandObservers.set(k, obs)
  }

  function clearRowChunks(k: number) {
    const map = rowChunks.get(k)
    if (!map) return
    for (const entry of map.values()) {
      for (const run of entry.runs) {
        revealed.delete(run.el)
        rowChunkMeta.delete(run.el)
        run.el.remove()
      }
    }
    rowChunks.delete(k)
  }

  function canUseRowChunks(
    first: number,
    end: number,
    byRow: ReadonlyMap<number, HTMLElement>,
    cells: readonly number[],
  ): boolean {
    if (byRow.size === 0) return false
    for (let i = first; i < end; i++) {
      if (!byRow.has(i) && /[^\t]/.test(realLine(lines[i], cells))) return false
    }
    return true
  }

  function needsPartialResync(k: number): boolean {
    const cells = real.get(k)
    if (cells === undefined || cells === null) return false
    const [first, end] = rowsOfChunk(k, rowCount, per)
    if (end <= first) return false
    const byRow = directRowsOfBand(k, first, end)
    const eligible = canUseRowChunks(first, end, byRow, cells)
    const map = rowChunks.get(k)
    if (!map) return eligible
    if (!eligible) return true
    for (let i = first; i < end; i++) {
      const rowEl = byRow.get(i)
      const entry = map.get(i)
      if (!rowEl) {
        if (entry) return true
        continue
      }
      if (!entry || entry.rowEl !== rowEl) return true
      for (const run of entry.runs) {
        if (run.el.parentNode !== rowEl) return true
      }
    }
    return false
  }

  function syncBandText(k: number) {
    const cells = real.get(k)
    const [first, end] = rowsOfChunk(k, rowCount, per)
    if (cells !== undefined && cells !== null && end > first) {
      const byRow = directRowsOfBand(k, first, end)
      if (canUseRowChunks(first, end, byRow, cells)) {
        // Place each loaded row's omitted column runs inside that row in ascending logical column order.
        const renderedSet = new Set(cells)
        let map = rowChunks.get(k)
        if (!map) {
          map = new Map()
          rowChunks.set(k, map)
        }
        for (let i = first; i < end; i++) {
          const rowEl = byRow.get(i)
          const prevEntry = map.get(i)
          if (!rowEl) {
            if (prevEntry) {
              for (const run of prevEntry.runs) {
                revealed.delete(run.el)
                rowChunkMeta.delete(run.el)
                run.el.remove()
              }
              map.delete(i)
            }
            continue
          }
          const parts = lines[i].split('\t')
          const specs = omittedRunsOf(parts, renderedSet)
          const cellMap = findRenderedCellMap(rowEl, cells)
          const prevByKey = new Map<string, RowChunkRun>()
          if (prevEntry) {
            for (const run of prevEntry.runs) {
              prevByKey.set(`${run.colStart}:${run.colEnd}`, run)
            }
          }
          const nextRuns: RowChunkRun[] = []
          const kept = new Set<HTMLElement>()
          for (const spec of specs) {
            const key = `${spec.colStart}:${spec.colEnd}`
            let run = prevByKey.get(key)
            if (!run) {
              const d = doc.createElement('div')
              d.setAttribute(CHUNK_ATTR, String(k))
              d.setAttribute(ROW_CHUNK_ATTR, String(i))
              d.setAttribute(COL_CHUNK_ATTR, String(spec.colStart))
              d.setAttribute('hidden', 'until-found')
              d.setAttribute('aria-hidden', 'true')
              d.style.cssText =
                `position:absolute;left:0;top:0;margin:0;padding:0;white-space:pre;` +
                `font:12px/${rowHeight}px monospace;color:transparent;pointer-events:none;user-select:none`
              const t = doc.createTextNode(spec.text)
              d.append(t)
              run = { el: d, text: t, colStart: spec.colStart, colEnd: spec.colEnd }
              rowChunkMeta.set(d, { band: k, row: i, colStart: spec.colStart, colEnd: spec.colEnd })
            } else {
              setText(run.text, spec.text)
              if (!revealed.has(run.el) && !run.el.hasAttribute('hidden')) {
                run.el.setAttribute('hidden', 'until-found')
              }
            }
            placeRunInRow(rowEl, run.el, spec.colStart, spec.colEnd, cells, cellMap)
            kept.add(run.el)
            nextRuns.push(run)
          }
          if (prevEntry) {
            for (const run of prevEntry.runs) {
              if (!kept.has(run.el)) {
                revealed.delete(run.el)
                rowChunkMeta.delete(run.el)
                run.el.remove()
              }
            }
          }
          map.set(i, { rowEl, runs: nextRuns })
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
    const full = new Set<number>()
    for (const k of fullBands) if (Number.isSafeInteger(k) && k >= 0 && k < count) full.add(k)
    const sorted = cells ? [...new Set(cells.filter((c) => Number.isSafeInteger(c) && c >= 0))].sort((x, y) => x - y) : null
    const next = new Map<number, readonly number[] | null>()
    for (const k of bands) if (Number.isSafeInteger(k) && k >= 0 && k < count) next.set(k, full.has(k) ? null : sorted)
    for (const k of full) next.set(k, null)
    const old = real
    const changed: number[] = []
    for (const [k, c] of next) {
      if (!old.has(k) || !sameCells(old.get(k), c) || (c !== null && needsPartialResync(k))) {
        changed.push(k)
      }
    }
    for (const k of old.keys()) if (!next.has(k)) changed.push(k)
    if (!changed.length) return
    real = next
    for (const k of changed) {
      if (next.has(k)) {
        // Attach the chunk before placing the band host so sparse mode does not move the host twice.
        if (mode === 'sparse') attachChunk(k)
        placeHost(k)
        syncBandText(k)
        if (next.get(k) !== null) observePartialBand(k)
        else unobserveBand(k)
      } else {
        // Restore hidden="until-found" synchronously so a same-frame jump back to this band still fires beforematch.
        unobserveBand(k)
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
    if (destroyed || sparseMax <= 0) return
    if (!q || /\s/.test(q)) {
      if (mode !== 'full') {
        mode = 'full'
        keep = new Set()
        reconcile()
      }
      return
    }
    lower ??= lines.map((l) => foldText(l))
    const set = chunksOfQuery(lower, foldText(q), per, sparseMax)
    mode = set && set.size ? 'sparse' : 'full'
    keep = set ?? new Set()
    reconcile()
  }

  // The browser shows a hidden chunk after `beforematch`. Hide revealed chunks again on the next frame.
  function hideRevealed() {
    hideFrame = 0
    if (destroyed) return
    for (const d of revealed) {
      if (d.parentNode && !d.hasAttribute('hidden')) d.setAttribute('hidden', 'until-found')
    }
    revealed.clear()
  }

  function reset() {
    if (destroyed) return
    query = ''
    mode = 'full'
    keep = new Set()
    hasReveal = false
    lastRevealBand = -1
    hostBeforeChunk.clear()
    if (hideFrame) {
      win.cancelAnimationFrame(hideFrame)
      hideFrame = 0
    }
    for (const d of revealed) {
      if (d.parentNode && !d.hasAttribute('hidden')) d.setAttribute('hidden', 'until-found')
    }
    revealed.clear()
    reconcile()
    onReset?.()
  }

  // A find hit inside a hidden chunk, before the browser shows the match: draw the band as real cells now.
  const onBeforeMatch = (e: Event) => {
    if (destroyed) return
    const c = ownedChunkOf(e.target as Node)
    if (!c) return
    const meta = rowChunkMeta.get(c)
    const k = meta ? meta.band : Number(c.getAttribute(CHUNK_ATTR))
    const [first, end] = rowsOfChunk(k, rowCount, per)
    // Firefox holds the find hit in the selection already: read it before the swap, using full row text for exact nth.
    const sel = doc.getSelection()
    let hit: SelectedHit | null = null
    if (sel && sel.rangeCount && c.firstChild && c.contains(sel.getRangeAt(0).startContainer)) {
      const r = sel.getRangeAt(0)
      const chunkText = (c.firstChild as Text).data
      const firstRow = meta ? meta.row : first
      const hitRow = meta ? meta.row : rowAtOffset(chunkText, r.startOffset, firstRow)
      const colStart = meta ? meta.colStart : 0
      hit = hitOfSelection(r, chunkText, firstRow, lines[hitRow], colStart)
    }
    if (!meta) {
      if (isBackwardJump(k)) hostBeforeChunk.add(k)
      else hostBeforeChunk.delete(k)
    }
    lastRevealBand = k
    revealed.add(c)
    hasReveal = true
    onReveal?.(k, first, end)
    if (destroyed) return
    if (real.has(k)) placeHost(k)
    if (hit && sel) {
      const bandEl = hosts.get(k)
      const rowEl = bandEl ? directRowsOfBand(k, first, end).get(hit.row) ?? null : null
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

  // Firefox moves the page selection onto the find match: scope strictly to nodes owned by this grid.
  const onSelection = () => {
    if (destroyed) return
    const s = doc.getSelection()
    if (!s) return
    const a = s.anchorNode
    const f = s.focusNode
    const text = s.toString()
    if (!a || !text) return
    if (!host.contains(a) || (f && !host.contains(f))) return
    const c = ownedChunkOf(a)
    const rowEl = c ? null : ownedRowOf(a)
    if (!c && !rowEl) return
    if (f && f !== a) {
      const fc = ownedChunkOf(f)
      const fRowEl = fc ? null : ownedRowOf(f)
      if (!fc && !fRowEl) return
    }
    let row = -1
    if (c && c.firstChild) {
      const meta = rowChunkMeta.get(c)
      row = meta
        ? meta.row
        : rowAtOffset((c.firstChild as Text).data, s.anchorOffset, Number(c.getAttribute(CHUNK_ATTR)) * per)
    } else if (rowEl) {
      const parsed = Number(rowEl.getAttribute('data-row'))
      if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed < rowCount) row = parsed
    }
    if (row >= 0) {
      if (!doc.hasFocus()) lastRevealBand = chunkOfRow(row, per)
      onActiveRow?.(row)
      if (destroyed) return
    }
    if (!doc.hasFocus()) {
      const q = foldText(text)
      if (q !== query) {
        query = q
        setQuery(q)
      }
    }
  }

  // Reset active Find state on page-delivered Escape or Ctrl+F/Cmd+F (menu and mouse closes emit no page key event).
  const onKey = (e: KeyboardEvent) => {
    if (destroyed) return
    if (e.key === 'Escape' && (query || mode !== 'full' || hasReveal)) {
      reset()
      return
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
      if (query || mode !== 'full' || hasReveal) reset()
    }
  }

  host.addEventListener('beforematch', onBeforeMatch)
  doc.addEventListener('selectionchange', onSelection)
  win.addEventListener('keydown', onKey, true)

  function audit(q: string): NativeFindAudit {
    q = foldText(q)
    const occurrences = (text: string): number => countOf(text, q)
    const expected = new Map<number, number>()
    let expectedOccurrences = 0
    for (let i = 0; i < rowCount; i++) {
      let c = 0
      for (const cell of cellsOf(i)) c += occurrences(foldText(cell))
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

    const styleCache: StyleCache = new Map()
    const authorDisplayRules = collectAuthorDisplayRules(doc, win)
    const cssApi = (win as (Window & typeof globalThis) | null)?.CSS
    const uaSupportsUntilFound = Boolean(cssApi?.supports?.('content-visibility', 'hidden'))

    const isDisplayNone = (cur: Element): boolean => {
      if (cur.getAttribute('hidden') === 'until-found' && !uaSupportsUntilFound) {
        return isHiddenByAuthorDisplay(cur, authorDisplayRules)
      }
      return computedStyleOf(cur, win, styleCache)?.display === 'none'
    }

    const hostHidden = (() => {
      let cur: Element | null = host
      while (cur) {
        if (SKIP_TAGS.has(cur.tagName) || cur.hasAttribute('inert')) return true
        if (cur.hasAttribute('hidden') && cur.getAttribute('hidden') !== 'until-found') return true
        if (isDisplayNone(cur)) return true
        cur = cur.parentElement
      }
      return false
    })()

    const hiddenCache = new Map<Element, boolean>()
    const isHiddenFromHost = (el: Element): boolean => {
      if (hostHidden) return true
      const chain: Element[] = []
      let cur: Element | null = el
      let hidden = false
      while (cur && cur !== host) {
        const cached = hiddenCache.get(cur)
        if (cached !== undefined) {
          hidden = cached
          break
        }
        chain.push(cur)
        if (
          SKIP_TAGS.has(cur.tagName) ||
          cur.hasAttribute('inert') ||
          (cur.hasAttribute('hidden') && cur.getAttribute('hidden') !== 'until-found') ||
          isDisplayNone(cur)
        ) {
          hidden = true
          break
        }
        cur = cur.parentElement
      }
      for (const node of chain) hiddenCache.set(node, hidden)
      return hidden
    }

    const visitedCells = new Set<Element>()
    const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = (n as Text).parentElement
      if (!el) continue
      if (isInNestedHost(el)) continue
      if (isHiddenFromHost(el) || isTextHiddenByVisibility(el, win, styleCache)) continue

      const ck = ownedChunkOf(el)
      if (ck) {
        const rawText = (n as Text).data
        const text = rawText.toLowerCase()
        const meta = rowChunkMeta.get(ck)
        if (meta) {
          const row = meta.row
          const want =
            row < rowCount ? lines[row].split('\t').slice(meta.colStart, meta.colEnd + 1).join('\t').toLowerCase() : ''
          if (text !== want && corrupt.length < 5) corrupt.push(row)
          for (const cell of foldText(rawText).split('\t')) {
            const c = occurrences(cell)
            if (c) {
              total += c
              seen.set(row, (seen.get(row) ?? 0) + c)
            }
          }
          continue
        }
        const k = Number(ck.getAttribute(CHUNK_ATTR))
        const base = k * per
        const ls = text.split('\n')
        const foldedLs = foldText(rawText).split('\n')
        const useRowChunks = rowChunks.has(k)
        for (let j = 0; j < ls.length; j++) {
          const row = base + j
          const want = useRowChunks ? '' : row < rowCount ? lineNow(row).toLowerCase() : ''
          if (ls[j] !== want && corrupt.length < 5) corrupt.push(row)
          for (const cell of foldedLs[j].split('\t')) {
            const c = occurrences(cell)
            if (c) {
              total += c
              seen.set(row, (seen.get(row) ?? 0) + c)
            }
          }
        }
        continue
      }

      if (el.closest(`[${CHUNK_ATTR}]`)) continue

      const rowEl = ownedRowOf(el)
      if (rowEl) {
        let cell: Element = el
        while (cell.parentElement && cell.parentElement !== rowEl) cell = cell.parentElement
        if (cell === rowEl) {
          const c = occurrences(foldText((n as Text).data))
          if (c) {
            const row = Number(rowEl.getAttribute('data-row'))
            total += c
            realMatches += c
            seen.set(row, (seen.get(row) ?? 0) + c)
          }
          continue
        }
        if (visitedCells.has(cell)) continue
        visitedCells.add(cell)
        if (cell.hasAttribute(ROOT_HOST_ATTR) || isSubtreeSkipped(cell, win, false, styleCache)) continue
        const row = Number(rowEl.getAttribute('data-row'))
        const runs = collectSearchableRuns(cell, win, styleCache)
        for (const runNodes of runs) {
          const runText = foldText(runNodes.map((t) => t.data).join(''))
          const c = occurrences(runText)
          if (c) {
            total += c
            realMatches += c
            seen.set(row, (seen.get(row) ?? 0) + c)
          }
        }
        continue
      }

      const text = foldText((n as Text).data)
      const c = occurrences(text)
      if (!c) continue
      total += c
      other.push(`${el.id || el.tagName.toLowerCase()} ${JSON.stringify(text.slice(0, 20))}`)
    }

    return {
      expected: expected.size,
      expectedOccurrences,
      findable: seen.size,
      total,
      missing: [...expected.entries()].filter(([i, want]) => (seen.get(i) ?? 0) < want).map(([i]) => i),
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
      if (destroyed) return
      destroyed = true
      host.removeEventListener('beforematch', onBeforeMatch)
      doc.removeEventListener('selectionchange', onSelection)
      win.removeEventListener('keydown', onKey, true)
      win.cancelAnimationFrame(hideFrame)
      hideFrame = 0
      for (const k of [...bandObservers.keys()]) unobserveBand(k)
      for (const k of [...rowChunks.keys()]) clearRowChunks(k)
      rowChunkMeta.clear()
      for (const c of chunks) c.remove()
      for (const h of hosts.values()) h.remove()
      hosts.clear()
      real.clear()
      revealed.clear()
      hostBeforeChunk.clear()
      attached = []
      if (host.getAttribute(ROOT_HOST_ATTR) === hostId) host.removeAttribute(ROOT_HOST_ATTR)
    },
  }
}
