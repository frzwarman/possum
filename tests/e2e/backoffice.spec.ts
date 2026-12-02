import { test, expect, demo, go, openShift, addItem, sell, balance, cart } from "./meja";
import type { Page } from "@playwright/test";
const choose = async (page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) => {
  // A combobox is named by its label plus the chosen value, so match the label at the start only.
  await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).click();
  await page.getByRole("option", { name: option }).click();
};

// The bahan search: type the name, then pick it from the list.
const pickBahan = async (page: Page, scope: ReturnType<Page["getByRole"]>, label: string, name: string) => {
  await scope.getByRole("combobox", { name: new RegExp(`^${label}`) }).fill(name);
  await page
    .getByRole("option", { name: new RegExp(`^${name}`) })
    .first()
    .click();
};

test("a PO to a saved supplier arrives in two deliveries, is paid in parts, and goes out by WhatsApp", async ({
  page,
}) => {
  await demo(page);
  await go(page, "Pembelian");
  await page.getByRole("button", { name: "Pemasok" }).click();
  await expect(page.getByRole("button", { name: /^Pemasok/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Tambah pemasok" }).click();
  const supplier = page.getByRole("dialog", { name: "Pemasok" });
  await supplier.getByLabel("Nama pemasok").fill("CV Beras Makmur");
  await supplier.getByLabel(/Nomor WhatsApp/).fill("0812-3456-7890");
  await supplier.getByRole("button", { name: "Simpan pemasok" }).click();
  await expect(page.locator(".admin-row").filter({ hasText: "CV Beras Makmur" })).toContainText("0812-3456-7890");
  await page.getByRole("button", { name: "Menunggu kiriman" }).click();
  await page.getByRole("button", { name: "Buat PO" }).click();
  const po = page.getByRole("dialog", { name: "PO baru" });
  await po.getByLabel("Pemasok").fill("CV Beras Makmur");
  await choose(page, po, "Bahan", "Beras (g)");
  await po.getByLabel("Jumlah").fill("10");
  await choose(page, po, "Satuan", "kg (1.000 g)");
  await po.getByLabel("Harga total baris").fill("150000");
  await po.getByRole("button", { name: "Tambah ke PO" }).click();
  await po.getByRole("button", { name: "Simpan PO" }).click();
  const card = page.locator(".order-card").filter({ hasText: "CV Beras Makmur" });
  await expect(card).toContainText("Dipesan");
  await card.getByRole("button", { name: /Cetak atau kirim/ }).click();
  const doc = page.getByRole("dialog", { name: /^PO-/ });
  await expect(doc.locator("#print-area")).toContainText("PURCHASE ORDER");
  await expect(doc.getByRole("link", { name: "Kirim WhatsApp" })).toHaveAttribute(
    "href",
    /^https:\/\/wa\.me\/6281234567890\?text=PURCHASE%20ORDER/,
  );
  await page.keyboard.press("Escape");
  // First delivery: 6 of the 10 kg, paid now outside the drawer. The receive screen (Figma M5) takes it in kg and
  // prices the line pro rata from the PO.
  await card.getByRole("button", { name: "Terima kiriman" }).click();
  let receive = page.getByRole("region", { name: /^Terima kiriman/ });
  await receive.getByLabel("Beras (kg)").fill("6");
  await expect(receive.locator("tbody")).toContainText("Rp90.000");
  await receive.getByRole("button", { name: "Konfirmasi dan masukkan ke stok" }).click();
  await expect(page.getByText("Kiriman diterima dan masuk stok")).toBeVisible();
  await expect(card).toContainText("Sebagian diterima");
  await expect(card).toContainText("Beras 6.000/10.000 g");
  // Second delivery: the rest, on credit; it completes the PO.
  await card.getByRole("button", { name: "Terima kiriman" }).click();
  receive = page.getByRole("region", { name: /^Terima kiriman/ });
  await expect(receive.getByLabel("Beras (kg)")).toHaveValue("4");
  await choose(page, receive, "Pembayaran kiriman ini", "Belum dibayar (tempo)");
  await receive.getByRole("button", { name: "Konfirmasi dan masukkan ke stok" }).click();
  await page.getByRole("button", { name: "Belum dibayar" }).click();
  await expect(card).toContainText("Selesai · belum lunas");
  await expect(card).toContainText("sisa Rp60.000");
  await card.getByRole("button", { name: "Bayar" }).click();
  const pay = page.getByRole("dialog", { name: "Bayar pemasok" });
  await pay.getByLabel("Jumlah dibayar").fill("40000");
  await pay.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(card).toContainText("sisa Rp20.000");
  await go(page, "Stok");
  await expect(balance(page, "Beras")).toHaveText("20.000"); // 10 kg demo stock + 6 + 4 kg
});

test("a catering order takes a down payment, is delivered from stock, and is settled", async ({ page }) => {
  await demo(page);
  await go(page, "Katering");
  await page.getByRole("button", { name: "Pesanan baru" }).click();
  const so = page.getByRole("dialog", { name: "Pesanan katering baru" });
  await so.getByLabel("Pelanggan / perusahaan").fill("PT Maju Jaya");
  await so.getByLabel(/Nomor WhatsApp/).fill("0811 2222 3333");
  await so.getByLabel("Alamat kirim").fill("Jl. Asia Afrika 8");
  await choose(page, so, "Menu", "Nasi goreng kampung · Rp25.000");
  await so.getByLabel("Jumlah porsi").fill("40");
  await so.getByLabel("Harga per porsi").fill("20000");
  await so.getByRole("button", { name: "Tambah menu" }).click();
  await so.getByLabel("Uang muka (DP)").fill("300000");
  await expect(so.locator(".bill-total")).toContainText("Rp800.000");
  await so.getByRole("button", { name: "Simpan pesanan" }).click();
  await expect(page.getByText("Pesanan dan DP tersimpan")).toBeVisible();
  const card = page.locator(".order-card").filter({ hasText: "PT Maju Jaya" });
  await expect(card).toContainText("Dibayar Rp300.000 · sisa Rp500.000");
  await card.getByRole("button", { name: /Cetak atau kirim/ }).click();
  await expect(
    page.getByRole("dialog", { name: /^SO-/ }).getByRole("link", { name: "Kirim WhatsApp" }),
  ).toHaveAttribute("href", /wa\.me\/6281122223333\?text=PESANAN/);
  await page.keyboard.press("Escape");
  await card.getByRole("button", { name: "Tandai terkirim" }).click();
  await page.getByRole("button", { name: "Konfirmasi pengiriman" }).click();
  await expect(page.getByText("Pesanan terkirim; stok diperbarui")).toBeVisible();
  await page.getByRole("button", { name: "Belum lunas" }).click();
  await expect(page.getByRole("button", { name: "Belum lunas" })).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: "Terima pembayaran" }).click();
  await page
    .getByRole("dialog", { name: "Terima pembayaran" })
    .getByRole("button", { name: "Simpan pembayaran" })
    .click();
  await page.getByRole("button", { name: "Semua" }).click();
  await expect(card).toContainText("Terkirim · lunas");
  await go(page, "Stok");
  await expect(balance(page, "Beras")).toHaveText("6.000"); // 10 kg − 40 portions × 100 g
});

test("a transfer from another outlet is booked in, and one sent out can be called back", async ({ page }) => {
  await demo(page);
  await go(page, "Transfer");
  const incoming = page.locator(".order-card").filter({ hasText: "Dari Cabang Dago (demo)" });
  await incoming.getByRole("button", { name: "Terima transfer" }).click();
  const receive = page.getByRole("dialog", { name: "Terima transfer" });
  await receive.getByLabel("Diterima (pcs)").fill("28"); // two eggs broke on the way
  await receive.getByRole("button", { name: "Konfirmasi penerimaan" }).click();
  await expect(page.getByText("Transfer diterima dan masuk stok")).toBeVisible();
  await page.getByRole("button", { name: "Kirim transfer" }).click();
  const send = page.getByRole("dialog", { name: "Kirim transfer" });
  await choose(page, send, "Bahan", "Telur (pcs)");
  await send.getByLabel(/Jumlah/).fill("10");
  await send.getByRole("button", { name: "Tambah bahan" }).click();
  await send.getByRole("button", { name: "Kirim sekarang" }).click();
  const outgoing = page.locator(".order-card").filter({ hasText: "Ke Cabang Dago (demo)" });
  await expect(outgoing).toContainText("Dalam perjalanan");
  await go(page, "Stok");
  const eggs = page
    .locator(".stock-row")
    .filter({ has: page.getByRole("heading", { name: "Telur", exact: true }) })
    .locator(".stock-quantity strong");
  await expect(eggs).toHaveText("68"); // 50 + 28 received − 10 sent
  await expect(balance(page, "Beras")).toHaveText("15.000");
  await go(page, "Transfer");
  await page.getByRole("button", { name: "Keluar" }).click();
  await expect(page.getByRole("button", { name: "Keluar" })).toHaveAttribute("aria-pressed", "true");
  await outgoing.getByRole("button", { name: "Batalkan transfer" }).click();
  await page.getByRole("dialog", { name: "Batalkan transfer" }).getByLabel("Alasan wajib").fill("Kurir tidak datang");
  await page
    .getByRole("dialog", { name: "Batalkan transfer" })
    .getByRole("button", { name: "Konfirmasi pembatalan" })
    .click();
  await expect(outgoing).toContainText("Dibatalkan");
  await go(page, "Stok");
  await expect(eggs).toHaveText("78");
});

test("a batch recipe turns raw stock into a ready item through Produksi", async ({ page }) => {
  await demo(page);
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Daftar bahan" }).click();
  await page.getByRole("button", { name: "Tambah bahan" }).click();
  const item = page.getByRole("dialog", { name: "Bahan stok" });
  await item.getByLabel("Nama bahan").fill("Telur balado (porsi)");
  await item.getByLabel(/Dibuat sendiri dari bahan lain/).check();
  await pickBahan(page, item, "Bahan per batch", "Telur");
  await item.getByLabel("Jumlah satuan dasar").fill("10");
  await item.getByRole("button", { name: "Tambah bahan produksi" }).click();
  await item.getByLabel(/Hasil per batch/).fill("10");
  await item.getByRole("button", { name: "Simpan bahan" }).click();
  await expect(page.getByText("Bahan tersimpan")).toBeVisible();
  await go(page, "Produksi");
  const row = page.locator(".stock-row").filter({ hasText: "Telur balado (porsi)" });
  await expect(row).toContainText("1 batch: Telur 10 pcs → 10 pcs");
  await expect(row).toContainText("harga sebagian bahan belum tercatat"); // demo eggs have no purchase price yet
  await row.getByRole("button", { name: "Catat produksi" }).click();
  // Figma C8 "Catat prep": the row's item is picked; "Jumlah lain" opens the batch count and the exact yield.
  const run = page.getByRole("dialog", { name: "Catat prep" });
  await expect(run.getByRole("radio", { name: "Telur balado (porsi)" })).toBeChecked();
  await run.getByRole("radio", { name: "Jumlah lain" }).check();
  await run.getByLabel("Jumlah batch").fill("2");
  await expect(run.getByLabel(/Hasil sebenarnya/)).toHaveValue("20");
  await run.getByLabel(/Hasil sebenarnya/).fill("19"); // one cracked
  await run.getByRole("button", { name: "Tambah 19 porsi ke stok" }).click();
  await expect(page.getByText("Batch tercatat; stok diperbarui")).toBeVisible();
  await expect(row.locator(".stock-quantity strong")).toHaveText("19");
  await expect(page.locator(".history-list")).toContainText("Produksi Telur balado (porsi)");
  await go(page, "Stok");
  const eggs = page.locator(".stock-row").filter({ has: page.getByRole("heading", { name: "Telur", exact: true }) });
  await expect(eggs.locator(".stock-quantity strong")).toHaveText("30"); // 50 demo eggs − 2 batches × 10
  // Once eggs have a purchase price, each batch is costed from it.
  await go(page, "Pembelian");
  await page.getByRole("button", { name: "Buat PO" }).click();
  const po = page.getByRole("dialog", { name: "PO baru" });
  await po.getByLabel("Pemasok").fill("Pasar");
  await choose(page, po, "Bahan", "Telur (pcs)");
  await po.getByLabel("Jumlah").fill("10");
  await po.getByLabel("Harga total baris").fill("20000");
  await po.getByRole("button", { name: "Tambah ke PO" }).click();
  await po.getByRole("button", { name: "Simpan PO" }).click();
  await page
    .locator(".order-card")
    .filter({ hasText: "Pasar" })
    .getByRole("button", { name: "Terima kiriman" })
    .click();
  await page
    .getByRole("region", { name: /^Terima kiriman/ })
    .getByRole("button", { name: "Konfirmasi dan masukkan ke stok" })
    .click();
  await go(page, "Produksi");
  await expect(row).toContainText("Biaya per batch ≈ Rp20.000 · Rp2.000/pcs");
});

test("Penjualan breaks paid sales down by receipt, menu item, day and cashier", async ({ page }) => {
  await demo(page);
  await openShift(page);
  await addItem(page, "Es teh manis");
  await cart(page).getByRole("button", { name: "Tambah Es teh manis" }).click();
  await sell(page);
  await page.keyboard.press("Escape");
  // Pilot rule: the back office opens on the till only once the shift is closed.
  await go(page, "Sif");
  await page.getByRole("button", { name: "Tutup sif" }).click();
  await page
    .getByRole("dialog", { name: "Tutup sif" })
    .getByLabel(/Uang tunai yang dihitung/)
    .fill("212000");
  await page.getByRole("dialog", { name: "Tutup sif" }).getByRole("button", { name: "Konfirmasi tutup sif" }).click();
  await go(page, "Penjualan");
  await expect(page.locator(".metric.featured")).toContainText("Rp12.000");
  await expect(page.locator(".data-table")).toContainText("Pemilik Demo");
  await page.getByRole("button", { name: "Per menu" }).click();
  await expect(page.getByRole("button", { name: "Per menu" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".data-table tr").filter({ hasText: "Es teh manis" })).toContainText(/2 porsi.*Rp12\.000/);
  await page.getByRole("button", { name: "Per kasir" }).click();
  await expect(page.locator(".data-table")).toContainText("1 transaksi");
});
