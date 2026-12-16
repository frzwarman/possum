import type { Line, Order, Station } from "../domain/types";
import { rupiah } from "../domain/calculate";
import { stampLines, type Attached } from "../domain/stamps";
export interface PrinterAdapter {
  name: string;
  requestPrint: () => Promise<void>;
}
export const browserPrinter: PrinterAdapter = {
  name: "Browser / system print",
  async requestPrint() {
    window.print();
  },
};
export function receiptText(o: Order, reprint = false, member?: Attached) {
  return [
    o.settings.name,
    o.settings.address,
    reprint ? "SALINAN STRUK" : "STRUK PEMBAYARAN",
    ...(o.no !== undefined ? [`No. ${String(o.no).padStart(3, "0")}`] : []),
    o.receiptId,
    new Date(o.createdAt).toLocaleString("id-ID", { timeZone: o.settings.timezone }),
    `Kasir: ${o.cashier}`,
    o.label,
    o.mode === "dinein"
      ? "Makan di sini"
      : o.mode === "takeaway"
        ? "Bungkus"
        : `COMPLIMENT · ${o.compliment?.kind === "family" ? "keluarga pemilik" : "staff meal"} · ${o.compliment?.who ?? ""}`,
    "",
    ...o.lines
      .filter((l) => !l.cancelled)
      .map(
        (l) =>
          `${l.qty}× ${l.name}${l.modifiers.length ? " + " + l.modifiers.map((m) => m.name).join(", ") : ""}  ${rupiah((l.price + l.modifiers.reduce((n, m) => n + m.price, 0)) * l.qty)}`,
      ),
    "",
    `Subtotal: ${rupiah(o.totals.subtotal)}`,
    `Diskon: ${rupiah(o.totals.discount)}`,
    `Layanan: ${rupiah(o.totals.service)}`,
    `Pajak: ${rupiah(o.totals.tax)}`,
    `TOTAL: ${rupiah(o.totals.total)}`,
    `Pembayaran: ${o.payment ? (o.payment.method === "none" ? "TANPA PEMBAYARAN" : o.payment.method.toUpperCase()) + (o.payment.edc ? ` EDC ${o.payment.edc}` : "") : "BELUM DIBAYAR"}`,
    o.payment?.method === "cash"
      ? `Diterima: ${rupiah(o.payment.tendered)}\nKembalian: ${rupiah(o.payment.tendered - o.totals.total)}`
      : o.payment?.approvalCode
        ? `Kode approval: ${o.payment.approvalCode}`
        : o.payment?.edc || o.payment?.method === "none"
          ? ""
          : "Pembayaran diverifikasi manual",
    o.status === "refunded" ? "DANA DIKEMBALIKAN" : "",
    ...(stampLines(member).length ? ["", ...stampLines(member)] : []),
    "",
    o.settings.footer,
  ]
    .filter(Boolean)
    .join("\n");
}

// Direct printing (no preview): the receipt as ESC/POS bytes handed to the RawBT app, which owns the Bluetooth link to
// the printer. Chosen per tablet in Settings; the system print dialog stays the default and the fallback.
export type PrintMode = "system" | "rawbt" | "rawbt-text";
export const printMode = (): PrintMode => {
  try {
    const v = localStorage.getItem("takar-print-mode");
    return v === "rawbt" || v === "rawbt-text" ? v : "system";
  } catch {
    return "system";
  }
};
export const setPrintMode = (m: PrintMode) => {
  try {
    localStorage.setItem("takar-print-mode", m);
  } catch {
    /* private mode */
  }
};
// Thermal printers speak a code page, not UTF-8: keep to printable ASCII.
const ascii = (s: string) =>
  s
    .replace(/×/g, "x")
    .replace(/[·–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?");
const wrap = (s: string, n: number) => {
  const out: string[] = [];
  let cur = "";
  for (const w of s.split(" "))
    for (const p of w.match(new RegExp(`.{1,${n}}`, "g")) ?? []) {
      if (cur && cur.length + 1 + p.length > n) {
        out.push(cur);
        cur = p;
      } else cur = cur ? cur + " " + p : p;
    }
  return [...out, cur];
};
// "2x Nasi goreng  Rp50.000" and "Subtotal: Rp50.000" become a left label and a right-aligned amount.
export const layout = (text: string, cols: number) =>
  text.split("\n").flatMap((raw) => {
    const l = ascii(raw),
      m = l.match(/^(.*?)(?:: | {2})(-?Rp\S*)$/);
    if (!m) return wrap(l, cols);
    const lines = wrap(m[1], cols),
      last = lines[lines.length - 1];
    if (last.length + 1 + m[2].length <= cols) lines[lines.length - 1] = last.padEnd(cols - m[2].length) + m[2];
    else lines.push(m[2].padStart(cols));
    return lines;
  });
export function escpos(text: string, width: number) {
  const ESC = 27,
    GS = 29,
    out = [ESC, 64]; // ESC @ resets the printer
  layout(text, width >= 80 ? 48 : 32).forEach((l, i) => {
    const head = i === 0,
      strong = head || /^TOTAL /.test(l);
    if (head) out.push(ESC, 97, 1, GS, 33, 1); // centred, double height
    if (strong) out.push(ESC, 69, 1);
    for (const c of l) out.push(c.charCodeAt(0));
    out.push(10);
    if (strong) out.push(ESC, 69, 0);
    if (head) out.push(ESC, 97, 0, GS, 33, 0);
  });
  out.push(ESC, 100, 4, GS, 86, 66, 0); // feed 4 lines, then cut (printers without a cutter ignore it)
  return new Uint8Array(out);
}
// ponytail: RawBT's link format as known before rawbt.ru went unreachable (2026-12-01); confirm on the tablet.
// Chunked: spreading a whole receipt image into fromCharCode overflows the call stack.
export const rawbtUrl = (bytes: Uint8Array) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `intent:base64,${btoa(bin)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
};
// A bitmap as ESC/POS raster (GS v 0), centred, in bands of 256 rows (one tall image trips some printers), then feed and cut.
export function rasterEscpos(img: { w: number; h: number; bits: Uint8Array }) {
  const bytes = img.w >> 3,
    out: number[] = [27, 64, 27, 97, 1];
  for (let y = 0; y < img.h; y += 256) {
    const rows = Math.min(256, img.h - y);
    out.push(29, 118, 48, 0, bytes & 255, bytes >> 8, rows & 255, rows >> 8);
    for (const b of img.bits.subarray(y * bytes, (y + rows) * bytes)) out.push(b);
  }
  out.push(27, 100, 4, 29, 86, 66, 0);
  return new Uint8Array(out);
}
export const printRaster = (img: { w: number; h: number; bits: Uint8Array }) => {
  location.href = rawbtUrl(rasterEscpos(img));
};
export async function printText(text: string, width: number) {
  if (printMode() !== "system") location.href = rawbtUrl(escpos(text, width));
  else await browserPrinter.requestPrint();
}
// Kitchen and bar ticket as text, matching the on-screen ticket in Receipt.tsx.
export function kitchenText(o: Order, lines: Line[], fresh: Set<string>, copy: boolean, station?: Station) {
  return [
    `${o.status === "void" ? "PEMBATALAN" : station === "bar" ? "BAR" : "DAPUR"}${copy ? " - SALINAN" : ""}`,
    o.label || o.receiptId.slice(-8),
    `${o.mode === "dinein" ? "Makan di sini" : o.mode === "takeaway" ? "Bungkus" : "Compliment"} - ${new Date(o.updatedAt).toLocaleTimeString("id-ID", { timeZone: o.settings.timezone })}`,
    "",
    ...lines.flatMap((l) => [
      `${l.qty}x ${l.name}${fresh.has(l.id) ? " [BARU]" : ""}`,
      ...(l.modifiers.length ? ["+ " + l.modifiers.map((m) => m.name).join(", ")] : []),
      ...(l.note ? ["! " + l.note] : []),
    ]),
    ...(o.voidReason ? ["", `Alasan: ${o.voidReason}`] : []),
    "",
    "Jangan siapkan salinan dua kali.",
  ].join("\n");
}
