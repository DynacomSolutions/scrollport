import { expect, test, type Page } from '@playwright/test'

type FindTest = {
  check: (query: string) => Record<'missing' | 'duplicates' | 'extra' | 'corrupt', unknown[]> & { expected: number; total: number }
  supported: boolean
  chunks: number
  textLength: number
}

const LAST_ROW = 99_999

/** Open the grid demo (`?demo=grid`) and wait for the index. */
async function openGrid(page: Page) {
  await page.goto('./?demo=grid&findTest')
  await page.waitForFunction(() => 'findTest' in window && window.findTest !== undefined)
}

const scroller = (page: Page) => page.locator('#grid.sp-grid')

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

test('grid: 100,000 rows have a place, and the last one is in reach', async ({ page }) => {
  await openGrid(page)
  const host = page.locator('#grid .sp-host')
  const heights = await host.evaluate((el) => [parseFloat((el as HTMLElement).style.height), el.getBoundingClientRect().height])
  expect(heights[0]).toBeGreaterThan(0)
  expect(Math.abs(heights[0] - heights[1])).toBeLessThan(16)

  await scroller(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect.poll(() => rowsInView(page)).toContain(LAST_ROW)

  for (const query of ['qx7r0099999', 'qx7r0050000', 'berlin']) {
    await expectExact(page, query)
  }
})

test('grid: a hit in a hidden chunk draws the row and shows it', async ({ page }) => {
  await openGrid(page)
  await page.evaluate(() => {
    const chunks = document.querySelectorAll('[data-sp-chunk]:not([data-sp-row])')
    const chunk = chunks[chunks.length - 1]
    chunk.removeAttribute('hidden')
    chunk.dispatchEvent(new Event('beforematch', { bubbles: true }))
    document.querySelector('[data-row="99999"]')!.scrollIntoView({ block: 'center' })
  })
  await expect.poll(() => rowsInView(page)).toContain(LAST_ROW)
  await expectExact(page, 'qx7r0099999')
  await expectExact(page, 'berlin')
})

test('grid: phone viewport (390x844) has no sideways overflow and reaches the last row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openGrid(page)
  await expect(scroller(page)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  const host = page.locator('#grid .sp-host')
  const heights = await host.evaluate((el) => [parseFloat((el as HTMLElement).style.height), el.getBoundingClientRect().height])
  expect(heights[0]).toBeGreaterThan(0)
  expect(Math.abs(heights[0] - heights[1])).toBeLessThan(16)

  await scroller(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect.poll(() => rowsInView(page)).toContain(LAST_ROW)
})

test('grid: DOM node count stays bounded at 100,000 rows', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'bounded DOM proof runs on Chromium')
  await openGrid(page)
  const stats = await page.evaluate(() => {
    const host = document.querySelector('#grid .sp-host')!
    const ft = (window as unknown as { findTest: FindTest }).findTest
    return {
      totalElements: document.querySelectorAll('*').length,
      hostElements: host.querySelectorAll('*').length,
      renderedRows: host.querySelectorAll('[data-row]').length,
      chunks: ft.chunks,
    }
  })
  console.log('[dom-proof][grid]', JSON.stringify(stats))
  expect(stats.chunks).toBe(Math.ceil(100_000 / 64))
  expect(stats.renderedRows).toBeGreaterThan(0)
  expect(stats.renderedRows).toBeLessThan(500)
  expect(stats.totalElements - stats.chunks).toBeLessThan(5_000)
})
