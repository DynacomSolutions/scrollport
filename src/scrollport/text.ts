/** Text folding and visible-text helpers. Internal: the core and the audit share them. */

export const CHUNK_ATTR = 'data-sp-chunk'
export const ROW_CHUNK_ATTR = 'data-sp-row'
export const COL_CHUNK_ATTR = 'data-sp-col'
export const HOST_ATTR = 'data-sp-rows'
export const ROOT_HOST_ATTR = 'data-sp-host'
export const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'])

/** Fold case for matching, normalising Greek final sigma (`ς`) to medial sigma (`σ`). */
export function foldText(text: string): string {
  return text.toLowerCase().replace(/\u03c2/g, '\u03c3')
}

/** Number of times `needle` (case-folded) occurs in `text` (case-folded), without overlap. */
export function countOf(text: string, needle: string): number {
  let c = 0
  if (!needle) return 0
  for (let p = text.indexOf(needle); p >= 0; p = text.indexOf(needle, p + needle.length)) c++
  return c
}

const COLLAPSIBLE = /[\t\n\f\r]| {2}|^ | $/

/** Collapse white space as `white-space: normal` and `nowrap` do. A no-break space stays. */
export function collapseText(text: string): string {
  return COLLAPSIBLE.test(text) ? text.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '') : text
}

export type StyleCache = Map<Element, CSSStyleDeclaration>

export function computedStyleOf(el: Element, win: Window | null, cache?: StyleCache): CSSStyleDeclaration | null {
  if (!win) return null
  if (!cache) return win.getComputedStyle(el)
  let style = cache.get(el)
  if (!style) {
    style = win.getComputedStyle(el)
    cache.set(el, style)
  }
  return style
}

export function isBlockBoundary(el: Element, win: Window | null, cache?: StyleCache): boolean {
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

export function isSubtreeSkipped(el: Element, win: Window | null, allowUntilFound: boolean, cache?: StyleCache): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true
  if (el.hasAttribute(CHUNK_ATTR) || el.hasAttribute('inert')) return true
  if (el.hasAttribute('hidden')) {
    if (!allowUntilFound || el.getAttribute('hidden') !== 'until-found') return true
  }
  if (computedStyleOf(el, win, cache)?.display === 'none') return true
  return false
}

export function isTextHiddenByVisibility(parent: Element, win: Window | null, cache?: StyleCache): boolean {
  const vis = computedStyleOf(parent, win, cache)?.visibility
  return vis === 'hidden' || vis === 'collapse'
}

export function hasHiddenAncestor(el: Element, stopAt: Element | null, win: Window | null, cache?: StyleCache): boolean {
  let cur: Element | null = el
  while (cur) {
    if (isSubtreeSkipped(cur, win, false, cache)) return true
    if (cur === stopAt) break
    cur = cur.parentElement
  }
  return false
}

/** Collect visible text nodes inside `root`, split into separate runs at block-element and `<br>` boundaries. */
export function collectSearchableRuns(root: Element, win: Window | null, cache?: StyleCache): Text[][] {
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

type TextSource = { readonly data: string }
export type SourcePoint<T extends TextSource = Text> = { node: T; offset: number }
export type FoldedRun<T extends TextSource = Text> = { text: string; starts: SourcePoint<T>[]; ends: SourcePoint<T>[] }

/** Lowercase a whole run of text nodes while mapping each folded UTF-16 unit back to its exact source node and offset. */
export function foldRun<T extends TextSource>(nodes: readonly T[], collapse = false): FoldedRun<T> {
  const folded = foldExact(nodes)
  return collapse ? collapseRun(folded) : folded
}

/** Collapse white space in a folded run. One space maps to the whole source run of white space. */
function collapseRun<T extends TextSource>(run: FoldedRun<T>): FoldedRun<T> {
  if (!COLLAPSIBLE.test(run.text)) return run
  let text = ''
  const starts: SourcePoint<T>[] = []
  const ends: SourcePoint<T>[] = []
  for (let i = 0; i < run.text.length; i++) {
    const space = /[\t\n\f\r ]/.test(run.text[i])
    if (space && (text === '' || text.endsWith(' '))) {
      if (text) ends[ends.length - 1] = run.ends[i]
      continue
    }
    text += space ? ' ' : run.text[i]
    starts.push(run.starts[i])
    ends.push(run.ends[i])
  }
  return text.endsWith(' ') ? { text: text.slice(0, -1), starts: starts.slice(0, -1), ends: ends.slice(0, -1) } : { text, starts, ends }
}

function foldExact<T extends TextSource>(nodes: readonly T[]): FoldedRun<T> {
  let raw = ''
  const starts: SourcePoint<T>[] = []
  const ends: SourcePoint<T>[] = []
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
  const fbStarts: SourcePoint<T>[] = []
  const fbEnds: SourcePoint<T>[] = []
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

/** The source ranges (`[start, end)`) of `query` in `text`. The find bar and the index fold case the same way. */
export function rangesOfText(text: string, query: string): [start: number, end: number][] {
  const needle = foldText(query)
  const out: [number, number][] = []
  if (!needle) return out
  const run = foldExact([{ data: text }])
  for (let at = run.text.indexOf(needle); at >= 0; at = run.text.indexOf(needle, at + needle.length)) {
    out.push([run.starts[at].offset, run.ends[at + needle.length - 1].offset])
  }
  return out
}
