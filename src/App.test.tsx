import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App, { highlightText } from './App'
import { rangeOfHit, type NativeFindAudit } from './scrollport/core'

type FindTestGlobal = {
  check: (query: string) => NativeFindAudit
}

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

  it('matches meta.findText for group-toggle and user-cell rows with zero missing or extra rows', () => {
    render(<App rowCount={100} />)
    const findTest = (window as unknown as { findTest?: FindTestGlobal }).findTest
    expect(findTest).toBeDefined()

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
})
