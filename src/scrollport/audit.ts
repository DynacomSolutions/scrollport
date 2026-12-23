/**
 * Audit for tests and tools: count what native find can match for a query, and compare it with the data. A page does not
 * need this module, so the core does not load it.
 */
import { internalsOf, type NativeFind } from './core'
import {
  CHUNK_ATTR,
  ROOT_HOST_ATTR,
  SKIP_TAGS,
  collapseText,
  collectSearchableRuns,
  computedStyleOf,
  countOf,
  foldText,
  isSubtreeSkipped,
  isTextHiddenByVisibility,
  type StyleCache,
} from './text'

export type NativeFindAudit = {
  /** The browser fires `beforematch`. When `false`, the find bar cannot reach the index, whatever the counts say. */
  supported: boolean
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

/** Count what native find can match for `query` inside the host of `find`, and compare it with the data. */
export function auditNativeFind(find: NativeFind, query: string): NativeFindAudit {
  const { host, per, collapseSpaces, cellsOf, lineOf, lineNow, rowChunkMeta, usesRowChunks, isInNestedHost, ownedChunkOf, ownedRowOf } =
    internalsOf(find)
  const { rowCount } = find
  const doc = host.ownerDocument
  const win = doc.defaultView as Window
  const visible = (text: string) => (collapseSpaces ? collapseText(text) : text)
  const q = foldText(query)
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

  const isDisplayNone = (cur: Element): boolean => {
    if (cur.getAttribute('hidden') === 'until-found' && !find.supported) {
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
          row < rowCount ? lineOf(row).split('\t').slice(meta.colStart, meta.colEnd + 1).join('\t').toLowerCase() : ''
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
      const useRowChunks = usesRowChunks(k)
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
        const runText = visible(foldText(runNodes.map((t) => t.data).join('')))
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
    supported: find.supported,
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
