import { expect, test, type Page } from '@playwright/test'

type FindTest = {
  check: (query: string) => Record<'missing' | 'duplicates' | 'extra' | 'corrupt', unknown[]> & { expected: number; total: number }
  chunks: number
}

/** Open the demo and wait for the index. */
async function open(page: Page, mode: 'table' | 'card' | 'auto', query = '') {
  await page.addInitScript((value) => localStorage.setItem('table.users.displayMode', value), mode)
  await page.goto(`./?findTest${query}`)
  await page.waitForFunction(() => 'findTest' in window && window.findTest !== undefined)
}

const scroller = (page: Page) => page.locator('.table-wrap, .card-wrap')

/** The indexes of the rows that the user sees. */
const rowsInView = (page: Page) =>
  scroller(page).evaluate((el) => {
    const view = el.getBoundingClientRect()
    return [...el.querySelectorAll<HTMLElement>('[data-row]')]
      .filter((row) => {
        const box = row.getBoundingClientRect()
        return box.bottom > view.top + 1 && box.top < view.bottom - 1
      })
      .map((row) => Number(row.dataset.row))
  })

async function expectExact(page: Page, query: string) {
  const audit = await page.evaluate((text) => (window as unknown as { findTest: FindTest }).findTest.check(text), query)
  expect(audit).toMatchObject({ missing: [], duplicates: [], extra: [], corrupt: [] })
  expect(audit.expected).toBeGreaterThan(0)
}

test('the browser reveals hidden text', async ({ page }) => {
  await open(page, 'table', '&rows=300')
  expect(await page.evaluate(() => 'onbeforematch' in HTMLElement.prototype)).toBe(true)
})

// Default poll timeout on Chromium and Firefox; WebKitGTK CI needs extra margin for slower main-thread layout at 100k rows.
const rowPollOptions = (browserName: string) => (browserName === 'webkit' ? { timeout: 30_000 } : undefined)

for (const mode of ['table', 'card'] as const) {
  test(`${mode}: 100,000 rows have a place, and the last one is in reach`, async ({ page, browserName }) => {
    await open(page, mode)
    const list = page.locator('.table-inner, .card-groups-virtual')
    const heights = await list.evaluate((el) => [parseFloat((el as HTMLElement).style.height), el.getBoundingClientRect().height])
    expect(Math.abs(heights[0] - heights[1])).toBeLessThan(16) // above its limit, a browser gives 0 or cuts the height
    await scroller(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect.poll(() => rowsInView(page), rowPollOptions(browserName)).toContain(100_006)
    await expectExact(page, 'sophia.ward971')
  })

  test(`${mode}: a hit in a hidden row draws the row and shows it`, async ({ page, browserName }) => {
    await open(page, mode)
    // The browser sends this event for a match in hidden text, then it scrolls to the match.
    await page.evaluate(() => {
      const chunks = document.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')
      const chunk = chunks[chunks.length - 1]
      chunk.removeAttribute('hidden')
      chunk.dispatchEvent(new Event('beforematch', { bubbles: true }))
      document.querySelector('[data-row="100006"]')!.scrollIntoView({ block: 'center' })
    })
    await expect.poll(() => rowsInView(page), rowPollOptions(browserName)).toContain(100_006)
    await expectExact(page, 'sophia.ward971')
  })
}

test('window.find reaches a row far away and comes back', async ({ page, browserName }) => {
  test.skip(browserName !== 'firefox', 'window.find of Chromium does not search hidden text')
  await open(page, 'card')
  const find = (text: string) => page.evaluate((value) => (window as unknown as { find: (text: string) => boolean }).find(value), text)
  expect(await find('sophia.ward971@')).toBe(true)
  await expect.poll(() => rowsInView(page)).toContain(100_006)
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('sophia.ward971@')
})

test('a group toggle keeps the focus', async ({ page }) => {
  await open(page, 'table', '&rows=300')
  const toggle = page.locator('[data-row="0"] .group-toggle')
  await toggle.focus()
  for (const expanded of ['false', 'true']) {
    await page.keyboard.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', expanded)
    await expect(toggle).toBeFocused()
  }
})

test('the header stays over its columns, and the sticky columns stay at the edge', async ({ page }) => {
  await open(page, 'table', '&rows=300')
  await scroller(page).evaluate((el) => el.scrollTo(1500, 2000))
  // The wrapper has no height, so that it takes no space. Its row is what the user sees.
  const row = page.locator('.department-sticky-overlay [role="row"]')
  await expect(row).toBeVisible()
  const header = (await page.locator('.header-row').boundingBox())!
  expect(Math.abs((await row.boundingBox())!.y - (header.y + header.height))).toBeLessThanOrEqual(1)
  const lefts = (selector: string) =>
    page.locator(selector).evaluateAll((cells) => cells.map((cell) => [cell.getAttribute('aria-colindex'), Math.round(cell.getBoundingClientRect().left)]))
  await expect(async () => {
    const head = await lefts('.header-row [role="columnheader"]')
    expect(head[0]).toEqual(['1', 0])
    expect(await lefts('.department-sticky-overlay [role="cell"]')).toEqual(head)
  }).toPass({ timeout: 5000 })
})

for (const dir of ['ltr', 'rtl'] as const) {
  test(`${dir}: each cell has the place and the width of its header`, async ({ page }) => {
    await open(page, 'table', '&rows=300')
    await page.evaluate((value) => (document.documentElement.dir = value), dir)
    const nameIsInCell = await page.locator('[data-row="1"] .user-primary > span').evaluate((name) => {
      const [text, cell] = [name, name.closest('[role="cell"]')!].map((el) => el.getBoundingClientRect())
      return text.width > 0 && text.left >= cell.left && text.right <= cell.right
    })
    expect(nameIsInCell).toBe(true)
    for (const left of [0, 900, 1500, 3000]) {
      await scroller(page).evaluate((el, x) => el.scrollTo(x, 0), dir === 'rtl' ? -left : left)
      await expect
        .poll(() =>
          page.evaluate(() => {
            const heads = new Map([...document.querySelectorAll('.header-row [role="columnheader"]')].map((el) => [el.getAttribute('aria-colindex'), el.getBoundingClientRect()]))
            const cells = [...document.querySelectorAll('[data-row] [role="cell"]')]
            const wrong = cells.filter((cell) => {
              const head = heads.get(cell.getAttribute('aria-colindex'))
              const box = cell.getBoundingClientRect()
              return !head || Math.abs(box.left - head.left) > 1 || Math.abs(box.width - head.width) > 1
            })
            return cells.length > 0 ? wrong.length : -1
          }),
        )
        .toBe(0)
    }
  })
}

test('skeletons do not animate behind the rows', async ({ page }) => {
  await open(page, 'table', '&rows=300')
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0)
})

test('a phone shows cards without sideways overflow, and the search works by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await open(page, 'auto', '&rows=300')
  await expect(page.locator('.card-wrap')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('combobox').fill('berlin')
  await page.keyboard.press('Enter')
  await expect(page.locator('.users-count')).toHaveText(/^\d+ \/ 300$/)
  await expect(page.locator('mark').first()).toHaveText(/berlin/i)
  await page.keyboard.press('Tab')
})

for (const rows of [10_000, 100_000] as const) {
  test(`phone viewport (390x844): ${rows.toLocaleString('en-US')} rows have no sideways overflow or clipped height`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page, 'auto', rows === 100_000 ? '' : `&rows=${rows}`)
    await expect(page.locator('.card-wrap')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    const list = page.locator('.card-groups-virtual')
    const heights = await list.evaluate((el) => [parseFloat((el as HTMLElement).style.height), el.getBoundingClientRect().height])
    expect(heights[0]).toBeGreaterThan(0)
    expect(Math.abs(heights[0] - heights[1])).toBeLessThan(16)
  })

  test(`phone viewport (390x844): ${rows.toLocaleString('en-US')} rows reach the last row on a single jump`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page, 'auto', rows === 100_000 ? '' : `&rows=${rows}`)
    await expect(page.locator('.card-wrap')).toBeVisible()
    await scroller(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
    try {
      await expect.poll(() => rowsInView(page), rowPollOptions(browserName)).toContain(rows + 6)
    } catch (err) {
      const diag = await scroller(page).evaluate((el) => {
        const list = el.querySelector('.card-groups-virtual') as HTMLElement | null
        const view = el.getBoundingClientRect()
        const cards = [...el.querySelectorAll<HTMLElement>('[data-row]')].map((c) => {
          const r = c.getBoundingClientRect()
          return {
            row: Number(c.dataset.row),
            top: Math.round(r.top - view.top),
            bottom: Math.round(r.bottom - view.top),
            h: Math.round(r.height),
            transform: c.style.transform,
          }
        })
        return {
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          listStyleHeight: list?.style.height,
          listRectHeight: list?.getBoundingClientRect().height,
          cards,
        }
      })
      console.log(`[diag][${browserName}][${rows}]`, JSON.stringify(diag))
      throw err
    }
  })
}

for (const mode of ['table', 'card'] as const) {
  test(`${mode}: DOM node count stays bounded at 100,000 rows`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'bounded DOM proof runs on Chromium')
    await open(page, mode)
    const stats = await page.evaluate(() => {
      const inner = document.querySelector('.table-inner, .card-groups-virtual')!
      const ft = (window as unknown as { findTest: FindTest }).findTest
      return {
        totalElements: document.querySelectorAll('*').length,
        listElements: inner.querySelectorAll('*').length,
        renderedRows: inner.querySelectorAll('[data-row]').length,
        chunks: ft.chunks,
      }
    })
    console.log(`[dom-proof][${mode}]`, JSON.stringify(stats))
    const expectedChunks = Math.ceil(100_007 / (mode === 'card' ? 8 : 64))
    expect(stats.chunks).toBe(expectedChunks)
    expect(stats.renderedRows).toBeGreaterThan(0)
    expect(stats.renderedRows).toBeLessThan(500)
    expect(stats.totalElements - stats.chunks).toBeLessThan(5_000)
  })
}
