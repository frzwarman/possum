import { test, expect, demo, addItem, cart, go, prints } from "./meja";
// Cashless pilot PRD (2026-11-13): card or QRIS on an EDC, the receipt prints by itself, compliments,
// voiding one item with a PIN, and a close that matches each EDC's settlement slip after a stock count.
test("a cashless day: EDC payment, compliment, item void, count, then the EDC settlement", async ({ page }) => {
  await demo(page);
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Restoran" }).click();
  await page.getByLabel(/Tablet dapur & bar/).uncheck();
  await page.getByLabel(/Terima tunai/).uncheck();
  await page.getByLabel(/Mesin EDC/).fill("BCA, BRI");
  await page.getByLabel(/Anggaran compliment/).fill("3000000");
  await page.getByLabel("Keluarga pemilik").fill("Bu Rina, Kevin");
  await page.getByRole("button", { name: "Simpan pengaturan" }).click();
  await expect(page.getByText("Pengaturan tersimpan")).toBeVisible();
  await go(page, "Kasir");
  // No float: the cashier checks the EDCs and opens.
  await page.getByRole("button", { name: /Buka sif untuk melayani/ }).click();
  await expect(page.getByLabel(/Modal kas awal/)).toHaveCount(0);
  // At least one EDC must be ticked before the shift opens.
  await expect(page.getByRole("button", { name: "Buka sif sekarang" })).toBeDisabled();
  await page.getByRole("button", { name: /^EDC BCA/ }).click();
  await page.getByRole("button", { name: /^EDC BRI/ }).click();
  await page.getByRole("button", { name: "Buka sif sekarang" }).click();
  await expect(page.getByText("Sif terbuka", { exact: true })).toBeVisible();
  // A card sale on EDC BRI with the approval code; the receipt prints without a tap.
  await addItem(page, "Nasi goreng kampung");
  await addItem(page, "Es teh manis");
  await cart(page)
    .getByRole("button", { name: /^Bayar Rp/ })
    .click();
  const pay = page.getByRole("dialog", { name: "Terima pembayaran" });
  await expect(pay.getByRole("button", { name: "Tunai" })).toHaveCount(0);
  await pay.getByRole("button", { name: "EDC BRI" }).click();
  await pay.getByLabel(/Kode approval/).fill("412093");
  const before = await prints(page);
  await pay.getByRole("button", { name: /Konfirmasi: dibayar di EDC BRI/ }).click();
  const receipt = page.getByRole("dialog", { name: "Pembayaran tercatat" });
  await expect(receipt).toContainText("Kartu, EDC BRI");
  await expect(receipt).toContainText("412093");
  // No print window opens by itself (it froze the till); the pinned button prints and is logged.
  expect(await prints(page)).toBe(before);
  await expect(receipt.getByRole("button", { name: /Cetak struk/ })).toBeVisible();
  await page.keyboard.press("Escape");
  // Owner's family: free, no payment sheet.
  await addItem(page, "Es teh manis");
  await cart(page).getByRole("button", { name: "Compliment" }).click();
  await cart(page)
    .getByRole("button", { name: /Keluarga pemilik/ })
    .click();
  // Who: pills (owners, the family set under Restoran, a family guest); "Lainnya" types a name.
  await expect(cart(page).getByRole("button", { name: "Bu Rina" })).toBeVisible();
  await expect(cart(page).getByRole("button", { name: "Kevin" })).toBeVisible();
  await cart(page).getByRole("button", { name: "Lainnya" }).click();
  await cart(page).getByLabel("Nama penerima compliment").fill("Rino");
  await cart(page)
    .getByRole("button", { name: /Simpan compliment/ })
    .click();
  await expect(page.getByRole("dialog", { name: "Compliment tercatat" })).toContainText("Compliment");
  await page.keyboard.press("Escape");
  // Part of the paid card order goes back: the rice stays sold, the tea is refunded (a paid item is no longer cancelled alone).
  await go(page, "Pesanan");
  await page.getByRole("button", { name: /^Lunas/ }).click();
  await page.getByLabel("Cari pesanan").fill("412093");
  await page.locator(".order-row").first().click();
  const detail = page.locator(".order-detail");
  await expect(detail.getByRole("button", { name: "Batalkan item" })).toHaveCount(0);
  await detail.getByRole("button", { name: "Kembalikan dana" }).click();
  await detail.getByLabel(/Jumlah Nasi goreng kampung dikembalikan/).fill("0");
  await detail.getByLabel(/Alasan wajib/).fill("Salah menu");
  await detail.getByRole("button", { name: "Konfirmasi pengembalian" }).click();
  await expect(page.getByText(/Pengembalian .* tercatat/)).toBeVisible();
  // Close: count first, then each EDC's slip. BRI took the rice only now.
  await go(page, "Sif");
  await expect(page.getByRole("heading", { name: "Laporan", level: 1 })).toBeVisible();
  await expect(page.locator(".metric").filter({ hasText: "Staf Rp" })).toContainText("Rp6.000");
  await page.getByLabel("Slip EDC BCA").fill("0");
  await page.getByLabel("Slip EDC BRI").fill("25000");
  await expect(page.getByRole("button", { name: "Tutup sif" })).toBeDisabled();
  await expect(page.locator(".close-missing")).toContainText("Kirim hitung stok dulu");
  await go(page, "Hitung stok");
  await page.getByRole("button", { name: "Mulai menghitung" }).click();
  const count = page.getByRole("region", { name: /^Hitung:/ });
  // The count before closing covers every bahan: one item counted cannot be sent (the walk through all 21 is on the count screen).
  await count.getByRole("button", { name: /^Teh \(porsi\)/ }).click();
  await count.getByLabel("Jumlah").fill("40");
  await expect(count.getByRole("button", { name: "Kirim untuk ditinjau" })).toBeDisabled();
  // A complete count, written to the device as the count screen would send it.
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith("meja-demo-"))!;
    const handle: IDBDatabase = await new Promise((ok, no) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    const at = new Date().toISOString();
    await new Promise<void>((ok, no) => {
      const tx = handle.transaction("counts", "readwrite");
      tx.objectStore("counts").put({
        id: crypto.randomUUID(),
        area: "Semua area",
        status: "submitted",
        lines: [],
        startedBy: "demo-owner",
        startedAt: at,
        submittedAt: at,
      });
      tx.oncomplete = () => ok();
      tx.onerror = () => no(tx.error!);
    });
    handle.close();
  });
  await page.reload(); // the app reads the device again
  await go(page, "Sif");
  await page.getByLabel("Slip EDC BCA").fill("0");
  await page.getByLabel("Slip EDC BRI").fill("25000");
  await expect(page.locator(".settle-row").filter({ hasText: "BRI" })).toContainText("Cocok");
  await expect(page.locator(".close-missing")).toHaveCount(0);
  await page.getByRole("button", { name: "Tutup sif" }).click();
  await expect(page.getByText(/Sif ditutup/)).toBeVisible();
});

// Only the EDCs the cashier ticked at the start of the shift are offered at payment and asked for at close.
test("an EDC left unticked when the shift opens is not offered at payment or at close", async ({ page }) => {
  await demo(page);
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Restoran" }).click();
  await page.getByLabel(/Tablet dapur & bar/).uncheck();
  await page.getByLabel(/Terima tunai/).uncheck();
  await page.getByLabel(/Mesin EDC/).fill("BCA, BRI, Mandiri");
  await page.getByRole("button", { name: "Simpan pengaturan" }).click();
  await expect(page.getByText("Pengaturan tersimpan")).toBeVisible();
  await go(page, "Kasir");
  await page.getByRole("button", { name: /Buka sif untuk melayani/ }).click();
  await page.getByRole("button", { name: /^EDC BCA/ }).click();
  await page.getByRole("button", { name: /^EDC BRI/ }).click();
  await page.getByRole("button", { name: "Buka sif sekarang" }).click();
  await expect(page.getByText("Sif terbuka", { exact: true })).toBeVisible();
  await addItem(page, "Es teh manis");
  await cart(page)
    .getByRole("button", { name: /^Bayar Rp/ })
    .click();
  const pay = page.getByRole("dialog", { name: "Terima pembayaran" });
  await expect(pay.getByRole("button", { name: "EDC BCA", exact: true })).toBeVisible();
  await expect(pay.getByRole("button", { name: "EDC BRI", exact: true })).toBeVisible();
  await expect(pay.getByRole("button", { name: "EDC Mandiri", exact: true })).toHaveCount(0);
  // Still so after a reload of the till.
  await page.keyboard.press("Escape");
  await page.reload();
  await cart(page)
    .getByRole("button", { name: /^Bayar Rp/ })
    .click();
  await expect(pay.getByRole("button", { name: "EDC BRI", exact: true })).toBeVisible();
  await expect(pay.getByRole("button", { name: "EDC Mandiri", exact: true })).toHaveCount(0);
  await page.goto("/reports");
  await expect(page.getByLabel("Slip EDC BCA")).toBeVisible();
  await expect(page.getByLabel("Slip EDC Mandiri")).toHaveCount(0);
});
