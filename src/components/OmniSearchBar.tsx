import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'

export const RAW_SEARCH_PILL_ID = '__omni_raw_search__'

export type OmniSearchColumn<TData> = {
  id: string
  label: string
  kind: 'text' | 'enum' | 'number' | 'date'
  getValue: (row: TData) => unknown
  enumOptions?: string[]
}

export type OmniSearchPill = {
  columnId: string
  label: string
  value: string
  values?: string[]
}

export type OmniSearchState = {
  globalQuery: string
  pills: OmniSearchPill[]
}

type OmniSearchBarProps<TData> = {
  columns: OmniSearchColumn<TData>[]
  /** Called with the filters. While the user types a value, it is called after a short pause. */
  onChange: (next: OmniSearchState) => void
  initialState?: OmniSearchState
}

type Suggestion = { key: string; label: string; hint: string; isSelected?: boolean; select: () => void }

const TYPING_PAUSE_MS = 200

const fold = (text: string) => text.toLowerCase()
const includesText = (value: string, query: string) => fold(value).includes(fold(query))
const isSameText = (a: string, b: string) => fold(a) === fold(b)
const isEmpty = (pill: OmniSearchPill) => pill.value.trim() === '' && !pill.values?.length

/** Enter and the arrow keys belong to the input method while it composes a word. */
const isComposing = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229
const isAtStart = (input: HTMLInputElement) => input.selectionStart === 0 && input.selectionEnd === 0

export function OmniSearchBar<TData>({ columns, onChange, initialState }: OmniSearchBarProps<TData>) {
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const optionRef = useRef<HTMLButtonElement>(null)

  const [pills, setPills] = useState<OmniSearchPill[]>(() => initialState?.pills ?? [])
  const [query, setQuery] = useState(() => initialState?.globalQuery ?? '')
  const [isFocused, setIsFocused] = useState(false)
  const [isDismissed, setIsDismissed] = useState(false)
  /** The pill that the arrow keys selected. */
  const [activePill, setActivePill] = useState<number | null>(null)
  const [editing, setEditing] = useState<{ index: number; input: string } | null>(null)
  const [suggestionIndex, setSuggestionIndex] = useState(0)
  /** A new object moves the focus to the input that the next draw shows. */
  const [focusRequest, setFocusRequest] = useState<object | null>(null)

  const editedPill = editing ? pills[editing.index] : undefined
  const editedColumn = editedPill && columns.find((column) => column.id === editedPill.columnId)
  const isEditingEnum = editedColumn?.kind === 'enum'
  const isTypingValue = Boolean(editing) && !isEditingEnum

  useEffect(() => {
    const report = () => onChange({ globalQuery: '', pills })
    if (!isTypingValue) {
      report()
      return
    }
    const timer = setTimeout(report, TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [onChange, pills, isTypingValue])

  useLayoutEffect(() => {
    const input = inputRef.current
    if (!focusRequest || !input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [focusRequest])

  const showInput = (next: { active?: number | null; editing?: typeof editing } = {}) => {
    setActivePill(next.active ?? null)
    setEditing(next.editing ?? null)
    setSuggestionIndex(0)
    setIsDismissed(false)
    setFocusRequest({})
  }

  const editPill = (index: number) => {
    const isEnum = columns.find((column) => column.id === pills[index].columnId)?.kind === 'enum'
    showInput({ editing: { index, input: isEnum ? '' : pills[index].value } })
  }

  const removePill = (index: number) => {
    setPills(pills.filter((_, i) => i !== index))
    showInput({ active: index > 0 ? index - 1 : null })
  }

  /** Stop the edit. A filter without a value goes away. */
  const endEdit = () => {
    setPills((current) => (current.some(isEmpty) ? current.filter((pill) => !isEmpty(pill)) : current))
    setEditing(null)
  }

  const addPill = (pill: OmniSearchPill) => {
    const others = pills.filter((other) => other.columnId !== pill.columnId)
    setPills([...others, pill])
    setQuery('')
    return others.length
  }

  const commitSearch = () => {
    const value = query.trim()
    if (!value) return
    addPill({ columnId: RAW_SEARCH_PILL_ID, label: 'Search', value })
    showInput()
  }

  const addField = (column: OmniSearchColumn<TData>) => {
    const index = addPill({ columnId: column.id, label: column.label, value: '', values: column.kind === 'enum' ? [] : undefined })
    showInput({ editing: { index, input: '' } })
  }

  const clearAll = () => {
    setPills([])
    setQuery('')
    showInput()
  }

  const updateEditedPill = (update: (pill: OmniSearchPill) => OmniSearchPill) =>
    setPills((current) => current.map((pill, i) => (i === editing?.index ? update(pill) : pill)))

  const toggleOption = (option: string) =>
    updateEditedPill((pill) => {
      const values = pill.values ?? []
      const next = values.some((value) => isSameText(value, option)) ? values.filter((value) => !isSameText(value, option)) : [...values, option]
      return { ...pill, values: next, value: next.join(' OR ') }
    })

  const suggestions = useMemo((): Suggestion[] => {
    if (editedPill) {
      if (!isEditingEnum) return []
      const options = (editedColumn?.enumOptions ?? []).filter((option) => includesText(option, editing!.input.trim()))
      return options.map((option) => {
        const isSelected = editedPill.values?.some((value) => isSameText(value, option)) ?? false
        return { key: option, label: option, hint: isSelected ? 'selected' : 'space to toggle', isSelected, select: () => toggleOption(option) }
      })
    }
    const text = query.trim()
    if (!text) return []
    const fields = columns.filter((column) => includesText(column.label, text))
    return [
      { key: RAW_SEARCH_PILL_ID, label: `Search for "${text}"`, hint: 'all fields', select: commitSearch },
      ...fields.map((column) => ({ key: column.id, label: `Filter by ${column.label}`, hint: column.kind, select: () => addField(column) })),
    ]
  }, [columns, query, pills, editing]) // eslint-disable-line react-hooks/exhaustive-deps

  const isOpen = isFocused && !isDismissed && suggestions.length > 0
  const activeSuggestion = isOpen ? Math.min(suggestionIndex, suggestions.length - 1) : -1

  useEffect(() => {
    if (activeSuggestion >= 0) optionRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [activeSuggestion])

  /** Keys that both inputs share. Returns whether the key is done. */
  const onListKey = (event: KeyboardEvent<HTMLInputElement>): boolean => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length > 0) {
      if (isOpen) setSuggestionIndex((activeSuggestion + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length)
      setIsDismissed(false)
      return true
    }
    if (event.key === 'Escape' && isOpen) {
      setIsDismissed(true)
      return true
    }
    return false
  }

  const onQueryKey = (event: KeyboardEvent<HTMLInputElement>): boolean => {
    if (event.key === 'ArrowLeft' && pills.length > 0 && isAtStart(event.currentTarget)) {
      setActivePill(Math.max(0, (activePill ?? pills.length) - 1))
      return true
    }
    if (event.key === 'ArrowRight' && activePill !== null) {
      setActivePill(activePill >= pills.length - 1 ? null : activePill + 1)
      return true
    }
    if (event.key === 'Enter') {
      if (activePill !== null) editPill(activePill)
      else if (activeSuggestion >= 0) suggestions[activeSuggestion].select()
      else commitSearch()
      return true
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && activePill !== null) {
      removePill(activePill)
      return true
    }
    if (event.key === 'Backspace' && query === '' && pills.length > 0) {
      setActivePill(pills.length - 1)
      return true
    }
    return false
  }

  const onValueKey = (event: KeyboardEvent<HTMLInputElement>): boolean => {
    if (event.key === 'Enter' || event.key === 'Escape') {
      endEdit()
      showInput()
      return true
    }
    if (event.key === ' ' && activeSuggestion >= 0) {
      // A space can be part of an option, for example "New York".
      const typed = `${editing!.input} `
      if (typed.trim() && suggestions.some((item) => includesText(item.label, typed))) return false
      suggestions[activeSuggestion].select()
      return true
    }
    if ((event.key === 'Backspace' || event.key === 'ArrowLeft') && isAtStart(event.currentTarget)) {
      const { index } = editing!
      const isGone = isEmpty(pills[index])
      endEdit()
      showInput({ active: isGone ? (index > 0 ? index - 1 : null) : index })
      return true
    }
    return false
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(event)) return
    if (onListKey(event) || (editing ? onValueKey(event) : onQueryKey(event))) event.preventDefault()
  }

  const onBlur = (event: FocusEvent<HTMLElement>) => {
    // The page lost the focus, not the input: the user comes back to it.
    if (document.activeElement === event.target) return
    if (event.currentTarget.contains(event.relatedTarget)) return
    setIsFocused(false)
    setActivePill(null)
    endEdit()
  }

  const listId = `${id}-list`
  const optionId = (index: number) => `${id}-option-${index}`
  const inputProps = {
    ref: inputRef,
    type: 'text',
    role: 'combobox',
    autoComplete: 'off',
    'aria-autocomplete': 'list',
    'aria-expanded': isOpen,
    'aria-controls': isOpen ? listId : undefined,
    'aria-activedescendant': activeSuggestion >= 0 && activePill === null ? optionId(activeSuggestion) : undefined,
    onKeyDown,
  } as const

  const valueOf = (pill: OmniSearchPill) => (pill.values?.length ? pill.values.join(' OR ') : pill.value)
  const selected = activePill === null ? undefined : pills[activePill]

  return (
    <div className="omni-wrap" role="search" onFocus={() => setIsFocused(true)} onBlur={onBlur}>
      <div className="omni-shell" data-focused={isFocused}>
        <div className="omni-input-row">
          <span className="omni-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" focusable="false" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
              <line x1="16" y1="16" x2="21" y2="21" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </span>

          <div className="omni-pill-row">
            {pills.map((pill, index) =>
              editing?.index === index ? (
                <span key={pill.columnId} className="omni-pill omni-pill-editing">
                  <strong aria-hidden="true">{pill.label}</strong>
                  <input
                    {...inputProps}
                    className="omni-pill-input"
                    aria-label={`${pill.label} filter value`}
                    value={editing.input}
                    onChange={(event) => {
                      const input = event.target.value
                      setEditing({ index, input })
                      setSuggestionIndex(0)
                      setIsDismissed(false)
                      if (!isEditingEnum) updateEditedPill((current) => ({ ...current, value: input, values: undefined }))
                    }}
                    placeholder={isEditingEnum ? 'Type to filter options...' : 'Type value...'}
                  />
                </span>
              ) : (
                <span key={pill.columnId} className={`omni-pill${activePill === index ? ' omni-pill-active' : ''}`}>
                  <button type="button" className="omni-pill-edit" aria-label={`Edit ${pill.label} filter: ${valueOf(pill)}`} onClick={() => editPill(index)}>
                    <strong>{pill.label}</strong>
                    <span className="omni-pill-value">{valueOf(pill)}</span>
                  </button>
                  <button type="button" className="omni-pill-remove" aria-label={`Remove ${pill.label} filter`} onClick={() => removePill(index)}>
                    x
                  </button>
                </span>
              ),
            )}

            {editing ? null : (
              <input
                {...inputProps}
                className="omni-input"
                aria-label="Search everything or type a field name"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setActivePill(null)
                  setSuggestionIndex(0)
                  setIsDismissed(false)
                }}
                placeholder="Search everything or type a field name"
              />
            )}
          </div>
          <button type="button" className="omni-clear" onClick={clearAll} aria-label="Clear search filters" disabled={query.trim() === '' && pills.length === 0}>
            x
          </button>
        </div>

        <span className="visually-hidden" role="status">
          {selected ? `${selected.label} filter: ${valueOf(selected)}. Enter to edit, Backspace to remove.` : ''}
        </span>

        {isOpen ? (
          <div
            id={listId}
            className="omni-suggestions"
            role="listbox"
            aria-label={editing ? 'Value suggestions' : 'Field suggestions'}
            aria-multiselectable={editing ? true : undefined}
            // The focus stays in the input.
            onMouseDown={(event) => event.preventDefault()}
          >
            {suggestions.map((item, index) => (
              <button
                key={item.key}
                id={optionId(index)}
                ref={index === activeSuggestion ? optionRef : undefined}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={editing ? item.isSelected : index === activeSuggestion}
                className="omni-suggestion"
                data-active={index === activeSuggestion}
                data-selected={item.isSelected}
                onClick={item.select}
              >
                <span>{item.label}</span>
                <small>{item.hint}</small>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
