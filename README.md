# Scrollport

Scrollport makes the native browser find bar (Ctrl+F or Cmd+F) work in a virtual list. A grid of 100000 rows draws only the rows near the view. The find bar still finds every row, shows the true number of matches, and Enter walks the matches in order while the grid follows. The browser draws its own highlight on the real cell text.

It provides a framework-free core, a React hook, a React grid component, and a native find mode for the TanStack table in this repository. It adds no custom find box. The user keeps the native browser find bar.

> Two demos hold 100000 rows each. Run `npm run dev`, press Ctrl+F, and search `qx7r0099999` (last row), `qx7r0050000`, or `berlin` in the grid demo. Open `?demo=table` for the rich table and search `sophia.ward971` (last row), `bennett81`, or `berlin`.

## Why native find breaks in virtual lists

A virtual list draws only the rows in view. The other rows do not exist in the DOM. The browser find bar matches only text in the DOM, so it reports no matches for most of the list.

A custom search box replaces the native find bar. That loses the native match counter, keyboard shortcuts, and user habits. A page cannot read what the user types in the find bar, so it cannot build missing rows on demand. Chrome never tells the page the query. Firefox exposes it through the selection in some cases, but not for pasted text.

## How Scrollport solves it

Rows stay virtual. Only the rows near the view exist as real cells. The text of all other rows stays in a hidden index. The index only prompts the native match and is never shown.

- **Hidden index chunks.** The index splits rows into chunks of 10 rows (`DEFAULT_ROWS_PER_CHUNK = 10`). Each chunk holds one text node with one line per row and tabs between cells. Every chunk has `hidden="until-found"`, so it costs no layout and no scroll height.
- **One source of text per row.** A band is the rows of one chunk. After a reveal settles, each row's text exists in one place only: in its real cells, or in its index line, never in both. For a real band that draws only visible columns, the hidden off-screen columns sit inside each row element (`data-sp-row`) in ascending row order. The match total stays exact.
- **Swap on `beforematch`.** When the find bar matches text in a hidden chunk, the browser fires `beforematch` before it shows the match. Scrollport calls `onReveal` (`flushSync` in React) to render that band as real cells immediately. In Chrome (where the find selection is not exposed), the matched chunk keeps its text during `beforematch` so Chrome finishes scrolling and highlighting without collapsing the active range. The next animation frame clears the index copy and re-hides the chunk.
- **Pinned match band.** The band of the last hit stays real (with all columns rendered) until the next hit on another band, Escape (in both Chrome and Firefox), `reset()`, or a new index.
- **DOM order for Find Next and Find Back.** Each real band host (`data-sp-rows`) sits directly after its chunk (`data-sp-chunk`) on forward traversal and directly before it on backward traversal (Shift+Enter). Partial-column bands attach per-row hidden cells inside each row element so native Find always visits rows in ascending row order.
- **Firefox selection, horizontal scroll, and sparse mode.** Firefox exposes the matched text through the page selection. After the swap, Scrollport moves the selection to the same match in the real cell (counting across all columns, including already-rendered ones) and scrolls the cell into view horizontally. When a query touches at most 1000 chunks (`DEFAULT_SPARSE_MAX_CHUNKS = 1000`), Scrollport detaches all other chunks (sparse mode) and updates only changed bands on scroll. Pressing Escape or Ctrl+F (Cmd+F) resets sparse mode so new queries can match every chunk. Scrollport chooses sparse mode by behaviour, never by user agent.

The find bar total is the true total, with no cap on the page side. The cost is memory because all row text stays in the DOM (see "Known limits").

### What the browser does at the swap

Checked in headful Chrome 157 (real find bar on Xvfb) with a small test page:

| Swap timing | Result |
|---|---|
| Rows drawn and index line cleared inside `beforematch` | The active highlight lands on the real cell and the counter is exact (`1/1`, `1/22`). Chrome searches again after the event and matches the real cell text. |
| Same swap in a later task (scroll event or `requestAnimationFrame`) | The old match collapses. No highlight appears until the next Enter press. |
| Chrome gives no query and no row index | The page cannot identify the single row, so it renders the full 10-row band as real cells. |

## Quick start

```sh
npm ci
npm run dev        # demo on the address that Vite prints
npm test           # unit tests
npm run build      # static site in dist/, works under any sub-path
```

The library lives in `src/scrollport/`. It is not on npm yet: copy the folder or import it from this repository.

### React

```tsx
import { useCallback } from 'react'
import { NativeFindGrid } from './scrollport/react'

const getRow = (i: number) => [`id${i}`, 'Ada', 'Lovelace']

export function People() {
  const stable = useCallback(getRow, [])
  return <NativeFindGrid rowCount={100_000} columns={3} getRow={stable} />
}
```

### Without a framework

```ts
import { createNativeFind } from './scrollport/core'

// host: an element inside the scroller with position: relative and height rowCount * rowHeight.
const find = createNativeFind({
  host,
  rowCount: 100_000,
  rowHeight: 32,
  getRowText: (i) => `id${i}\tAda\tLovelace`,
  // Draw the band rows into find.bandHost(band) synchronously, then call setRealBands.
  onReveal: (band, first, end) => {
    drawRows(find.bandHost(band), first, end)
    find.setRealBands([...viewBands, band])
  },
})
// On every scroll: draw visible bands into their band hosts and call find.setRealBands(viewBands) in the same task.
find.destroy()
```

Draw the rows you pass to `setRealBands` as real text inside `find.bandHost(band)`. Give each row element a `data-row="<index>"` attribute. The rendered cell text must match `getRowText` or `getRowCells`, or the find bar counts a row twice or misses it. Use `find.audit(query)` in tests to verify this invariant.

### A table with rich cells (`VirtualGridTable`)

`VirtualGridTable` (TanStack Table and Virtual, avatars, links, pills, sticky columns, and grouped rows) supports a `nativeFind` prop. Open `?demo=table` for the 100000-row demo.

```tsx
const columns: ColumnDef<User>[] = [
  {
    accessorKey: 'email',
    header: 'Email',
    // Text that the cell shows. Without findText, the index uses String(row.getValue(columnId) ?? '').
    meta: { findText: (row) => row.original.email } satisfies ColumnMeta<User>,
    cell: ({ row }) => <IndexedText text={row.original.email} />,
  },
]

<VirtualGridTable tableId="users" data={users} columns={columns} nativeFind />
```

How it works:

- **Row model order.** The index holds one line per row of the table row model, after sorting, filtering, and expanding. A tree table indexes group rows and expanded sub-rows. Collapsed rows are not in the index.
- **Virtual rows and columns.** Rows near the view render in 10-row bands with only the visible and sticky columns. The index keeps the text of the non-rendered columns for those rows. The pinned match band renders all columns so the browser can scroll horizontally to any matched cell.
- **Real cell text.** `IndexedText` renders a plain inline element. Each cell's visible text must match its `meta.findText` value so the find bar counts matches accurately. The sticky group-row overlay is marked `inert` so its duplicate text adds no match.
- **Rebuilds and caching.** The index rebuilds when rows or visible columns change. Cell texts are cached per row object (`WeakMap`), so sorting or filtering reuses them. Column resize applies on pointer release (`columnResizeMode: 'onEnd'`).
- **Fixed column widths.** `nativeFind` gives every column its pixel `size` instead of a flexible `1fr` track.

`VirtualGridTable` props for native find: `nativeFind`, `onFind(find | null)` (exposes the core object for tests and tools), and `defaultExpanded` (starts with every group row expanded when no saved state exists). `ColumnMeta.findText(row)` provides the text of a formatted cell.

## API

### `createNativeFind(options): NativeFind` (`src/scrollport/core.ts`)

| Option | Type | Meaning |
|---|---|---|
| `host` | `HTMLElement` | Element inside the scroller with `position: relative` and full list height. Holds index chunks and band hosts. |
| `rowCount` | `number` | Number of rows. |
| `rowHeight` | `number` | Row height in px. Used as the chunk line height so revealed lines sit on their rows. |
| `rowTop` | `number` | Distance in px from the top of `host` to row 0 (for example a sticky header). Default `0`. |
| `getRowText` | `(row: number) => string` | Text of one row, with tabs between cells. Line breaks become spaces. Discriminated union: provide either `getRowText` or `getRowCells`. |
| `getRowCells` | `(row: number) => readonly string[]` | Cell texts of one row in column order. Tabs and line breaks become spaces. Discriminated union: provide either `getRowCells` or `getRowText`. |
| `rowsPerChunk` | `number` | Positive integer rows per band and per index chunk. Default `10` (`DEFAULT_ROWS_PER_CHUNK`). |
| `sparseMaxChunks` | `number` | Maximum chunks a query may touch to enter sparse mode (Firefox). Default `1000` (`DEFAULT_SPARSE_MAX_CHUNKS`). |
| `onReveal` | `(band: number, first: number, end: number) => void` | Called inside `beforematch` for hidden `band` (rows `first` to `end`, exclusive). Render the band into `bandHost(band)` and call `setRealBands` before returning. |
| `onActiveRow` | `(row: number) => void` | Called when the browser moves the selection onto a row (Firefox only). |
| `onReset` | `() => void` | Called on Escape or `reset()`. Release the pinned match band here. |

The returned `NativeFind` object exposes:

- `mode`: `'full' | 'sparse'`
- `query`: last find query from the browser selection (Firefox only, empty in Chrome)
- `chunkCount`, `rowsPerChunk`, `rowCount`
- `textLength`: total characters of index text
- `buildMs`: time in ms to build the index
- `attachedChunks`: number of chunks currently attached to `host`
- `realBands`: `ReadonlySet<number>` of bands currently marked real
- `bandHost(band)`: returns the container `HTMLElement` for the real rows of `band`
- `setRealBands(bands, cells?, fullBands?)`: marks which bands are real in the same task as the DOM update. `cells` lists the column indices rendered by those rows so the index retains the other columns. `fullBands` render all columns regardless of `cells`.
- `reset()`: returns to `'full'` mode, clears `query`, and calls `onReset`
- `audit(query)`: returns a `NativeFindAudit` comparing findable DOM matches against the data (`expected`, `expectedOccurrences`, `findable`, `total`, `missing`, `duplicates`, `extra`, `other`, `corrupt`, `realMatches`)
- `destroy()`: removes listeners, chunks, and band hosts

The module also exports the constants `DEFAULT_ROWS_PER_CHUNK` (`10`) and `DEFAULT_SPARSE_MAX_CHUNKS` (`1000`), the types `NativeFindMode`, `NativeFindBase`, `NativeFindSource`, `NativeFindOptions`, `NativeFindAudit`, `NativeFind`, and `SelectedHit`, and the pure helpers `chunkCount`, `chunkOfRow`, `rowsOfChunk`, `cleanLine`, `cleanCell`, `rowAtOffset`, `chunksOfQuery`, `realLine`, `hitOfSelection`, and `rangeOfHit`.

### `useFindIndex`, `BandPortals`, `useNativeFind`, `NativeFindGrid`, and `IndexedText` (`src/scrollport/react.tsx`)

- `useFindIndex(hostRef, options)`: creates and removes the core index inside `hostRef`. Rebuilds when `rowCount`, `rowHeight`, `rowTop`, accessors, or chunk options change (`onFind` is stored in a ref so inline callbacks never trigger a rebuild). Takes `NativeFindBase` (without `host`, `onReveal`, `onActiveRow`, and `onReset`), `NativeFindSource` (`getRowText` or `getRowCells`), plus `enabled` (default `true`), `viewBands` (stable array of visible bands), `realCells` (stable array of rendered column indices, default `null` for all columns), and `onFind`. Returns `{ find, realBands, pin }`, where `pin` is the band of the last hit (`-1` when none or out of range). Uses `flushSync` inside `onReveal` and updates `setRealBands` in `useLayoutEffect`.
- `bandsOfRows(first, last, rowCount, rowsPerChunk)`: returns the band indices covering rows `first` to `last` (inclusive).
- `BandPortals({ find, bands, render, rowCount, rowHeight, rowTop?, rowsPerChunk? })`: renders each real band into `find.bandHost(band)` with `createPortal` (skipping out-of-range bands). Before `find` is ready, it renders each band inside a positioned wrapper so the first paint is not empty.
- `useNativeFind(options)`: connects a scroller and host element for a custom grid. Takes `rowCount`, `rowHeight`, `getRowText` or `getRowCells`, `rowsPerChunk`, `sparseMaxChunks`, `realCells`, `overscan` (default `4`), and `onFind`. Returns `{ scrollerRef, hostRef, find, realBands, pin, rowsPerChunk }`. Pass a stable row accessor.
- `NativeFindGrid`: virtual grid component. Props: `rowCount`, `columns`, `getRow(row) => readonly string[]`, `rowHeight` (`32`), `columnWidth` (`120`), `height` (`'min(960px, 60vh)'`), `id`, `className`, `onFind`. Passes `getRowCells: getRow` directly so cell values containing tabs stay in one column.
- `IndexedText({ text, className?, as? })`: renders plain inline cell text (`'span' | 'strong' | 'mark'`, default `'span'`). Real rows hold normal DOM text that the find bar matches and highlights directly.

## Browser scope

| Browser | Status | Notes |
|---|---|---|
| Headless Firefox 150 | Verified | Verified with `window.find`: `beforematch` fires, the selection moves to the real cell after the swap, and `audit` is exact. |
| Real Chrome 157 (headful, Xvfb) | Acceptance pending | The `beforematch` swap is verified on a small test page (highlight lands on the real cell and counter is exact). Full 100000-row real Chrome acceptance benchmark is pending. |
| Safari, macOS, and mobile browsers | Not tested | Not yet verified. |

## Known limits

- **Synchronous swap requirement.** Real rows must render and `setRealBands` must run inside `beforematch` (React uses `flushSync`). Swapping in a later task causes Chrome to collapse the match.
- **Memory scales with row text.** Native find matches only text in the DOM, so all row text stays in hidden index chunks. A server-backed table cannot load missing rows on demand because Chrome never exposes the find query.
- **Plain text index.** The hidden index holds plain text. Every formatted cell must provide `meta.findText` matching its rendered text, or match counts will diverge.
- **Row model scope.** Collapsed group rows, filtered rows, and mobile card mode are not indexed. Rebuilding the index after data changes runs on the main thread and ends an active find session.
- **Firefox match counter cap.** Firefox displays "More than 1,000 matches" above 1000 matches and does not report an exact total. On busy hosts, rapid Enter presses across a wrap can occasionally drop a step or restart the counter.
- **No column headers in `NativeFindGrid`.** `NativeFindGrid` renders row cells only. Use `VirtualGridTable` for headers, sorting, resizing, and grouped rows.
- **Untested platforms.** Safari, macOS, and mobile browsers are not tested.

The research behind this approach is in `spike/native-find/FINDINGS.md`.

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build
```

CI runs these four steps on every pull request and on every push to `main`.

## Licence

MIT. See `LICENSE`.
