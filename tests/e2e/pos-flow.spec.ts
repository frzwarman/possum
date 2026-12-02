import { test, expect, demo, openShift, addItem, cart, go } from "./meja";
test("happy path: open shift, sell an item with a modifier, take cash, close the shift", async ({ page }) => {
  await demo(page);
  await openShift(page, "200000");
  await addItem(page, "Nasi goreng kampung", { eggs: true, note: "Tidak pedas, tanpa bawang" });
  await expect(cart(page).getByText("Tambah telur")).toBeVisible();
  await expect(cart(page).getByText("Tidak pedas, tanpa bawang")).toBeVisible();
  await expect(cart(page).locator(".bill-total")).toContainText(/Rp\s*30\.000/); // 25.000 + 5.000 telur
  await cart(page)
    .getByRole("button", { name: /Ke stasiun/ })
    .click();
  await expect(cart(page).getByText(/Dikirim/)).toBeVisible();
  await cart(page)
    .getByRole("button", { name: /^Bayar Rp/ })
    .click();
  const pay = page.getByRole("dialog", { name: "Terima pembayaran" });
  await expect(pay.locator(".payment-total")).toContainText(/Rp\s*30\.000/);
  await pay.getByLabel(/Uang diterima/).fill("50000");
  await expect(pay.locator(".bill-total")).toContainText(/Rp\s*20\.000/);
  await pay.getByRole("button", { name: /Catat pembayaran/ }).click();
  const receipt = page.getByRole("dialog", { name: "Pembayaran tercatat" });
  await expect(receipt.locator(".receipt-total")).toContainText(/Rp\s*30\.000/);
  await expect(receipt.locator(".receipt-sums")).toContainText(/Kembalian/);
  await expect(receipt.locator(".receipt-sums")).toContainText(/Rp\s*20\.000/);
  await receipt.getByRole("button", { name: "Tutup" }).click();
  // The menu follows the role: the owner on the till keeps the back office (Laporan) next to the shift.
  await go(page, "Sif");
  await expect(page.getByRole("heading", { name: "Laporan", exact: true })).toBeVisible();
  await expect(page.locator(".sidebar").getByRole("link", { name: "Laporan" })).toHaveCount(1);
  await page.getByRole("button", { name: "Tutup sif" }).click();
  const closing = page.getByRole("dialog", { name: "Tutup sif" });
  await expect(closing.locator(".payment-total, .bill-total")).toHaveCount(2); // the owner sees the expected cash and the gap
  await closing.getByLabel(/Uang tunai yang dihitung/).fill("225000");
  await closing.getByRole("button", { name: "Konfirmasi tutup sif" }).click();
  await expect(closing).toBeHidden();
  await expect(page.getByText("Tidak ada sif aktif")).toBeVisible();
  // Closed: the back office opens again on this device and the variance shows.
  await expect(page.getByRole("heading", { name: "Laporan", exact: true })).toBeVisible();
  await expect(page.locator(".sidebar").getByRole("link", { name: "Laporan" })).toBeVisible();
  await expect(page.locator(".history-list")).toContainText(/Dihitung Rp\s*225\.000/);
  await expect(page.locator(".history-list")).toContainText(/Selisih -Rp\s*5\.000/);
});
test("an unpaid order can be saved and reopened from Pesanan", async ({ page }) => {
  await demo(page);
  await openShift(page);
  await cart(page)
    .getByLabel(/Nomor pager/)
    .fill("Meja 03");
  await addItem(page, "Es teh manis");
  await cart(page).getByRole("button", { name: "Opsi pesanan" }).click();
  await cart(page).getByRole("button", { name: "Simpan pesanan" }).click();
  await expect(cart(page).getByText("Pesanan tersimpan")).toBeVisible();
  await page.locator(".sidebar").getByRole("link", { name: "Pesanan" }).click();
  const row = page.locator(".order-row").filter({ hasText: "Meja 03" });
  await expect(row).toContainText("Belum dibayar");
  await row.click();
  const detail = page.locator(".order-detail");
  await expect(detail).toContainText("Es teh manis");
  await detail.getByRole("button", { name: /Buka pesanan/ }).click();
  await expect(page).toHaveURL(/\/pos$/);
  await expect(cart(page).getByLabel(/Nomor pager/)).toHaveValue("Meja 03");
  await expect(cart(page).getByText("Es teh manis")).toBeVisible();
  await expect(cart(page).locator(".bill-total")).toContainText(/Rp\s*6\.000/);
});
test("the draft cart survives a page reload", async ({ page }) => {
  await demo(page);
  await addItem(page, "Es teh manis");
  await addItem(page, "Kentang goreng");
  await cart(page)
    .getByLabel(/Nomor pager/)
    .fill("Meja 07");
  await expect(cart(page).locator(".bill-total")).toContainText(/Rp\s*21\.000/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Kasir", level: 1 })).toBeVisible();
  await expect(cart(page).getByText("Es teh manis")).toBeVisible();
  await expect(cart(page).getByText("Kentang goreng")).toBeVisible();
  await expect(cart(page).getByLabel(/Nomor pager/)).toHaveValue("Meja 07");
  await expect(cart(page).locator(".bill-total")).toContainText(/Rp\s*21\.000/);
});
test("the same item twice is one line with quantity 2; the guest name travels with the order", async ({ page }) => {
  await demo(page);
  await openShift(page);
  await addItem(page, "Es teh manis");
  await addItem(page, "Es teh manis");
  await expect(cart(page).locator(".cart-line")).toHaveCount(1);
  await expect(cart(page).locator(".quantity-control span")).toHaveText("2");
  // A different option or note stays its own line.
  await addItem(page, "Nasi goreng kampung", { eggs: true });
  await addItem(page, "Nasi goreng kampung");
  await expect(cart(page).locator(".cart-line")).toHaveCount(3);
  await expect(cart(page).getByText("Tambah telur +Rp5.000")).toBeVisible();
  await cart(page).getByLabel("Nama (opsional)").fill("Indra");
  await cart(page).getByRole("button", { name: "Opsi pesanan" }).click();
  await cart(page).getByRole("button", { name: "Simpan pesanan" }).click();
  await expect(cart(page).getByRole("heading", { name: "Pesanan tersimpan" })).toBeVisible();
  await page.locator(".sidebar").getByRole("link", { name: "Pesanan" }).click();
  await page.getByLabel("Cari pesanan").fill("indra");
  await expect(page.locator(".order-row")).toHaveCount(1);
  await expect(page.locator(".order-row")).toContainText("Indra");
});
test("the cart empties from its menu, and closing the shift empties it too", async ({ page }) => {
  await demo(page);
  await openShift(page, "200000");
  await addItem(page, "Es teh manis");
  await cart(page).getByRole("button", { name: "Opsi pesanan" }).click();
  await page.getByRole("button", { name: "Kosongkan pesanan" }).click();
  await expect(cart(page).getByText("Es teh manis")).toHaveCount(0);
  // An unsaved cart is no sale: closing the shift must not hand it to the next shift.
  await addItem(page, "Es teh manis");
  await go(page, "Sif");
  await page.getByRole("button", { name: "Tutup sif" }).click();
  const closing = page.getByRole("dialog", { name: "Tutup sif" });
  await closing.getByLabel(/Uang tunai yang dihitung/).fill("200000");
  await closing.getByRole("button", { name: "Konfirmasi tutup sif" }).click();
  await expect(closing).toBeHidden();
  await go(page, "Kasir");
  await openShift(page, "200000");
  await expect(cart(page).getByText("Es teh manis")).toHaveCount(0);
  await expect(cart(page).locator(".bill-total")).toContainText(/Rp\s*0/);
});
test("the order type and the menu filter say which choice is on, not only by colour", async ({ page }) => {
  await demo(page);
  const mode = cart(page).locator(".mode-switch"),
    types = page.locator('[aria-label="Jenis menu"]');
  await expect(mode.getByRole("button", { name: "Makan di sini" })).toHaveAttribute("aria-pressed", "true");
  await mode.getByRole("button", { name: "Bungkus" }).click();
  await expect(mode.getByRole("button", { name: "Bungkus" })).toHaveAttribute("aria-pressed", "true");
  await expect(mode.getByRole("button", { name: "Makan di sini" })).toHaveAttribute("aria-pressed", "false");
  await types.getByRole("button", { name: /^Minuman/ }).click();
  await expect(types.getByRole("button", { name: /^Minuman/ })).toHaveAttribute("aria-pressed", "true");
  await expect(types.getByRole("button", { name: /^Semua/ })).toHaveAttribute("aria-pressed", "false");
});
