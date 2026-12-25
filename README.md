# Scrollport

Scrollport makes the native browser find bar (Ctrl+F or Cmd+F) work in a virtual list or table. A list of 100,000 rows renders only the rows near the viewport. The native find bar still matches off-screen rows, reports the match count for the indexed row model, and lets the browser highlight real cell text.

The package provides a framework-free core, React hooks, a virtual grid component, and a native find mode for `VirtualGridTable` (TanStack Table and Virtual). It adds no custom find dialog. Users keep the native browser find bar.

> Two demos hold 100,000 rows each. Run `npm run dev` to open the rich grouped table demo by default, press Ctrl+F, and search `sophia.ward971` (last row), `bennett81`, or `berlin`. Add `?loading=1` to inspect the table loading skeleton state. Open `?demo=grid` for the compact grid demo and search `qx7r0099999` (last row), `qx7r0050000`, or `berlin`.

## Why native find breaks in virtual lists

A virtual list mounts only the rows near the viewport. Off-screen rows do not exist in the DOM. The browser find bar searches only DOM text, so it misses every unmounted row.

A custom search input replaces the native find bar and loses browser shortcuts and user habits. A page cannot read what the user types in the find bar. Chrome does not expose the query at all. Firefox exposes the matched text through the page selection in some flows, but not for every edit or paste.

## How Scrollport solves it

Rows stay virtual. Only rows near the viewport (plus the pinned match band) mount as real cells. The text of all other rows stays in a hidden index inside the host element. The index prompts the native match and is never shown.

- **Hidden index chunks.** The index groups rows into chunks of 64 rows by default (`DEFAULT_ROWS_PER_CHUNK = 64`, or 1,563 chunks for 100,007 rows). Card mode uses 8 rows per chunk (`CARD_ROWS_PER_CHUNK = 8`) to keep mounted card fields bounded on narrow screens. Each chunk holds one text node with one line per row and tabs between cells. Every chunk uses `hidden="until-found"`, so it takes no visible layout space and adds no scroll height.
- **One source of text per row.** A band is the rows of one chunk. Each row's text sits in one place only: in its real cells inside `bandHost(band)`, or in its hidden index line, never in both. For real rows that draw only visible columns, Scrollport places omitted columns inside each row element (`data-sp-row` and `data-sp-col`) in ascending logical column order.
- **Synchronous swap on `beforematch`.** When the find bar matches text in a hidden chunk, the browser fires `beforematch` before showing the match. Scrollport calls `onReveal` (`flushSync` in React) to mount that band as real cells and clear its index text synchronously. Chrome searches again onto the real cell and paints its active highlight there. The next animation frame re-hides the emptied chunk. Providing `onReveal` is required for real-cell highlights and scroll-to-cell guarantees; without it, matched index text stays transparent and never mounts a real row.
- **Pinned match band.** The band of the last match stays mounted (with all columns rendered in table mode) until the next hit on another band, a page-delivered Escape or Ctrl+F/Cmd+F, `reset()`, or a model rebuild.
- **DOM order for Find Next and Find Back.** Each real band host (`data-sp-rows`) sits directly after its chunk (`data-sp-chunk`) on forward jumps and directly before its chunk on backward jumps relative to the last revealed band or visible bands. Chrome `beforematch` exposes no search direction, so wrap-around jumps between the end and start of the list cannot distinguish wrap direction from a non-wrap jump.
- **Full attachment default and opt-in sparse mode.** Full attachment is the default (`DEFAULT_SPARSE_MAX_CHUNKS = 0`) so a new query in an open find bar always sees every band. Set a positive integer `sparseMaxChunks` only when you want Firefox to detach non-matching chunks for queries within that chunk limit. Scrollport scopes all selection, chunk, and row checks strictly to the owning host instance so multiple grids on one page do not interfere.
- **Firefox exact range recovery.** When Firefox exposes the matched selection inside a hidden chunk, Scrollport maps the case-folded match back to exact UTF-16 source offsets inside the real row (skipping hidden or inert subtrees and respecting block boundaries) and scrolls the matched cell into view horizontally.

Memory and native search work still scale with the full indexed text because the browser searches every attached chunk (see "Known limits").

### What Chrome does at the swap

Checked in headful Chrome 156 and 157 (real find bar on Xvfb):

| Swap timing | Result |
|---|---|
| Real rows mount and index text clears inside `beforematch` | The active highlight lands on the real cell and the counter matches the indexed rows (`1/1`, `1/22`). Chrome searches again after the event and matches the real cell text. |
| Same swap in a later task (scroll listener or `requestAnimationFrame`) | The match collapses and no highlight appears until the next Enter press. |
| Chrome exposes no query or row index | The page cannot identify a single row inside the matched chunk, so it renders the full band as real cells. |

## Quick start

```sh
npm ci
npm run dev        # rich table demo on the address Vite prints (?demo=grid for compact grid)
npm run lint       # oxlint
npm run typecheck  # TypeScript check
npm test           # unit tests in jsdom
npm run build      # static site in dist/ (includes dist/LICENSE)
```

The package is private and source-only. It is not on npm. A bundler that reads TypeScript and CSS can use these entry points:

| Entry point | Content |
|---|---|
| `scrollport/core` | `createNativeFind`, `supportsNativeFind` and the helpers. No framework. |
| `scrollport/react` | React hooks, `BandPortals`, `NativeFindGrid` and `IndexedText`. |
| `scrollport/table` | `VirtualGridTable` with its own styles. |
| `scrollport/audit` | `auditNativeFind`, for tests. The core does not load it. |

All entry points load and render on a server. The index starts in the browser. The components accept React 18 and set `inert` in the form that React 19 needs.

### Rich table with grouped rows (`VirtualGridTable`)

`VirtualGridTable` (TanStack Table and Virtual, sticky columns, grouped rows, sorting, resizing, and responsive card view) opens by default when you run `npm run dev`.

```tsx
import type { ColumnDef } from '@tanstack/react-table'
import { VirtualGridTable, type ColumnMeta } from 'scrollport/table'
import { IndexedText } from 'scrollport/react'

const columns: ColumnDef<User>[] = [
  {
    accessorKey: 'email',
    header: 'Email',
    // Text shown by the cell. Without findText, the index uses String(row.getValue(columnId) ?? '').
    meta: { findText: (row) => row.original.email } satisfies ColumnMeta<User>,
    cell: ({ row }) => <IndexedText text={row.original.email} />,
  },
]

<VirtualGridTable tableId="users" data={users} columns={columns} nativeFind />
```

How `VirtualGridTable` uses Scrollport:

- **Expanded row model scope.** The index holds one line per visible row of the table row model after sorting, filtering, and expansion. Group rows and expanded sub-rows are indexed; collapsed sub-rows and filtered-out records are not indexed.
- **Table and card modes.** Table mode renders visible bands of 64 rows (`DEFAULT_ROWS_PER_CHUNK`) with visible and sticky columns, while the index holds omitted columns. Card mode (selected by `auto` at `<= 900px` or explicit `displayMode="card"`) flattens department headers and individual user cards into one virtualised sequence using 8-row bands so mounted cards and fields stay strictly bounded while native Find searches every expanded row.
- **Interactive sticky group headers.** While scrolled inside an expanded department, the canonical source row remains searchable (never `visibility: hidden`). The sticky overlay keeps its expand/collapse button clickable while marking duplicate overlay text `inert` so match counts stay exact.
- **Stable cell text caching.** Formatted cell texts are cached in a `WeakMap` keyed by `row.original` plus row ID and expansion/depth state. Sorting and unrelated group toggles reuse cached cell strings instead of re-formatting every row.
- **Scroll coalescing and fixed widths.** Table scroll listeners coalesce updates with `requestAnimationFrame` and commit React state only when derived sticky flags change. Inactive virtualisers are disabled per display mode. `nativeFind` uses fixed pixel column widths and resizes on pointer release (`columnResizeMode: 'onEnd'`).
- **Loading and fast-scroll skeleton loaders.** Pass `isLoading` to fill the viewport with shimmering skeleton rows (aligned to active column tracks) or skeleton cards instead of an empty state. The scroll container sets `aria-busy="true"` while `isLoading` is `true` and clears it when ready. Pass `skeletonRowCount` to override the viewport-based skeleton count. Pass `isRowLoaded(rowIndex)` to replace unloaded mounted rows with per-row skeletons while loaded rows render normally. Pass a new `isRowLoaded` callback reference whenever row availability changes so the native Find index refreshes. When data is present, `VirtualGridTable` also mounts a viewport-bounded sticky skeleton backdrop behind real rows in both table and card modes so rapid scrolling shows shimmering placeholders instead of blank space. The backdrop animates only during a fast scroll. While `isLoading` is `true`, the scroll position stays. Every skeleton container, row, card, and bar uses `aria-hidden="true"`, `inert`, and zero text nodes, so native Find match counts stay exact. Shimmer animation stops automatically when `prefers-reduced-motion: reduce` is active.

- **Tall lists.** A browser limits the height of an element (Firefox: 17,895,696 px). A taller list gets a scaled height, and the table maps the scroll position to the row. All 100,007 rows stay in reach in card mode.
- **Accessibility.** The table has the roles `table`, `row`, `columnheader` and `cell`, with row and column counts, indexes and `aria-sort`. Pass `ariaLabel` to name it. A group toggle keeps the keyboard focus while the index is built again.
- **Saved state.** `localStorage` holds the column widths, and only the groups that differ from `defaultExpanded`. A search can open groups with `autoExpandedRowIds`. The user can still close them, and the saved state does not change.
- **Large indexes.** Above 10,000 rows, the table makes the index text in short slices, so that input is not blocked. Ctrl+F or Cmd+F finishes the index at once.
- **Stable columns.** Create `columns` one time, or use `useMemo`. New columns draw every cell and build the index again. In development, the console warns about an unstable accessor.
- **Right-to-left.** The layout uses logical properties and follows `dir="rtl"`.

### Compact React grid (`NativeFindGrid`)

Open `?demo=grid` to try the 100,000-row compact grid demo.

```tsx
import { useCallback } from 'react'
import { NativeFindGrid } from 'scrollport/react'

const getRow = (i: number) => [`id${i}`, 'Ada', 'Lovelace']

export function People() {
  const stable = useCallback(getRow, [])
  return <NativeFindGrid rowCount={100_000} columns={3} getRow={stable} />
}
```

### Without a framework

```ts
import { createNativeFind } from 'scrollport/core'

// host: an element inside the scroller with position: relative and full list height.
const find = createNativeFind({
  host,
  rowCount: 100_000,
  rowHeight: 32,
  getRowText: (i) => `id${i}\tAda\tLovelace`,
  // Mount the band rows into find.bandHost(band) synchronously, then call setRealBands.
  onReveal: (band, first, end) => {
    drawRows(find.bandHost(band), first, end)
    find.setRealBands([...viewBands, band])
  },
})
// On scroll: mount visible bands into their band hosts and call find.setRealBands(viewBands) in the same task.
find.destroy()
```

Render real rows inside `find.bandHost(band)` with `data-row="<index>"` (and optional `data-col="<index>"` on cells for partial-column ordering). Keep rendered cell text identical to `getRowText` or `getRowCells`, and verify with `auditNativeFind(find, query)` from `scrollport/audit` in tests. Call `supportsNativeFind()` to learn if the browser can reveal hidden text. Without that support, the find bar reaches only the drawn rows.

## API

### `createNativeFind(options): NativeFind` (`src/scrollport/core.ts`)

All numeric geometry options are validated at construction (`rowCount` non-negative integer, `rowsPerChunk` positive integer, `rowHeight` positive finite number, `rowTop` finite number, `sparseMaxChunks` non-negative integer).

| Option | Type | Meaning |
|---|---|---|
| `host` | `HTMLElement` | Element inside the scroller with `position: relative` and full list height. Holds index chunks and band hosts. |
| `rowCount` | `number` | Non-negative integer row count. |
| `rowHeight` | `number` | Positive finite row height in px. Used as the chunk line height so revealed lines align with rows. |
| `rowTop` | `number` | Finite distance in px from the top of `host` to row 0 (for example a sticky header). Default `0`. |
| `getRowText` | `(row: number) => string` | Text of one row, with tabs between cells. Line breaks become spaces. Provide either `getRowText` or `getRowCells`. |
| `getRowCells` | `(row: number) => readonly string[]` | Cell texts of one row in column order. Tabs and line breaks become spaces. Provide either `getRowCells` or `getRowText`. |
| `rowsPerChunk` | `number` | Positive integer rows per band and per index chunk. Default `64` (`DEFAULT_ROWS_PER_CHUNK`). |
| `sparseMaxChunks` | `number` | Non-negative integer chunk cap for opt-in Firefox sparse mode. Default `0` (`DEFAULT_SPARSE_MAX_CHUNKS`, full attachment). |
| `collapseSpaces` | `boolean` | Collapse white space in the index, for cells that draw with `white-space: normal` or `nowrap`. Default `false`, for `white-space: pre`. |
| `bandHosts` | `Map<number, HTMLElement>` | Band hosts that outlive this index. The next index takes them over in place, so drawn rows keep their state and focus. |
| `prepared` | `PreparedIndex` | The result of `indexTexts` for the same rows, to build a large index without one long task. |
| `onReveal` | `(band: number, first: number, end: number) => void` | Called inside `beforematch` for hidden `band` (rows `first` to `end`, exclusive). Render the band into `bandHost(band)` and call `setRealBands` synchronously before returning. Required for real-cell highlights. |
| `onActiveRow` | `(row: number) => void` | Called when the browser moves selection onto a row owned by this grid (Firefox). |
| `onReset` | `( ) => void` | Called on page-delivered Escape, Ctrl+F/Cmd+F while active, or `reset()`. Release the pinned match band here. |

The returned `NativeFind` object exposes:

- `supported`: `boolean`, whether this browser fires `beforematch`
- `mode`: `'full' | 'sparse'`
- `query`: last find query observed from browser selection inside this host (Firefox only, empty in Chrome)
- `chunkCount`, `rowsPerChunk`, `rowCount`
- `textLength`: source-size character count placed into the hidden index chunks at build time (all rows, tab separators, and intra-chunk line breaks, before real-band or sparse transitions)
- `buildMs`: time in ms spent building row text, chunk elements, and appending the document fragment (excludes external data preparation and later browser style, layout, or Find time)
- `attachedChunks`: number of chunks currently attached to `host`
- `realBands`: `ReadonlySet<number>` of bands currently marked real
- `bandHost(band)`: returns the container `HTMLElement` for the real rows of `band`
- `setRealBands(bands, cells?, fullBands?)`: marks which bands are real in the same task as the DOM update, reconciles replaced partial-row elements, keeps omitted columns in ascending logical order, and renders all columns for `fullBands`
- `reset()`: returns to `'full'` mode, clears active reveal state and `query`, and invokes `onReset` (no-op after `destroy()`)
- `destroy()`: removes listeners, cancels pending frames, and detaches chunks and band hosts (it leaves the hosts of `bandHosts` in place)

`auditNativeFind(find, query)` from `scrollport/audit` returns a `NativeFindAudit`. It compares the matches in the DOM of this `host` with the source data: `expected`, `expectedOccurrences`, `findable`, `total`, `missing`, `duplicates`, `extra`, `other`, `corrupt` and `realMatches`. It respects `inert`, `hidden`, `display: none` and `visibility`.

The module also exports `DEFAULT_ROWS_PER_CHUNK` (`64`), `DEFAULT_SPARSE_MAX_CHUNKS` (`0`), types (`NativeFindMode`, `NativeFindBase`, `NativeFindSource`, `NativeFindOptions`, `NativeFind`, `BandHosts`, `PreparedIndex`, `SelectedHit`), `supportsNativeFind`, and helpers (`indexTexts`, `rangesOfText`, `chunkCount`, `chunkOfRow`, `rowsOfChunk`, `cleanLine`, `cleanCell`, `rowAtOffset`, `chunksOfQuery`, `realLine`, `hitOfSelection`, `rangeOfHit`).

### React bindings (`src/scrollport/react.tsx`)

- `useFindIndex(host, options)`: accepts either a `RefObject<HTMLElement | null>` (tracks host element replacement automatically) or a direct `HTMLElement | null` from a callback ref. Rebuilds when the host, row count, geometry, or accessors change, and discards stale pins immediately when the model generation changes. Uses `flushSync` inside `onReveal` and updates `setRealBands` in `useLayoutEffect`. Returns `{ find, realBands, pin, targets }`. Set `sliceMs` to make the text of a large index in slices.
- `bandsOfRows(first, last, rowCount, rowsPerChunk)`: validates geometry and returns the band indices covering rows `first` to `last` (inclusive).
- `BandPortals({ find, targets?, bands, render, rowCount, rowHeight, rowTop?, rowsPerChunk? })`: renders each real band into its band host via `createPortal`. Pass `targets` from the hook, and the rows stay mounted while the index is built again. Before a host exists, renders positioned fallback wrappers so initial paint is not empty.
- `useNativeFind(options)`: connects a scroller and host element for a custom virtual grid. Coalesces scroll and resize updates with `requestAnimationFrame`. Returns `{ scrollerRef, hostRef, find, realBands, pin, targets, rowsPerChunk }`.
- `NativeFindGrid`: virtual grid component passing `getRowCells: getRow` directly. Includes a viewport-bounded `inert` fast-scroll skeleton backdrop by default (`skeletonBackdrop?: boolean`, default `true`).
- `IndexedText({ text, className?, as? })`: renders plain inline cell text (`'span' | 'strong' | 'mark'`, default `'span'`).

### `VirtualGridTable` exports (`src/components/VirtualGridTable.tsx`)

Exports `VirtualGridTable`, `VirtualGridTableProps`, `ColumnMeta`, `ColumnSkeletonVariant`, and `TableDisplayMode`.

- **Native-find props:** `nativeFind`, `rowsPerChunk`, `onFind`, `defaultExpanded`, `autoScrollX`, and `autoScrollXTrigger`.
- **Skeleton props:** `isLoading` (viewport-filling loading skeleton; sets `aria-busy="true"` on the scroll container), `isRowLoaded` (per-row skeleton placeholders for unloaded indices; pass a new callback reference when row availability changes so the native Find index refreshes), and `skeletonRowCount` (explicit row or card count when `isLoading` is `true`). Set `meta.skeleton` (`'text' | 'numeric' | 'pill' | 'user'`) on any column to tailor its skeleton shape in both table and card modes.

## Migrating from v1 to v2

Version 2 replaced the foreground index text overlay with synchronous `beforematch` band swaps into real cells:

1. **Core options (`createNativeFind`):** Pass `host` (positioned full-height container) instead of a scroller and column geometry. Supply exactly one of `getRowText` or `getRowCells` (`NativeFindSource` discriminated union). Implement synchronous `onReveal(band, first, end)` to mount rows into `find.bandHost(band)` and call `find.setRealBands(...)`.
2. **React hook (`useNativeFind`):** Replaced `{ first, end, activeRow }` with `{ scrollerRef, hostRef, find, realBands, pin, rowsPerChunk }`. Render real bands with `<BandPortals>` instead of manually slicing rows from `first` to `end`.
3. **Sparse mode default:** `DEFAULT_SPARSE_MAX_CHUNKS` is now `0` (full attachment). Pass a positive integer `sparseMaxChunks` explicitly if you want opt-in sparse detachment in Firefox.
4. **Chunk size default:** `DEFAULT_ROWS_PER_CHUNK` is now `64` (up from `10`) to cut hidden index DOM nodes by 84.4% at 100,000 rows. Pass `rowsPerChunk` explicitly if a custom consumer expects a specific band size.
5. **Audit:** `find.audit(query)` is now `auditNativeFind(find, query)` from `scrollport/audit`.
6. **Table styles:** `VirtualGridTable` loads its own style sheet, `virtual-grid.css`. Its colours use the tokens of the page when they exist.
7. **Saved groups:** the table saves the groups that differ from the default. It still reads the row list that version 1 saved, and it writes the new form at the next change.

## Browser scope

| Browser | Status | Verified evidence |
|---|---|---|
| Desktop Chrome (headful, Linux Xvfb) | Verified (selected paths) | Headful Chrome 156, on an earlier build, at 5,000 and 100,000 rows: far queries, off-screen columns, two-line user cells, monotonic Next/Back, and Escape. CI runs the layout, focus and reveal suite in Chromium. Wrap-around direction, paste replacement and memory at 100,000 rows need a headful check of this build. |
| Desktop Firefox | Verified (without the find bar) | Firefox 160 at 100,007 rows, with `window.find`: all cards in reach, a far hit draws and shows its row, and the audit is exact. CI runs the same suite in Firefox. The find bar itself needs a manual check. |
| Desktop Edge | Not tested | Shares Blink engine ancestry with Chrome, but not verified directly. |
| Safari and iOS WebKit | CI tested (synthetic `beforematch`, layout) | CI runs Playwright WebKit (`Desktop Safari`): synthetic `beforematch`, `'onbeforematch' in HTMLElement.prototype`, `?demo=grid` (100k rows and `390x844`), and table/card layout checks. Real native Find bar and `window.find` are not tested. Desktop 100k card single-jump tests are marked `test.fixme` on WebKit, and `390x844` single-jump card reachability to `rows + 6` is marked `test.fixme` on all 3 browsers because measured card height exceeds `CARD_ESTIMATE_HEIGHT` (280px). |
| Android and small screens | Unit tested (390px jsdom) | Narrow-screen card view is flattened, virtualised, and indexed in jsdom tests at 390px; real mobile device memory and browser Find runs remain to verify. |

## Known limits

- **Synchronous swap requirement.** Real rows must mount and `setRealBands` must run synchronously inside `beforematch` (`flushSync` in React). Deferred swaps collapse the browser highlight.
- **Memory and search cost scale with indexed text.** Native find matches only text attached to the DOM, so all expanded row text stays in hidden index chunks. A server-backed table cannot fetch missing rows on demand because Chrome never exposes the find query.
- **Wrap-around direction in Chrome.** Because `beforematch` does not report whether the user stepped forward or backward, wrap-around jumps across the list boundary can invert host placement relative to the chunk.
- **Find bar close paths.** Page-delivered `Escape` and `Ctrl+F`/`Cmd+F` reset the pinned band. Closing the find bar with the mouse or browser menu emits no page keyboard event, so the last pinned band stays mounted until another reveal or `reset()`.
- **Plain text parity.** Every formatted cell must provide `meta.findText` matching its visible text, or match counts will diverge.
- **Indexed row model scope.** Only expanded, non-filtered rows in the current table row model are indexed. Rebuilding the index after data changes runs on the main thread (in slices above 10,000 rows) and clears any active pin.
- **Firefox match counter cap.** Firefox shows "More than 1,000 matches" above 1,000 hits.
- **No column headers in `NativeFindGrid`.** Use `VirtualGridTable` for headers, sorting, resizing, and grouped rows.

The background research is in `spike/native-find/FINDINGS.md`.

## Development

```sh
npm ci
npm run lint
npm test
npm run build         # with the type check
npm run test:browser  # Playwright, on the build in dist/
```

CI selects the jobs and unit tests from the changed files. The browser suite runs in Chromium, Firefox, and WebKit. A `v*` tag runs everything. `ci-gate` is the one check to require on `main`.

## Licence

MIT. See `LICENSE` (also emitted as `dist/LICENSE` during `npm run build`).
