import { test, expect } from "./meja";
// "tes cetak" on the open-shift screen opens Tim & perangkat straight away; Kembali (chevron, top right) returns to the open-shift screen.
async function demoCashier(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByRole("combobox", { name: "Coba sebagai" }).click();
  await page.getByRole("option", { name: "Kasir" }).click();
  await page.getByRole("button", { name: "Jelajahi demo lokal" }).click();
  await expect(page.getByRole("button", { name: "Buka sif sekarang" })).toBeVisible();
}

test("tes cetak opens Tim & perangkat and Kembali comes back to the open-shift screen", async ({ page }) => {
  await demoCashier(page);
  await expect(page.getByRole("button", { name: "Buka sif sekarang" })).toBeEnabled();
  await page.getByRole("link", { name: "tes cetak" }).click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole("heading", { name: "Tim & perangkat" })).toBeVisible();
  const back = page.getByRole("button", { name: "Kembali" });
  await expect(back).toBeVisible();
  // top right of the heading row
  const [b, h] = await Promise.all([
    back.boundingBox(),
    page.getByRole("heading", { name: "Tim & perangkat" }).boundingBox(),
  ]);
  expect(b!.x).toBeGreaterThan(h!.x + 300);
  expect(b!.y).toBeLessThan(h!.y + 120);
  await back.click();
  await expect(page.getByRole("button", { name: "Buka sif sekarang" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Selamat/ })).toBeVisible();
  // Tim & perangkat opened any other way carries no Kembali.
  await page.goto("/team");
  await expect(page.getByRole("button", { name: "Kembali" })).toHaveCount(0);
});
