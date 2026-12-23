import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OmniSearchBar, RAW_SEARCH_PILL_ID, type OmniSearchColumn, type OmniSearchPill, type OmniSearchState } from './OmniSearchBar'

const columns: OmniSearchColumn<object>[] = [
  { id: 'city', label: 'City', kind: 'enum', enumOptions: ['Berlin', 'New York', 'Oslo'], getValue: () => '' },
  { id: 'email', label: 'Email', kind: 'text', getValue: () => '' },
]
const email: OmniSearchPill = { columnId: 'email', label: 'Email', value: 'ann' }

describe('OmniSearchBar', () => {
  let root: Root
  let el: HTMLDivElement
  let onChange: ReturnType<typeof vi.fn<(state: OmniSearchState) => void>>

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  beforeEach(() => {
    vi.useFakeTimers()
    onChange = vi.fn()
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el)
  })
  afterEach(() => {
    act(() => root.unmount())
    el.remove()
    vi.useRealTimers()
  })

  const draw = (pills: OmniSearchPill[] = []) => {
    act(() => root.render(<OmniSearchBar columns={columns} onChange={onChange} initialState={{ globalQuery: '', pills }} />))
    act(() => input().focus())
  }
  const input = () => el.querySelector<HTMLInputElement>('input')!
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
  const press = (key: string, init: KeyboardEventInit = {}) =>
    act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })))
  const click = (selector: string) => act(() => el.querySelector<HTMLElement>(selector)!.click())
  const pills = () => onChange.mock.lastCall![0].pills
  const options = () => [...el.querySelectorAll('[role="option"]')].map((option) => option.querySelector('span')!.textContent)

  it('commits a search over all fields with Enter', () => {
    draw()
    type(' berlin ')
    press('Enter')
    expect(pills()).toEqual([{ columnId: RAW_SEARCH_PILL_ID, label: 'Search', value: 'berlin' }])
    expect(input().value).toBe('')
    expect(document.activeElement).toBe(input())
  })

  it('BUG-10: Enter on the selected pill opens its editor', () => {
    draw([email])
    press('ArrowLeft')
    expect(el.querySelector('[role="status"]')!.textContent).toContain('Email filter: ann')
    press('Enter')
    expect(input().getAttribute('aria-label')).toBe('Email filter value')
    expect(input().value).toBe('ann')
    expect(document.activeElement).toBe(input())
  })

  it('BUG-10: removes a pill and clears all with a click, which a keyboard press also sends', () => {
    draw([email, { columnId: 'city', label: 'City', value: 'Oslo', values: ['Oslo'] }])
    click('[aria-label="Remove Email filter"]')
    expect(pills().map((pill) => pill.columnId)).toEqual(['city'])
    click('[aria-label="Clear search filters"]')
    expect(pills()).toEqual([])
    expect(document.activeElement).toBe(input())
  })

  it('BUG-10: names the input and announces the active suggestion', () => {
    draw()
    type('i')
    expect(input().getAttribute('role')).toBe('combobox')
    expect(input().getAttribute('aria-label')).toBeTruthy()
    expect(options()).toEqual(['Search for "i"', 'Filter by City', 'Filter by Email'])
    press('ArrowDown')
    const active = document.getElementById(input().getAttribute('aria-activedescendant')!)!
    expect(active.textContent).toContain('City')
    expect(active.getAttribute('aria-selected')).toBe('true')
    expect(el.querySelector(`#${CSS.escape(input().getAttribute('aria-controls')!)}`)!.getAttribute('role')).toBe('listbox')
  })

  it('picks values of a list field with Space, and types a space that is part of a value', () => {
    draw()
    type('city')
    press('ArrowDown')
    press('Enter')
    press(' ')
    expect(pills()).toEqual([{ columnId: 'city', label: 'City', value: 'Berlin', values: ['Berlin'] }])
    type('new')
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => void input().dispatchEvent(space))
    expect(space.defaultPrevented).toBe(false)
    type('new y')
    press(' ')
    expect(pills()[0].values).toEqual(['Berlin', 'New York'])
  })

  it('BUG-11: closes the list when the focus leaves the search bar, and drops a filter without a value', () => {
    draw()
    type('city')
    press('ArrowDown')
    press('Enter')
    expect(el.querySelector('[role="listbox"]')).not.toBeNull()
    const outside = document.createElement('button')
    document.body.append(outside)
    act(() => outside.focus())
    expect(el.querySelector('[role="listbox"]')).toBeNull()
    expect(pills()).toEqual([])
    outside.remove()
  })

  it('Escape closes the list and keeps the text', () => {
    draw()
    type('ci')
    press('Escape')
    expect(el.querySelector('[role="listbox"]')).toBeNull()
    expect(input().value).toBe('ci')
    press('ArrowDown')
    expect(el.querySelector('[role="listbox"]')).not.toBeNull()
  })

  it('BUG-17: leaves Enter to the input method while it composes a word', () => {
    draw()
    type('ベル')
    press('Enter', { isComposing: true })
    expect(pills()).toEqual([])
    press('Enter')
    expect(pills()).toHaveLength(1)
  })

  it('PERF-1: reports a typed value once, after a short pause, or at once on Enter', () => {
    draw([email])
    press('ArrowLeft')
    press('Enter')
    onChange.mockClear()
    for (const value of ['b', 'be', 'ber']) type(value)
    expect(onChange).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(250))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(pills()[0].value).toBe('ber')
    type('berl')
    press('Enter')
    expect(pills()[0].value).toBe('berl')
  })
})
