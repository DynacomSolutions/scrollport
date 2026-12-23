import { useRef, type ReactNode, type RefObject } from 'react'
import { flexRender, type Column, type Header } from '@tanstack/react-table'
import { useBrowserLayoutEffect } from '../../scrollport/platform'

export type OnHeaderLabel = (columnId: string, label: string | null) => void

function readElementAccessibleText(el: HTMLElement): string {
  const parts: string[] = []
  const walk = (node: Node): boolean => {
    if (node.nodeType === 3) {
      const text = (node as Text).data
      if (text.length > 0) {
        parts.push(text)
        return true
      }
      return false
    }
    if (node.nodeType === 1) {
      const childEl = node as HTMLElement
      if (childEl.getAttribute('aria-hidden') === 'true') {
        return false
      }
      let foundText = false
      for (let c = childEl.firstChild; c; c = c.nextSibling) {
        if (walk(c)) {
          foundText = true
        }
      }
      if (!foundText) {
        const ariaLabel = childEl.getAttribute('aria-label')
        if (ariaLabel && ariaLabel.trim().length > 0) {
          parts.push(ariaLabel)
          return true
        }
      }
      return foundText
    }
    return false
  }
  walk(el)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** The label of a header that is plain text. `null` for a header that draws its own content. */
export function resolveStaticHeaderLabel<TData extends object>(column: Column<TData, unknown>): string | null {
  const defHeader = column.columnDef.header
  if (defHeader === undefined || defHeader === null) {
    return column.id
  }
  if (typeof defHeader === 'string') {
    return defHeader || column.id
  }
  if (typeof defHeader === 'number') {
    return String(defHeader)
  }
  return null
}

/** Report the text that a drawn header shows, now and after each change. */
function useHeaderLabel(ref: RefObject<HTMLElement | null>, columnId: string, observe: boolean, onLabel: OnHeaderLabel) {
  useBrowserLayoutEffect(() => {
    const el = ref.current
    if (!observe || !el) {
      onLabel(columnId, null)
      return
    }
    const sync = () => onLabel(columnId, readElementAccessibleText(el))
    sync()
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(sync) : null
    observer?.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label', 'aria-hidden'],
    })
    return () => {
      observer?.disconnect()
      onLabel(columnId, null)
    }
  }, [ref, columnId, observe, onLabel])

  useBrowserLayoutEffect(() => {
    if (observe && ref.current) onLabel(columnId, readElementAccessibleText(ref.current))
  })
}

type HeaderLabelProps = { columnId: string; observe: boolean; onLabel: OnHeaderLabel; children: ReactNode }

export function HeaderLabel({ columnId, observe, onLabel, children }: HeaderLabelProps) {
  const ref = useRef<HTMLSpanElement>(null)
  useHeaderLabel(ref, columnId, observe, onLabel)
  return (
    <span ref={ref} className="header-label">
      {children}
    </span>
  )
}

/** Draws a header out of sight, to read the label that the fields of a card show. */
export function HeaderLabelProbe<TData extends object>({ header, onLabel }: { header: Header<TData, unknown>; onLabel: OnHeaderLabel }) {
  const ref = useRef<HTMLSpanElement>(null)
  useHeaderLabel(ref, header.column.id, true, onLabel)
  return <span ref={ref}>{flexRender(header.column.columnDef.header, header.getContext())}</span>
}
