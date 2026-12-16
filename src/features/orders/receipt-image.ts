import type { Order } from "../../domain/types";
import { orderNo, rupiah } from "../../domain/calculate";
import { lineTotal, modeLabel, payLabel } from "./Receipt";
import { stampLines, type Attached } from "../../domain/stamps";
import { claimUrl, qrModules } from "../../lib/qr";
// The receipt as designed (Receipt.tsx and figma-orders.css), drawn on a canvas and turned into a 1-bit bitmap for a
// thermal printer: the same blocks in the same order, in the app's own font. Printed through RawBT as ESC/POS raster.
// bits: one bit a dot, 1 = black, rows of w/8 bytes, most significant bit first.
export interface Raster {
  w: number;
  h: number;
  bits: Uint8Array;
}
const FONT = '"Plus Jakarta Sans Variable","Plus Jakarta Sans",system-ui,sans-serif';
// Dots across: whole bytes (8 dots to the mm, so a 72 mm print area is 576 dots).
export const dotsFor = (printableMm: number) => Math.max(256, Math.floor(printableMm) * 8);
export async function receiptImage(
  o: Order,
  reprint: boolean,
  logo: string | undefined,
  dots: number,
  member?: Attached,
): Promise<Raster> {
  const s = o.settings,
    u = dots / 360; // 1 unit = 1 CSS px of the on-screen receipt, scaled to the paper
  const font = (w: number, px: number) => `${w} ${px * u}px ${FONT}`;
  await Promise.all([400, 600, 700].map((w) => document.fonts.load(font(w, 14))));
  const H = 9000,
    cv = document.createElement("canvas");
  cv.width = dots;
  cv.height = H;
  const c = cv.getContext("2d", { willReadFrequently: true })!;
  c.fillStyle = "#fff";
  c.fillRect(0, 0, dots, H);
  c.fillStyle = "#000";
  c.strokeStyle = "#000";
  c.textBaseline = "alphabetic";
  const pad = 10 * u,
    L = pad,
    R = dots - pad,
    W = R - L;
  let y = 14 * u,
    photo: [number, number, number, number] | undefined;
  const wrap = (str: string, max: number) => {
    const out: string[] = [];
    let cur = "";
    for (const word of str.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (c.measureText(w).width > max && w.length > 1) {
        let n = w.length - 1;
        while (n > 1 && c.measureText(w.slice(0, n)).width > max) n--;
        if (cur) {
          out.push(cur);
          cur = "";
        }
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      const next = cur ? cur + " " + w : w;
      if (cur && c.measureText(next).width > max) {
        out.push(cur);
        cur = w;
      } else cur = next;
    }
    return cur ? [...out, cur] : out;
  };
  const text = (str: string, x: number, align: CanvasTextAlign, px: number, weight: number) => {
    c.font = font(weight, px);
    c.textAlign = align;
    c.fillText(str, x, y + px * u * 0.8);
  };
  const lines = (
    str: string,
    px: number,
    weight: number,
    align: CanvasTextAlign = "center",
    gap = 0,
    upper = false,
    track = 0,
  ) => {
    c.font = font(weight, px);
    (c as unknown as { letterSpacing: string }).letterSpacing = `${track * u}px`;
    for (const l of wrap(upper ? str.toUpperCase() : str, W)) {
      text(l, align === "center" ? dots / 2 : align === "right" ? R : L, align, px, weight);
      y += px * u * 1.35;
    }
    (c as unknown as { letterSpacing: string }).letterSpacing = "0px";
    y += gap * u;
  };
  const row = (left: string, right: string, px: number, wl: number, wr = wl) => {
    c.font = font(wr, px);
    const rw = c.measureText(right).width,
      gapW = 10 * u;
    c.font = font(wl, px);
    const ls = wrap(left, Math.max(W * 0.3, W - rw - gapW));
    ls.forEach((l, i) => {
      text(l, L, "left", px, wl);
      if (i === 0 && right) {
        c.font = font(wr, px);
        text(right, R, "right", px, wr);
      }
      y += px * u * 1.4;
    });
    if (!ls.length) {
      if (right) {
        text(right, R, "right", px, wr);
      }
      y += px * u * 1.4;
    }
  };
  const small = (str: string) => {
    c.font = font(400, 12);
    for (const l of wrap(str, W)) {
      text(l, L, "left", 12, 400);
      y += 12 * u * 1.35;
    }
  };
  const dash = (gap = 8) => {
    y += gap * u * 0.5;
    c.save();
    c.lineWidth = 1.2 * u;
    c.setLineDash([4 * u, 3 * u]);
    c.beginPath();
    c.moveTo(L, y);
    c.lineTo(R, y);
    c.stroke();
    c.restore();
    y += gap * u * 0.9;
  };
  // Head: logo, name, address, phone.
  if (logo) {
    try {
      const img = new Image();
      img.src = logo;
      await img.decode();
      const h = Math.min(88 * u, img.height * ((W * 0.55) / img.width)),
        w = img.width * (h / img.height);
      if (h > 0 && w > 0) {
        const x = (dots - w) / 2;
        c.drawImage(img, x, y, w, h);
        photo = [Math.floor(x), Math.floor(y), Math.ceil(w), Math.ceil(h)];
        y += h + 14 * u;
      }
    } catch {
      /* no logo: the name stands alone */
    }
  }
  lines(s.name, 19, 700, "center", 2, true, 0.5);
  if (s.address) lines(s.address, 11, 400, "center", 1);
  if (s.phone) lines(`Telp. ${s.phone}`, 11, 400, "center", 1);
  y += 6 * u;
  // Kind lines between dashes: compliment, copy, unpaid, refunded, void.
  const kind = [
    ...(o.mode === "compliment" ? ["Compliment"] : []),
    ...(reprint || o.status !== "paid"
      ? [
          reprint
            ? "Salinan struk"
            : o.status === "refunded"
              ? "Dana dikembalikan"
              : o.status === "void"
                ? "Pesanan dibatalkan"
                : "Belum dibayar",
        ]
      : []),
  ];
  for (const k of kind) {
    dash(4);
    lines(k, 11, 700, "center", 0, true, 1.5);
    dash(4);
  }
  // Pager or table number, boxed.
  if (o.label) {
    const tbl = /^meja/i.test(o.label),
      num = o.label.replace(/^(pager|meja)\s*/i, ""),
      top = y + 4 * u,
      bh = 50 * u;
    c.lineWidth = 1.8 * u;
    c.beginPath();
    if (c.roundRect) c.roundRect(L, top, W, bh, 12 * u);
    else c.rect(L, top, W, bh);
    c.stroke();
    const y0 = y;
    y = top + 8 * u;
    text(tbl ? "Meja Anda" : "Pager Anda", L + 14 * u, "left", 14, 700);
    y += 18 * u;
    text(tbl ? "Diantar ke meja Anda" : "Berbunyi saat pesanan siap", L + 14 * u, "left", 10, 400);
    y = top + (bh - 32 * u) / 2 - 3 * u;
    text(num, R - 16 * u, "right", 32, 700);
    y = Math.max(y0, top + bh + 14 * u);
  }
  // Meta.
  const d = new Date(o.payment?.at ?? o.createdAt);
  const when = `${d.toLocaleString("id-ID", { timeZone: s.timezone, weekday: "short" })} ${d.toLocaleString("id-ID", { timeZone: s.timezone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`;
  row("Pesanan", `#${orderNo(o)}`, 12, 400);
  row("Tipe", modeLabel(o), 12, 400);
  row("Kasir", o.cashier, 12, 400);
  row(o.payment ? (o.mode === "compliment" ? "Dicatat" : "Dibayar") : "Dibuat", when, 12, 400);
  dash(8);
  // Items.
  for (const l of o.lines.filter((x) => !x.cancelled)) {
    row(`${l.qty}× ${l.name}`, rupiah(lineTotal(l)), 14, 700, 600);
    if (l.modifiers.length)
      small(l.modifiers.map((m) => (m.price ? `${m.name} +${rupiah(m.price)}` : m.name)).join(", "));
    if (l.note) small(`Catatan: ${l.note}`);
    y += 3 * u;
  }
  dash(8);
  // Sums.
  const t = o.totals;
  row("Subtotal", rupiah(t.subtotal), 14, 400);
  if (t.discount > 0)
    row(`Diskon${o.discountReason ? ` · ${o.discountReason}` : ""}`, `−${rupiah(t.discount)}`, 14, 400);
  if (t.service > 0) row(`Layanan ${(s.serviceBps / 100).toLocaleString("id-ID")}%`, rupiah(t.service), 14, 400);
  if (t.tax > 0) row(`Pajak ${(s.taxBps / 100).toLocaleString("id-ID")}%`, rupiah(t.tax), 14, 400);
  y += 2 * u;
  c.fillRect(L, y, W, 1.6 * u);
  y += 6 * u;
  row("Total", rupiah(t.total), 19, 700);
  const p = o.payment;
  if (p) {
    row(payLabel(o), rupiah(p.tendered), 14, 400);
    if (p.method === "cash") row("Kembalian", rupiah(p.tendered - t.total), 14, 700);
    if ((p.method === "card" || p.method === "qris") && p.tendered > t.total)
      row("Dikembalikan", rupiah(p.tendered - t.total), 14, 700);
    if (p.approvalCode) row("Kode approval", p.approvalCode, 14, 700);
    if ((p.method === "card" || p.method === "qris") && !p.edc) row("Verifikasi", "manual oleh kasir", 14, 400);
  } else row("Pembayaran", "belum dibayar", 14, 400);
  if (o.refund)
    row(
      `Dana dikembalikan${o.status !== "refunded" ? " (sebagian)" : ""}`,
      o.status === "refunded" ? o.refund.reason : rupiah(o.refund.amount ?? t.total),
      14,
      700,
    );
  if (o.status === "void") row("Pesanan dibatalkan", o.voidReason ?? "", 14, 700);
  // The guest's stamps and, until the number is claimed, the QR that claims it.
  if (stampLines(member).length) {
    dash(8);
    for (const l of stampLines(member)) lines(l, 12, 600, "center", 1);
    if (member?.code) {
      const q = qrModules(claimUrl(member.code, o.restaurantId)),
        cell = Math.max(2, Math.floor((dots * 0.5) / (q.size + 4))),
        side = (q.size + 4) * cell,
        x0 = Math.floor((dots - side) / 2);
      y += 4 * u;
      c.fillStyle = "#fff";
      c.fillRect(x0, y, side, side);
      c.fillStyle = "#000";
      for (let j = 0; j < q.size; j++)
        for (let i = 0; i < q.size; i++)
          if (q.on(i, j)) c.fillRect(x0 + (i + 2) * cell, y + (j + 2) * cell, cell, cell);
      y += side + 4 * u;
      lines("Pindai untuk klaim stamp", 10, 400, "center", 2);
    }
  }
  // Foot.
  dash(10);
  lines(
    s.footer || "Terima kasih. Tanyakan ke kasir dengan struk ini bila ada yang keliru dengan pesanan Anda.",
    12,
    400,
    "center",
    4,
  );
  lines("Powered by Takar", 11, 600, "center", 2);
  lines(o.receiptId, 10, 400, "center", 0);
  y += 10 * u;
  return toBits(c.getImageData(0, 0, dots, Math.min(H, Math.ceil(y))), photo);
}
// Threshold to black and white; the logo is dithered (Floyd-Steinberg), since a threshold would turn it into a blob.
export function toBits(
  img: { data: ArrayLike<number>; width: number; height: number },
  photo?: [number, number, number, number],
  cut = 165,
): Raster {
  const { width: w, height: h, data } = img,
    bytes = Math.ceil(w / 8),
    bits = new Uint8Array(bytes * h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114;
  if (photo) {
    const [px, py, pw, ph] = photo;
    for (let yy = py; yy < Math.min(h, py + ph); yy++)
      for (let xx = px; xx < Math.min(w, px + pw); xx++) {
        const i = yy * w + xx,
          old = gray[i],
          now = old < 128 ? 0 : 255,
          err = old - now;
        gray[i] = now;
        if (xx + 1 < w) gray[i + 1] += (err * 7) / 16;
        if (yy + 1 < h) {
          if (xx > 0) gray[i + w - 1] += (err * 3) / 16;
          gray[i + w] += (err * 5) / 16;
          if (xx + 1 < w) gray[i + w + 1] += err / 16;
        }
      }
  }
  for (let yy = 0; yy < h; yy++)
    for (let xx = 0; xx < w; xx++) if (gray[yy * w + xx] < cut) bits[yy * bytes + (xx >> 3)] |= 0x80 >> (xx & 7);
  return { w, h, bits };
}
