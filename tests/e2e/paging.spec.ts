import { test, expect, demo, go, openShift } from "./meja";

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

// The count screen lists every bahan; a search box narrows that list without changing what must be counted.
test("the count list has a search box that narrows the list", async ({ page }) => {
  await demo(page);
  await go(page, "Hitung stok");
  await page.getByRole("button", { name: "Mulai menghitung" }).click();
  const lines = page.locator(".count-list .count-line");
  await expect(lines.first()).toBeVisible();
  const all = await lines.count();
  expect(all).toBeGreaterThan(8);
  // A compact box at the start of the list, not stretched across it.
  const searchBox = (await page.locator(".count-search").boundingBox())!;
  const listBox = (await page.locator(".count-list").boundingBox())!;
  expect(searchBox.width).toBeLessThan(listBox.width - 40);
  expect(searchBox.x - listBox.x).toBeLessThan(24);
  await page.getByLabel("Cari bahan untuk dihitung").fill("teh");
  const some = await lines.count();
  expect(some).toBeGreaterThan(0);
  expect(some).toBeLessThan(all);
  await expect(lines.first()).toContainText(/teh/i);
  await page.getByLabel("Cari bahan untuk dihitung").fill("zzzz");
  await expect(lines).toHaveCount(0);
  await expect(page.getByText(/Tidak ada bahan yang cocok/)).toBeVisible();
  await page.getByLabel("Cari bahan untuk dihitung").fill("");
  await expect(lines).toHaveCount(all);
});

// On a narrow screen the count header stays tidy: title and buttons share a row, the progress is one line under them.
test("the count header stays tidy on a narrow screen, with the hint on the right of the count", async ({ page }) => {
  await demo(page);
  await openShift(page); // the count before closing is the one that shows the "must count everything" hint
  await go(page, "Hitung stok");
  await page.getByRole("button", { name: "Mulai menghitung" }).click();
  await expect(page.locator(".count-line").first()).toBeVisible();
  for (const width of [1000, 760, 420]) {
    await page.setViewportSize({ width, height: 700 });
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const [title, jeda, progress] = [
      await box("#count-title"),
      await box(".count-actions .btn"),
      await box(".count-progress > span"),
    ];
    expect(progress.height, `progress text wraps at ${width}px`).toBeLessThan(26);
    const block = await box(".count-progress");
    if (width >= 760) {
      expect(block.width, `progress is a compact block, not full width, at ${width}px`).toBeLessThan(400);
      const right = await box(".count-actions");
      expect(
        Math.abs(block.x + block.width - (right.x + right.width)),
        `progress is on the right at ${width}px`,
      ).toBeLessThan(2);
    }
    if (width >= 760) expect(Math.abs(title.y - jeda.y), `buttons share the title row at ${width}px`).toBeLessThan(40);
    expect(progress.y).toBeGreaterThan(title.y);
    const [hint, bar] = [await box(".count-progress-hint"), await box(".count-progress > i")];
    expect(Math.abs(hint.y - progress.y), `hint is on the count line at ${width}px`).toBeLessThan(10);
    expect(hint.x, `hint is right of the count at ${width}px`).toBeGreaterThan(progress.x + progress.width);
    expect(
      Math.abs(hint.x + hint.width - (bar.x + bar.width)),
      `hint ends at the right edge at ${width}px`,
    ).toBeLessThan(2);
  }
});

// Counted bahan can be hidden so only what is left shows; the bahan being counted stays, and everything returns when unticked.
test("the count list can hide the bahan already counted", async ({ page }) => {
  await demo(page);
  await go(page, "Hitung stok");
  await page.getByRole("button", { name: "Mulai menghitung" }).click();
  const lines = page.locator(".count-list .count-line");
  await expect(lines.first()).toBeVisible();
  const all = await lines.count();
  // Count the first bahan (type a number, go on to the next one).
  const box = page.locator(".count-entry input").first();
  await box.fill("1");
  await page.getByRole("button", { name: /^Berikutnya:/ }).click();
  await expect(page.locator(".count-line.counted:not(.current)")).toHaveCount(1);
  await page.getByLabel("Sembunyikan yang sudah dihitung").check();
  await expect(lines).toHaveCount(all - 1);
  await expect(page.locator(".count-line.counted:not(.current)")).toHaveCount(0);
  await expect(page.locator(".count-line.current")).toHaveCount(1);
  await page.getByLabel("Sembunyikan yang sudah dihitung").uncheck();
  await expect(lines).toHaveCount(all);
});
