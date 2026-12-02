import { test, expect, demo, openShift, addItem, cart, go, balance, sell } from "./meja";
// Pilot PRD: no bar or kitchen tablets yet. The cashier tells them, stock moves when the order is paid,
// the cashier keeps stock between orders, and the till never opens the manager screens during a shift.
test("without station tablets, paying sends the order and moves stock in one tap", async ({ page }) => {
  await demo(page);
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Restoran" }).click();
  await page.getByLabel(/Tablet dapur & bar/).uncheck();
  await page.getByRole("button", { name: "Simpan pengaturan" }).click();
  await expect(page.getByText("Pengaturan tersimpan")).toBeVisible();
  await expect(page.locator(".sidebar").getByRole("link", { name: "Stasiun" })).toHaveCount(0);
  await go(page, "Kasir");
  await openShift(page);
  await addItem(page, "Es teh manis");
  await expect(cart(page).getByRole("button", { name: /Ke stasiun/ })).toHaveCount(0);
  await expect(cart(page).getByText(/Stok berkurang saat pesanan dibayar/)).toBeVisible();
  await cart(page)
    .getByRole("button", { name: /^Bayar Rp/ })
    .click();
  const pay = page.getByRole("dialog", { name: "Terima pembayaran" });
  await pay.getByRole("button", { name: /Catat pembayaran/ }).click();
  await expect(page.getByRole("dialog", { name: "Pembayaran tercatat" })).toBeVisible();
  await page.keyboard.press("Escape");
  // The menu follows the role, not the device: the owner on the till still has the back office.
  await expect(page.locator(".sidebar").getByRole("link", { name: "Hari ini" })).toHaveCount(1);
  await go(page, "Stok");
  await expect(balance(page, "Teh (porsi)")).toHaveText("49");
  await page
    .locator(".stock-row")
    .filter({ hasText: "Teh (porsi)" })
    .getByRole("button", { name: "Catat stok" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Teh (porsi)" });
  await expect(dialog.getByRole("combobox", { name: /^Jenis pencatatan/ })).toContainText("Kiriman");
  await page.keyboard.press("Escape");
  await go(page, "Hitung stok");
  await expect(page.getByRole("heading", { name: "Hitung stok", level: 1 })).toBeVisible();
});
test("the cashier has a Stock tab: low and sold-out menu, waste, batches and counts", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Coba sebagai" }).click();
  await page.getByRole("option", { name: "Kasir" }).click();
  await page.getByRole("button", { name: "Jelajahi demo lokal" }).click();
  const nav = page.locator(".sidebar");
  // The till's rail: Sif, Kasir, Pesanan, Stok; prep and counts open from the Stok page.
  for (const name of ["Sif", "Kasir", "Pesanan", "Stok"])
    await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  await go(page, "Stok");
  for (const name of ["Produksi", "Hitung stok"])
    await expect(page.locator("main").getByRole("link", { name })).toBeVisible();
  for (const name of ["Laporan", "Penjualan", "Pembelian", "Hari ini"])
    await expect(nav.getByRole("link", { name, exact: true })).toHaveCount(0);
  await go(page, "Stok");
  await page
    .locator(".stock-row")
    .filter({ hasText: "Telur" })
    .first()
    .getByRole("button", { name: "Catat stok" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Jumlah", { exact: true }).fill("1");
  await dialog.getByRole("button", { name: "Jatuh" }).click();
  await expect(dialog.getByRole("button", { name: "Jatuh" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Simpan pergerakan" }).click();
  await expect(page.getByText("Pergerakan stok tersimpan")).toBeVisible();
  // Figma C8: prep is recorded from Stok; a short batch puts the real yield in (50 demo portions + 18).
  await page.getByRole("button", { name: "Catat prep" }).click();
  const prep = page.getByRole("dialog", { name: "Catat prep" });
  await prep.getByRole("radio", { name: "Sambal (porsi)" }).check();
  await prep.getByRole("radio", { name: "18 porsi" }).check();
  await prep.getByRole("button", { name: "Tambah 18 porsi ke stok" }).click();
  await expect(page.getByText("Batch tercatat; stok diperbarui")).toBeVisible();
  await expect(balance(page, "Sambal (porsi)")).toHaveText("68");
});

test("the owner uploads the store logo; it shows in the sidebar and on the receipt", async ({ page }) => {
  // A 1x1 PNG: the device shrinks it to WebP and keeps it for offline receipts.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  await demo(page);
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Restoran" }).click();
  await page
    .locator(".logo-field input[type=file]")
    .setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("Logo tersimpan")).toBeVisible();
  await expect(page.locator(".restaurant-icon img")).toHaveAttribute("src", /^data:image\/(webp|jpeg);base64,/);
  await go(page, "Kasir");
  await openShift(page);
  await addItem(page, "Es teh manis");
  await sell(page);
  await expect(page.getByRole("dialog", { name: "Pembayaran tercatat" }).locator(".receipt-logo")).toBeVisible();
});
test("the line under the store name is the owner’s own, and can stay empty", async ({ page }) => {
  await demo(page);
  const line = page.locator(".restaurant-switch small");
  await expect(line).toHaveCount(0);
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Restoran" }).click();
  await page.getByLabel(/Keterangan di bawah nama/).fill("Kopi & makan siang, lantai 2");
  await page.getByRole("button", { name: "Simpan pengaturan" }).click();
  await expect(line).toHaveText("Kopi & makan siang, lantai 2");
  await page.getByLabel(/Keterangan di bawah nama/).fill("");
  await page.getByRole("button", { name: "Simpan pengaturan" }).click();
  await expect(line).toHaveCount(0);
});
test("a locked till stays locked through a reload", async ({ page }) => {
  await demo(page);
  // A staff device (not the demo) with a PIN on it, locked after its idle minutes.
  await page.evaluate(() => {
    const u = JSON.parse(localStorage.getItem("meja-identity")!);
    const me = { ...u, demo: false };
    localStorage.setItem("meja-identity", JSON.stringify(me));
    localStorage.setItem("takar-pin-hash", "x");
    localStorage.setItem("takar-locked", me.id);
  });
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Layar terkunci" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Layar terkunci" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Layar terkunci" }).getByRole("button", { name: "Buka" })).toHaveCount(
    0,
  );
});
