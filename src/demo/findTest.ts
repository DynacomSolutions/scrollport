import type { NativeFind } from '../scrollport/core'

let builds = 0

/** For tests and tools: the audit and the state of the core, on `window.findTest`. */
export function publishFindTest(find: NativeFind | null, _rowCount: number) {
  const w = window as unknown as { findTest?: unknown }
  if (find) builds++
  w.findTest = find
    ? {
        check: find.audit,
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
        chunks: find.chunkCount,
        rowsPerChunk: find.rowsPerChunk,
        textLength: find.textLength,
        buildMs: find.buildMs,
        // Number of index builds since the page loaded (a sort or a filter builds the index again).
        builds,
      }
    : undefined
}
