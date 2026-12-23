import type { NativeFind } from '../scrollport/core'

let builds = 0
let publication = 0

/** For tests and tools only: a page that anyone can open does not hand out its index state. */
const isEnabled = () => import.meta.env.DEV || new URLSearchParams(window.location.search).has('findTest')

/** The audit and the state of the core, on `window.findTest`, in development or with `?findTest`. */
export function publishFindTest(find: NativeFind | null) {
  if (!isEnabled()) return
  const w = window as unknown as { findTest?: unknown }
  const current = ++publication
  if (!find) {
    w.findTest = undefined
    return
  }
  builds++
  void import('../scrollport/audit').then(({ auditNativeFind }) => {
    if (current !== publication) return // a later index took over
    w.findTest = {
      check: (query: string) => auditNativeFind(find, query),
      get layerQuery() {
        return find.query
      },
      get mode() {
        return find.mode
      },
      get attachedChunks() {
        return find.attachedChunks
      },
      get realBands() {
        return [...find.realBands]
      },
      supported: find.supported,
      chunks: find.chunkCount,
      rowsPerChunk: find.rowsPerChunk,
      textLength: find.textLength,
      buildMs: find.buildMs,
      // Number of index builds since the page loaded (a sort or a filter builds the index again).
      builds,
    }
  })
}
