import type { Page } from "@playwright/test";
import { test, expect, demo, go } from "./meja";

// The app is always Takar: no "Nama aplikasi" field, the sidebar says takar, and saving settings keeps appName "Takar".
const settings = (page: Page, patch?: Record<string, unknown>) =>
  page.evaluate(async (patch) => {
    const name = (await indexedDB.databases()).map((d) => d.name!).find((n) => n.startsWith("meja-demo-"))!;
    const db: IDBDatabase = await new Promise((ok, no) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    const row = await new Promise<Record<string, unknown>>((ok, no) => {
      const q = db.transaction("settings").objectStore("settings").get("settings");
      q.onsuccess = () => ok(q.result);
      q.onerror = () => no(q.error);
    });
    if (patch)
      await new Promise<void>((ok, no) => {
        const tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put({ ...row, ...patch });
        tx.oncomplete = () => ok();
        tx.onerror = () => no(tx.error);
      });
    db.close();
    return row;
  }, patch);

test("the app name is always Takar and only the restaurant name can be edited", async ({ page }) => {
  await demo(page);
  await settings(page, { appName: "Warung Lama" });
  await page.reload();
  await expect(page.locator(".sidebar .brand")).toContainText("takar");
  await expect(page.locator(".sidebar .brand")).not.toContainText("warung");
  await go(page, "Lainnya");
  await page.getByRole("button", { name: "Restoran" }).click();
  await expect(page.getByRole("textbox", { name: "Nama restoran", exact: true })).toBeVisible();
  await expect(page.getByLabel("Nama aplikasi")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Nama restoran", exact: true }).fill("Ziggy Baru");
  await page.getByRole("button", { name: "Simpan pengaturan" }).click();
  await expect(page.getByText("Pengaturan tersimpan")).toBeVisible();
  const saved = await settings(page);
  expect([saved.appName, saved.name]).toEqual(["Takar", "Ziggy Baru"]);
});
