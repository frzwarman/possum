import { test, expect, signIn } from "./stack";
// A cashier on a device that is not the main till sees the real open-shift screen, with its button off, not a "Tutup sif" page.
test("an unpaired device shows the open-shift screen with Buka sif disabled; tes cetak goes to Tim & perangkat and Kembali returns", async ({
  page,
  stack,
}) => {
  await signIn(page, stack.users.cashier);
  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: /^Selamat/ })).toBeVisible();
  await expect(page.getByText("Pembayaran hari ini")).toBeVisible();
  await expect(page.getByRole("button", { name: "Buka sif sekarang" })).toBeDisabled();
  await expect(page.getByText("Sif hanya bisa dibuka di perangkat kasir utama.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tutup sif" })).toHaveCount(0);
  await page.getByRole("link", { name: "tes cetak" }).click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole("heading", { name: "Tim & perangkat" })).toBeVisible();
  await page.getByRole("button", { name: "Kembali" }).click();
  await expect(page).toHaveURL(/\/reports$/);
  await expect(page.getByRole("button", { name: "Buka sif sekarang" })).toBeDisabled();
});
