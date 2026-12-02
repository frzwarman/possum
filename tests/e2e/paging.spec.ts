import { test, expect, demo, go } from "./meja";

// Long lists are pages with a search box, so nobody scrolls through 277 bahan; the sidebar answers a press and a navigation.
test("Menu & resep is paged and searchable", async ({ page }) => {
  await demo(page);
  await go(page, "Menu & resep");
  const rows = page.locator(".set-list .admin-row");
  await expect(rows).toHaveCount(10);
  const pager = page.getByRole("navigation", { name: "Halaman daftar" });
  await expect(pager).toContainText("1–10 dari 16 menu");
  await expect(pager.getByRole("button", { name: "Halaman sebelumnya" })).toBeDisabled();
  await pager.getByRole("button", { name: "Halaman berikutnya" }).click();
  await expect(rows).toHaveCount(6);
  await expect(pager).toContainText("11–16 dari 16 menu");
  await expect(pager.getByRole("button", { name: "Halaman berikutnya" })).toBeDisabled();
  // The page's own search finds across every page and returns to page 1.
  await page.getByLabel("Cari menu").fill("americano");
  await expect(rows.first()).toContainText(/americano/i);
  await expect(pager).toHaveCount(0);
});

test("Stok pages its list of bahan, and the sidebar pops the item that opens", async ({ page }) => {
  await demo(page);
  await go(page, "Stok");
  const rows = page.locator(".stock-list .stock-row");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeLessThanOrEqual(20);
  // The newly active sidebar item and its page both carry their entrance animation (reduced motion switches them off).
  const names = await page.evaluate(() =>
    [
      document.querySelector(".nav-link.active"),
      document.querySelector(".nav-link.active svg"),
      document.querySelector(".page-content"),
    ].map((e) => (e ? getComputedStyle(e).animationName : "")),
  );
  expect(names).toEqual(["nav-pill-pop", "nav-icon-pop", "page-in"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const calm = await page.evaluate(() => getComputedStyle(document.querySelector(".nav-link.active")!).animationName);
  expect(calm).toBe("none");
});

// The search box above a paged table must lay out as one row inside its box (icon, then the text field), on Hari ini and Stok.
test("the search box above Hampir habis is one tidy row, and searching narrows every page", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await demo(page);
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith("meja-demo-"))!;
    const db: IDBDatabase = await new Promise((ok, no) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    await new Promise<void>((ok, no) => {
      const tx = db.transaction("stock", "readwrite"),
        st = tx.objectStore("stock");
      for (let i = 1; i <= 34; i++)
        st.put({
          id: `seed-${i}`,
          name: `Bahan uji ${String(i).padStart(2, "0")}`,
          unit: "g",
          threshold: 1000,
          area: i % 2 ? "Bar" : "Dapur",
          aliases: [],
        });
      tx.oncomplete = () => ok();
      tx.onerror = () => no(tx.error);
    });
    db.close();
  });
  for (const [path, label] of [
    ["/today", "Cari bahan yang hampir habis"],
    ["/inventory", "Cari bahan yang habis"],
  ] as const) {
    await page.goto(path);
    const input = page.getByLabel(label);
    await expect(input).toBeVisible();
    const box = (await page.locator(".paged-search").first().boundingBox())!,
      field = (await input.boundingBox())!;
    const icon = (await page.locator(".paged-search svg").first().boundingBox())!;
    expect(box.height).toBeGreaterThan(34);
    expect(box.height).toBeLessThan(64);
    expect(field.y).toBeGreaterThanOrEqual(box.y - 1);
    expect(field.y + field.height).toBeLessThanOrEqual(box.y + box.height + 1);
    expect(Math.abs(icon.y + icon.height / 2 - (field.y + field.height / 2))).toBeLessThan(6); // same row
    expect(icon.x + icon.width).toBeLessThanOrEqual(field.x + 2); // icon before the text
    await input.fill("uji 3");
    await expect(page.locator(".data-table tbody tr")).toHaveCount(5);
    await expect(
      input.locator("xpath=ancestor::article[1]").getByRole("navigation", { name: "Halaman daftar" }),
    ).toHaveCount(0);
  }
});

// "Perlu Anda" must stay short however many things need attention: a group of more than three is one row with a count.
test("Perlu Anda summarises 34 empty bahan as one row, even when expanded", async ({ page }) => {
  await demo(page);
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith("meja-demo-"))!;
    const db: IDBDatabase = await new Promise((ok, no) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    await new Promise<void>((ok, no) => {
      const tx = db.transaction("stock", "readwrite"),
        st = tx.objectStore("stock");
      for (let i = 1; i <= 34; i++)
        st.put({
          id: `seed-${i}`,
          name: `Bahan uji ${String(i).padStart(2, "0")}`,
          unit: "g",
          threshold: 1000,
          area: "Bar",
          aliases: [],
        });
      tx.oncomplete = () => ok();
      tx.onerror = () => no(tx.error);
    });
    db.close();
  });
  await page.goto("/today");
  const card = page.locator(".needs-panel");
  const more = card.getByRole("button", { name: /Lihat semua/ });
  if (await more.count()) await more.click();
  await expect(card.locator(".need-row").filter({ hasText: /^\s*\d+ bahan habis\s*$/ })).toHaveCount(1);
  expect(await card.locator(".need-row").count()).toBeLessThanOrEqual(10);
  await expect(card).not.toContainText("Bahan uji 01");
});
