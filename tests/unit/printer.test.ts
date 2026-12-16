import { describe, expect, it, vi } from "vitest";
import { browserPrinter, escpos, kitchenText, layout, rawbtUrl, receiptText } from "../../src/lib/printer";
import { rupiah, totals } from "../../src/domain/calculate";
import { defaultSettings, sampleMenu } from "../../src/domain/sample";
import type { Line, Order } from "../../src/domain/types";

const at = "2026-03-15T05:20:00.000Z";
const item = (id: string) => sampleMenu.find((m) => m.id === id)!;
const line = (id: string, p: Partial<Line> = {}): Line => {
  const m = item(id);
  return {
    id: "l-" + id,
    itemId: m.id,
    name: m.name,
    price: m.price,
    qty: 1,
    modifiers: [],
    note: "",
    recipe: m.recipe,
    catalogVersion: m.version,
    prepared: true,
    cancelled: false,
    ...p,
  };
};
const order = (lines: Line[], p: Partial<Order> = {}, discount = 0): Order => ({
  id: "o1",
  restaurantId: "r1",
  shiftId: "s1",
  actor: "u1",
  cashier: "Ani",
  revision: 2,
  receiptId: "MJ-260315-0007",
  label: "Meja 4",
  mode: "dinein",
  lines,
  status: "paid",
  prep: "ready",
  discount,
  discountReason: discount ? "Promo" : "",
  settings: defaultSettings,
  totals: totals(lines, discount, defaultSettings),
  createdAt: at,
  updatedAt: at,
  ...p,
});
const cash = (o: Order, tendered: number): Order => ({
  ...o,
  payment: { method: "cash", tendered, change: tendered - o.totals.total, verified: true, at },
});

describe("receiptText()", () => {
  it("names the restaurant, the receipt id, the cashier and every line item", () => {
    const o = order([line("nasi-goreng", { qty: 2 }), line("es-teh")]);
    const text = receiptText(o);
    expect(text).toContain(defaultSettings.name);
    expect(text).toContain(defaultSettings.address);
    expect(text).toContain("MJ-260315-0007");
    expect(text).toContain("Kasir: Ani");
    expect(text).toContain("Meja 4");
    expect(text).toContain("Makan di sini");
    expect(text).toContain(`2× ${item("nasi-goreng").name}  ${rupiah(50_000)}`);
    expect(text).toContain(`1× ${item("es-teh").name}  ${rupiah(6_000)}`);
    expect(text).toContain(defaultSettings.footer);
  });
  it("prices a modifier into its own line total", () => {
    const mod = item("nasi-goreng").modifiers[0];
    const text = receiptText(order([line("nasi-goreng", { qty: 2, modifiers: [mod] })]));
    expect(text).toContain(`2× ${item("nasi-goreng").name} + ${mod.name}  ${rupiah((25_000 + mod.price) * 2)}`);
  });
  it("shows the total and, for cash, the amount tendered and the change", () => {
    const o = cash(order([line("ayam-bakar")]), 50_000);
    const text = receiptText(o);
    expect(o.totals.total).toBe(32_000);
    expect(text).toContain(`TOTAL: ${rupiah(32_000)}`);
    expect(text).toContain("Pembayaran: CASH");
    expect(text).toContain(`Diterima: ${rupiah(50_000)}`);
    expect(text).toContain(`Kembalian: ${rupiah(18_000)}`);
  });
  it("says a QRIS payment was verified by hand — the app never confirms it electronically", () => {
    const qris = order([line("ayam-bakar")], {
      payment: { method: "qris", tendered: 0, change: 0, verified: true, at },
    });
    const text = receiptText(qris);
    expect(text).toContain("Pembayaran: QRIS");
    expect(text).toContain("Pembayaran diverifikasi manual");
    expect(text).not.toContain("Diterima:");
    expect(text).not.toContain("Kembalian:");
    // Same wording for card, and for an unpaid order, so no non-cash slip reads as settled.
    expect(
      receiptText(
        order([line("ayam-bakar")], { payment: { method: "card", tendered: 0, change: 0, verified: true, at } }),
      ),
    ).toContain("Pembayaran diverifikasi manual");
    const unpaid = receiptText(order([line("ayam-bakar")], { status: "open" }));
    expect(unpaid).toContain("Pembayaran: BELUM DIBAYAR");
    expect(unpaid).toContain("Pembayaran diverifikasi manual");
  });
  it("marks a reprint as a copy and an original as the real receipt", () => {
    const o = cash(order([line("es-teh")]), 10_000);
    expect(receiptText(o, true)).toContain("SALINAN STRUK");
    expect(receiptText(o, true)).not.toContain("STRUK PEMBAYARAN");
    expect(receiptText(o, false)).toContain("STRUK PEMBAYARAN");
    expect(receiptText(o, false)).not.toContain("SALINAN");
    expect(receiptText(o)).toBe(receiptText(o, false)); // reprint defaults to false
  });
  it("prints the discount that was actually given", () => {
    const o = order([line("nasi-goreng", { qty: 2 })], {}, 10_000);
    expect(o.totals).toMatchObject({ subtotal: 50_000, discount: 10_000, total: 40_000 });
    expect(receiptText(o)).toContain(`Diskon: ${rupiah(10_000)}`);
    // NOTE: the line is unconditional — an undiscounted receipt still prints "Diskon: Rp 0",
    // as do Layanan and Pajak at the default 0 bps. Cosmetic, not a money error; left as-is.
    expect(receiptText(order([line("nasi-goreng")]))).toContain(`Diskon: ${rupiah(0)}`);
  });
  it("leaves cancelled lines off the paper and out of the totals", () => {
    const o = order([line("nasi-goreng"), line("mie-goreng", { cancelled: true })]);
    const text = receiptText(o);
    expect(text).toContain(item("nasi-goreng").name);
    expect(text).not.toContain(item("mie-goreng").name);
    expect(o.totals.subtotal).toBe(25_000);
  });
  it("flags a refunded order on the copy the customer keeps", () => {
    expect(receiptText(cash(order([line("es-teh")], { status: "refunded" }), 6_000), true)).toContain(
      "DANA DIKEMBALIKAN",
    );
    expect(receiptText(cash(order([line("es-teh")]), 6_000))).not.toContain("DANA DIKEMBALIKAN");
  });
  it("labels a takeaway order differently from dine-in", () => {
    expect(receiptText(order([line("es-teh")], { mode: "takeaway" }))).toContain("Bungkus");
  });
  it("emits one unwrapped line per item; settings.printableWidth is enforced by the print CSS, not here", () => {
    // Receipt.tsx passes printableWidth to --printable-width (millimetres, not characters).
    // If receiptText ever starts wrapping, this must be reconciled with that stylesheet.
    const long = "X".repeat(200);
    const text = receiptText(order([line("nasi-goreng", { name: long })]));
    expect(defaultSettings.printableWidth).toBe(72);
    expect(text.split("\n").filter((l) => l.includes(long))).toHaveLength(1);
  });
  it("drops empty fields rather than printing blank labelled lines", () => {
    expect(receiptText(order([line("es-teh")], { label: "" }))).not.toMatch(/^\s*$\n^\s*$/m);
    expect(defaultSettings.phone).toBe(""); // an unset phone must not leave a stray blank line
  });
});

describe("browserPrinter adapter", () => {
  it("satisfies the PrinterAdapter shape a native Android adapter would also implement", () => {
    expect(typeof browserPrinter.name).toBe("string");
    expect(browserPrinter.name.length).toBeGreaterThan(0);
    expect(typeof browserPrinter.requestPrint).toBe("function");
    expect(browserPrinter.requestPrint.length).toBe(0);
  });
  it("delegates to the browser print dialog and resolves — requesting is not proof of paper", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print); // jsdom has no real print dialog
    await expect(browserPrinter.requestPrint()).resolves.toBeUndefined();
    expect(print).toHaveBeenCalledOnce();
  });
});

describe("direct printing (ESC/POS for RawBT)", () => {
  const o = cash(order([line("nasi-goreng", { qty: 2, name: "Nasi goreng spesial dengan telur mata sapi" })]), 100_000);
  it("fits every line to the paper and right-aligns amounts", () => {
    for (const [w, cols] of [
      [58, 32],
      [80, 48],
    ] as const) {
      const lines = layout(receiptText(o), cols);
      expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(cols);
      const total = lines.find((l) => l.startsWith("TOTAL"))!;
      expect(total).toHaveLength(cols);
      expect(total.endsWith(rupiah(o.totals.total))).toBe(true);
      expect(lines.join("\n")).toMatch(/^2x Nasi goreng/m); // × becomes x
      expect(escpos(receiptText(o), w).every((b) => b < 128)).toBe(true); // ASCII and control codes only
    }
  });
  it("resets first and cuts last", () => {
    const b = [...escpos("Toko\nTOTAL Rp1", 58)];
    expect(b.slice(0, 2)).toEqual([27, 64]);
    expect(b.slice(-4)).toEqual([29, 86, 66, 0]);
  });
  it("wraps the RawBT link around base64 of the bytes", () => {
    const url = rawbtUrl(escpos("Tes", 58));
    expect(url).toMatch(/^intent:base64,[A-Za-z0-9+/=]+#Intent;scheme=rawbt;package=ru\.a402d\.rawbtprinter;end;$/);
    expect([...atob(url.slice(14, url.indexOf("#")))].map((c) => c.charCodeAt(0))).toEqual([...escpos("Tes", 58)]);
  });
  it("marks new kitchen lines and copies", () => {
    const t = kitchenText(o, o.lines, new Set([o.lines[0].id]), true, "kitchen");
    expect(t.split("\n")[0]).toBe("DAPUR - SALINAN");
    expect(t).toContain("[BARU]");
  });
});

describe("receipt as a bitmap", () => {
  it("thresholds to bits, most significant bit first", async () => {
    const { toBits } = await import("../../src/features/orders/receipt-image");
    const px = (v: number) => [v, v, v, 255];
    const r = toBits({
      width: 8,
      height: 1,
      data: [...px(0), ...px(255), ...px(255), ...px(255), ...px(255), ...px(255), ...px(255), ...px(0)],
    });
    expect([r.w, r.h, r.bits[0]]).toEqual([8, 1, 0b10000001]);
  });
  it("raster bands of 256 rows with a cut at the end", async () => {
    const { rasterEscpos, rawbtUrl } = await import("../../src/lib/printer");
    const out = rasterEscpos({ w: 16, h: 300, bits: new Uint8Array(2 * 300) });
    expect(Array.from(out.slice(0, 13))).toEqual([27, 64, 27, 97, 1, 29, 118, 48, 0, 2, 0, 0, 1]);
    expect(Array.from(out.slice(-7))).toEqual([27, 100, 4, 29, 86, 66, 0]);
    expect(out.length).toBe(5 + 8 + 512 + 8 + 88 + 7);
    expect(rawbtUrl(new Uint8Array(60000)).startsWith("intent:base64,")).toBe(true);
  });
});

describe("receipt with stamps", () => {
  const member = {
    memberId: "m1",
    name: "Budi",
    phone: "6281234567890",
    claimed: false,
    code: "abc",
    redeemed: true,
    cards: [{ id: "c1", name: "Coffee lovers", needed: 8, reward: "Kopi gratis", stamps: 8 }],
  };
  it("prints each card's stamps and the reward that was used", () => {
    const text = receiptText(order([line("nasi")]), false, member);
    expect(text).toContain("Coffee lovers: 8 dari 8 stamp · hadiah siap: Kopi gratis");
    expect(text).toContain("Hadiah stamp dipakai");
  });
  it("prints nothing about stamps without a member", () => {
    expect(receiptText(order([line("nasi")]))).not.toContain("stamp");
  });
  it("makes a QR grid with finder squares in the corners", async () => {
    const { qrModules } = await import("../../src/lib/qr");
    const q = qrModules("https://x.test/kartu?c=abc");
    expect(q.size).toBeGreaterThanOrEqual(21);
    expect([q.on(0, 0), q.on(6, 0), q.on(0, 6), q.on(3, 3)]).toEqual([true, true, true, true]);
  });
});
