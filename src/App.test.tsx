import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from './App'
import { highlightText } from './demo/highlight'
import type { NativeFindAudit } from './scrollport/audit'
import { rangeOfHit } from './scrollport/core'

type FindTestGlobal = {
  check: (query: string) => NativeFindAudit
}

/** The audit loads on its own, after the index is ready. */
const loadFindTest = () =>
  vi.waitFor(() => {
    const { findTest } = window as unknown as { findTest?: FindTestGlobal }
    expect(findTest).toBeDefined()
    return findTest!
  })

describe('App cell parity and highlightText', () => {
  let root: Root | undefined
  let el: HTMLDivElement

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    if (!window.localStorage) {
      const store = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)) },
        removeItem: (k: string) => { store.delete(k) },
        clear: () => { store.clear() },
        key: (i: number) => [...store.keys()][i] ?? null,
        get length() { return store.size },
      })
    }
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1200 })
    Element.prototype.getBoundingClientRect = () => ({
      width: 1200,
      height: 640,
      top: 0,
      left: 0,
      right: 1200,
      bottom: 640,
      x: 0,
      y: 0,
      toJSON() {},
    })
  })

  afterEach(() => {
    act(() => root?.unmount())
    el.remove()
    window.localStorage?.clear()
    window.history.replaceState(null, '', '/')
  })

  const render = (node: React.ReactNode) => {
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
    act(() => root!.render(node))
  }

  it('wraps highlighted parts in a single inline .cell-text span with mark elements', () => {
    render(<div>{highlightText('Berlin Office Berlin', 'berlin')}</div>)
    const wrapper = el.querySelector('.cell-text')
    expect(wrapper).not.toBeNull()
    expect(wrapper!.textContent).toBe('Berlin Office Berlin')
    const marks = [...wrapper!.querySelectorAll('mark.cell-highlight')].map((m) => m.textContent)
    expect(marks).toEqual(['Berlin', 'Berlin'])

    act(() => root!.render(<div>{highlightText('Plain text', '')}</div>))
    expect(el.querySelector('.cell-text')).toBeNull()
    expect(el.querySelector('mark')).toBeNull()
    expect(el.textContent).toBe('Plain text')
  })

  it('matches meta.findText for group-toggle and user-cell rows with zero missing or extra rows', async () => {
    render(<App rowCount={100} />)
    const findTest = await loadFindTest()

    // Group row chevron must have no text node and be inert.
    const chevron = el.querySelector<HTMLElement>('.group-toggle .chevron')!
    expect(chevron).not.toBeNull()
    expect(chevron.textContent).toBe('')
    expect(chevron.hasAttribute('inert')).toBe(true)

    // Decorative chevron glyph must produce zero extra matches.
    const chevronAudit = findTest!.check('▸')
    expect(chevronAudit).toMatchObject({ expected: 0, total: 0, extra: [], duplicates: [], missing: [] })

    // Group row DOM text matches meta.findText ("<department> <count> users").
    const groupRow = el.querySelector<HTMLElement>('.row-department[data-row]')!
    const groupDept = groupRow.querySelector('.group-toggle strong')!.textContent!
    const groupCount = groupRow.querySelector('.group-count')!.textContent!
    const groupQuery = `${groupDept} ${groupCount}`
    const groupAudit = findTest!.check(groupQuery)
    expect(groupAudit.expected).toBeGreaterThan(0)
    expect([groupAudit.missing, groupAudit.duplicates, groupAudit.extra, groupAudit.corrupt]).toEqual([[], [], [], []])
    expect(groupAudit.total).toBe(groupAudit.expectedOccurrences)
    expect(rangeOfHit(groupRow, groupQuery.toLowerCase(), 0)?.toString().toLowerCase()).toBe(groupQuery.toLowerCase())

    // User row keeps username and full name as inline spans inside .user-text matching meta.findText.
    const userRow = el.querySelector<HTMLElement>('.row-user[data-row]')!
    const primaryEl = userRow.querySelector('.user-primary')!
    const secondaryEl = userRow.querySelector('.user-secondary')!
    expect(primaryEl.tagName).toBe('SPAN')
    expect(secondaryEl.tagName).toBe('SPAN')
    const handle = primaryEl.textContent!
    const fullName = secondaryEl.textContent!
    const userQuery = `${handle} ${fullName}`
    const userAudit = findTest!.check(userQuery)
    expect(userAudit.expected).toBeGreaterThan(0)
    expect([userAudit.missing, userAudit.duplicates, userAudit.extra, userAudit.corrupt]).toEqual([[], [], [], []])
    expect(userAudit.total).toBe(userAudit.expectedOccurrences)
    expect(rangeOfHit(userRow, userQuery.toLowerCase(), 0)?.toString().toLowerCase()).toBe(userQuery.toLowerCase())

    // Email cell uses .email-cell with a title attribute holding the full address.
    const emailEl = userRow.querySelector<HTMLElement>('.email-cell')!
    expect(emailEl).not.toBeNull()
    expect(emailEl.getAttribute('title')).toBe(emailEl.textContent)
    expect(emailEl.textContent).toContain('@')
    const emailAudit = findTest!.check(emailEl.textContent!)
    expect([emailAudit.missing, emailAudit.duplicates, emailAudit.extra, emailAudit.corrupt]).toEqual([[], [], [], []])
    expect(emailAudit.total).toBe(emailAudit.expectedOccurrences)
  }, 15_000)

  it('BUG-16: marks the letters that match, also after a letter that grows in lower case', () => {
    render(<div>{highlightText('İİİ Ankara', 'ankara')}</div>)
    expect(el.querySelector('mark')!.textContent).toBe('Ankara')
    expect(el.textContent).toBe('İİİ Ankara')
  })

  it('PERF-1: keeps the columns, and with them the cell texts, for a new search', async () => {
    render(<App rowCount={100} />)
    const row = el.querySelector('.row-user[data-row]')!
    const header = el.querySelector('.header-row')!
    const input = el.querySelector<HTMLInputElement>('.omni-input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, row.querySelector('.user-primary')!.textContent!.slice(1, 5))
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(el.querySelector('.users-count')!.textContent).toMatch(/^\d+ \/ 100$/)
    expect(el.querySelector('mark')).not.toBeNull()
    expect(el.querySelector('.header-row')).toBe(header)
    expect(new URLSearchParams(window.location.search).get('users.search')).toBeTruthy()
  })

  it('renders the Studio loading skeleton state when ?loading=1 is present', () => {
    window.history.replaceState(null, '', '/?loading=1')
    render(<App rowCount={100} />)

    expect(el.querySelector('.users-count')?.textContent).toBe('Loading...')
    expect(el.querySelector('.header-row')).not.toBeNull()

    const loadingHost = el.querySelector<HTMLElement>('[data-skeleton-loading="true"]')!
    expect(loadingHost).not.toBeNull()
    const skeletonRows = loadingHost.querySelectorAll<HTMLElement>('[data-skeleton-row="true"]')
    expect(skeletonRows.length).toBeGreaterThanOrEqual(8)
    expect(skeletonRows.length).toBeLessThanOrEqual(28)

    for (const node of [loadingHost, ...Array.from(loadingHost.querySelectorAll('*'))]) {
      expect(node.getAttribute('aria-hidden')).toBe('true')
      expect(node.hasAttribute('inert')).toBe(true)
      for (const child of Array.from(node.childNodes)) {
        expect(child.nodeType).not.toBe(Node.TEXT_NODE)
      }
    }
    expect(loadingHost.textContent).toBe('')
    expect(el.querySelectorAll('[data-row]')).toHaveLength(0)
  })

  it('yields a paint frame for skeleton rows and hydrates data in the follow-up macrotask when deferInitialLoad is enabled', async () => {
    render(<App rowCount={100} deferInitialLoad />)

    expect(el.querySelector('[data-skeleton-loading="true"]')).not.toBeNull()
    expect(el.querySelector('.table-wrap')?.getAttribute('aria-busy')).toBe('true')
    expect(el.querySelector('.header-row')).not.toBeNull()
    expect(el.querySelector('.users-count')?.textContent).toBe('Loading...')

    // After the first animation frame (before the follow-up macrotask), skeleton remains visible so the browser can paint.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    })
    expect(el.querySelector('[data-skeleton-loading="true"]')).not.toBeNull()
    expect(el.querySelector('.users-count')?.textContent).toBe('Loading...')

    // Once the post-paint macrotask runs, records hydrate cleanly.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(el.querySelector('[data-skeleton-loading="true"]')).toBeNull()
    expect(el.querySelector('.table-wrap')?.hasAttribute('aria-busy')).toBe(false)
    expect(el.querySelector('.users-count')?.textContent).toBe('100')
    expect(el.querySelectorAll('[data-row]').length).toBeGreaterThan(0)
    const findTest = await loadFindTest()
    const audit = findTest!.check('Engineering')
    expect([audit.missing, audit.duplicates, audit.extra, audit.other, audit.corrupt]).toEqual([[], [], [], [], []])
  })
})
