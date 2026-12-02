import { test, expect, demo, go } from './meja'

// Long lists are pages with a search box, so nobody scrolls through 277 bahan; the sidebar answers a press and a navigation.
test('Menu & resep is paged and searchable', async ({ page }) => {
  await demo(page)
  await go(page, 'Menu & resep')
  const rows = page.locator('.set-list .admin-row')
  await expect(rows).toHaveCount(10)
  const pager = page.getByRole('navigation', { name: 'Halaman daftar' })
  await expect(pager).toContainText('1–10 dari 16 menu')
  await expect(pager.getByRole('button', { name: 'Halaman sebelumnya' })).toBeDisabled()
  await pager.getByRole('button', { name: 'Halaman berikutnya' }).click()
  await expect(rows).toHaveCount(6)
  await expect(pager).toContainText('11–16 dari 16 menu')
  await expect(pager.getByRole('button', { name: 'Halaman berikutnya' })).toBeDisabled()
  // The page's own search finds across every page and returns to page 1.
  await page.getByLabel('Cari menu').fill('americano')
  await expect(rows.first()).toContainText(/americano/i)
  await expect(pager).toHaveCount(0)
})

test('Stok pages its list of bahan, and the sidebar pops the item that opens', async ({ page }) => {
  await demo(page)
  await go(page, 'Stok')
  const rows = page.locator('.stock-list .stock-row')
  await expect(rows.first()).toBeVisible()
  expect(await rows.count()).toBeLessThanOrEqual(20)
  // The newly active sidebar item and its page both carry their entrance animation (reduced motion switches them off).
  const names = await page.evaluate(() => [document.querySelector('.nav-link.active'), document.querySelector('.nav-link.active svg'), document.querySelector('.page-content')].map((e) => (e ? getComputedStyle(e).animationName : '')))
  expect(names).toEqual(['nav-pill-pop', 'nav-icon-pop', 'page-in'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const calm = await page.evaluate(() => getComputedStyle(document.querySelector('.nav-link.active')!).animationName)
  expect(calm).toBe('none')
})
