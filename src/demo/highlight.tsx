import { createContext, useContext, type ReactNode } from 'react'
import { rangesOfText } from '../scrollport/core'
import { IndexedText } from '../scrollport/react'

/** The search text that the cells mark. A context, so that a new query does not need new columns. */
export const HighlightQuery = createContext('')

export function highlightText(text: string, query: string): ReactNode {
  const ranges = rangesOfText(text, query.trim())
  if (ranges.length === 0) return <IndexedText text={text} />

  const parts: ReactNode[] = []
  let cursor = 0
  const addText = (end: number) => {
    if (end > cursor) parts.push(<IndexedText key={`t${cursor}`} text={text.slice(cursor, end)} />)
  }
  for (const [start, end] of ranges) {
    addText(start)
    parts.push(<IndexedText key={`m${start}`} as="mark" className="cell-highlight" text={text.slice(start, end)} />)
    cursor = end
  }
  addText(text.length)
  // One inline wrapper keeps the text and the marks in one inline formatting context. Without it, a flex parent
  // makes every piece its own flex item, and native Find cannot match text across the pieces.
  return <span className="cell-text">{parts}</span>
}

export function Highlight({ text }: { text: string }) {
  return <>{highlightText(text, useContext(HighlightQuery))}</>
}
