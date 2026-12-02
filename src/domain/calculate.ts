import type {
  CashMovement,
  Compliment,
  CountSession,
  Discount,
  Ingredient,
  Line,
  MenuItem,
  MenuType,
  Order,
  Pack,
  Settings,
  Settlement,
  Shift,
  Station,
  StockItem,
  Totals,
} from "./types";
export const MAX_MONEY = 1_000_000_000;
export function money(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MONEY) throw new Error("Nilai rupiah tidak valid");
  return value;
}
export function totals(
  lines: Pick<Line, "price" | "qty" | "cancelled" | "modifiers">[],
  discount: number,
  settings: Pick<Settings, "taxBps" | "serviceBps">,
): Totals {
  const subtotal = money(
    lines
      .filter((l) => !l.cancelled)
      .reduce((n, l) => n + (l.price + l.modifiers.reduce((s, m) => s + m.price, 0)) * l.qty, 0),
  );
  money(discount);
  if (discount > subtotal) throw new Error("Diskon melebihi subtotal");
  for (const bps of [settings.taxBps, settings.serviceBps])
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000) throw new Error("Tarif tidak valid");
  const service = Math.floor(((subtotal - discount) * settings.serviceBps + 5000) / 10000);
  const tax = Math.floor(((subtotal - discount + service) * settings.taxBps + 5000) / 10000);
  return { subtotal, discount, service, tax, total: money(subtotal - discount + service + tax) };
}
// Compliment: the owner's family pays nothing; a staff meal gets drinks free and food at half price, and the
// staff member pays the rest. No tax or service on it, since nothing was sold. The server prices it the same way.
type Priced = Pick<Line, "price" | "qty" | "cancelled" | "modifiers">;
export function complimentDiscount<L extends Priced>(lines: L[], kind: Compliment["kind"], drink: (l: L) => boolean) {
  let free = 0,
    food = 0;
  for (const l of lines.filter((l) => !l.cancelled)) {
    const v = (l.price + l.modifiers.reduce((n, m) => n + m.price, 0)) * l.qty;
    if (kind === "family" || drink(l)) free += v;
    else food += v;
  }
  return free + Math.floor(food / 2);
}
// A saved discount on these lines: a percent (rounded down) or a fixed amount of the lines it covers (the whole order,
// one menu type, or chosen items), never more than they cost, and nothing below its minimum spend. Mirrors
// public.saved_discount() on the server, which turns down an order whose amount differs.
export function discountFor<L extends Priced & Pick<Line, "itemId">>(
  d: Discount,
  lines: L[],
  type: (l: L) => MenuType,
) {
  const live = lines.filter((l) => !l.cancelled),
    value = (l: L) => (l.price + l.modifiers.reduce((n, m) => n + m.price, 0)) * l.qty;
  if ((d.minSpend ?? 0) > live.reduce((n, l) => n + value(l), 0)) return 0;
  const base = live
    .filter(
      (l) => d.scope === "order" || (d.scope === "items" ? (d.items ?? []).includes(l.itemId) : type(l) === d.scope),
    )
    .reduce((n, l) => n + value(l), 0);
  return Math.min(base, d.kind === "percent" ? Math.floor((base * d.value) / 100) : d.value);
}
// What an order's discount is after a made line was voided (CT-02, SQL-08, DSC-4, TILL-13). `own` is what the discount's own rule gives
// on the lines left (the compliment rule, the saved discount as the order was sold with it, a manual discount's rule; for a manual
// discount without a rule, the amount it had). A void never raises what the guest owes: at least the old discount less the voided
// line's value, at most the old discount and the subtotal left. public.apply_operation (order.voidline) does the same sum.
export const afterVoid = (old: number, voided: number, left: number, own: number) =>
  Math.max(0, Math.min(left, old, Math.max(own, old - voided)));
// Running on a business day: not stopped early, and the day falls between its first and last day.
export const discountRunning = (d: Discount, day: string) => !d.ended && d.from <= day && day <= d.to;
export const discountAmount = (d: Pick<Discount, "kind" | "value">) =>
  d.kind === "percent" ? `${d.value}%` : rupiah(d.value);
export const orderTotals = (
  o: { lines: Priced[]; discount: number; mode: string },
  settings: Pick<Settings, "taxBps" | "serviceBps">,
) => totals(o.lines, o.discount, o.mode === "compliment" ? { taxBps: 0, serviceBps: 0 } : settings);
// Which payment paths a store has: cash in a drawer, EDC machines for card and QRIS, or both. A cashless store
// with no machines listed still uses the pilot's three.
export function tills(s?: Pick<Settings, "cashless" | "edcs">) {
  const cash = !s?.cashless,
    edcs = s?.edcs?.length ? s.edcs : cash ? [] : ["BCA", "BRI", "Mandiri"];
  return { cash, edcs, edc: edcs.length > 0 };
}
// Compliments are not sales: they show in the compliment budget instead.
export const isSale = (o: Pick<Order, "mode">) => o.mode !== "compliment";
// Cashless close: per EDC, what Takar recorded (paid orders on that machine) against the total on its settlement slip.
export function settlements(
  shiftId: string,
  orders: Order[],
  slips: Record<string, number>,
  edcs: string[] = [],
): Settlement[] {
  const expected = new Map<string, number>(edcs.map((e) => [e, 0]));
  for (const o of orders)
    if (o.shiftId === shiftId && o.status === "paid" && o.payment?.edc)
      expected.set(o.payment.edc, (expected.get(o.payment.edc) || 0) + o.totals.total - refundOf(o));
  for (const e of Object.keys(slips)) if (!expected.has(e)) expected.set(e, 0);
  return [...expected].map(([edc, n]) => ({ edc, expected: n, slip: slips[edc] ?? 0 }));
}
// Gaps on two machines must not cancel out: the approval threshold looks at their sum, each counted as a size.
export const settlementGap = (s: Settlement[]) => s.reduce((n, x) => n + Math.abs(x.slip - x.expected), 0);
export function change(total: number, tendered: number) {
  money(total);
  money(tendered);
  if (tendered < total) throw new Error("Uang diterima kurang");
  return tendered - total;
}
// qty is what was typed ("2,5" on an Indonesian keypad is 2.5); unit is the base unit, kg/l, or
// the name of one of the ingredient's packs ("karton"), whose size is in thousandths of the base.
export function convert(qty: string, unit: string, base: string, packs: Pack[] = []): number {
  qty = qty.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(qty)) throw new Error("Gunakan angka positif, maksimal 3 desimal");
  const pack = packs.find((p) => p.name === unit);
  const factor =
    unit === base
      ? 1
      : (unit === "kg" && base === "g") || (unit === "l" && base === "ml")
        ? 1000
        : pack
          ? pack.qty / 1000
          : 0;
  if (!factor) throw new Error("Konversi satuan tidak sesuai");
  const [whole, fraction = ""] = qty.split(".");
  const scaled = Math.round((Number(whole) * 1000 + Number(fraction.padEnd(3, "0"))) * factor);
  if (!Number.isSafeInteger(scaled) || scaled <= 0 || scaled > 1e12) throw new Error("Jumlah di luar batas");
  return scaled;
}
// Per line: base recipe plus option deltas, never below zero (a swap removes at most what the base
// used), then times the quantity. The server (order.prepare) adds up the same way.
export function lineUse(
  l: { recipe: Ingredient[]; modifiers: { recipe: Ingredient[] }[]; qty: number },
  packaging: Ingredient[] = [],
) {
  const map = new Map<string, number>();
  for (const r of [...l.recipe, ...l.modifiers.flatMap((m) => m.recipe), ...packaging])
    map.set(r.stockId, (map.get(r.stockId) || 0) + r.qty);
  return [...map].flatMap(([stockId, qty]) => (qty > 0 ? [{ stockId, qty: qty * l.qty }] : []));
}
export function consumption(lines: Line[], packaging: Ingredient[] = []) {
  const map = new Map<string, number>();
  for (const l of lines.filter((l) => !l.cancelled && !l.prepared))
    for (const r of lineUse(l, packaging)) map.set(r.stockId, (map.get(r.stockId) || 0) + r.qty);
  return [...map].map(([stockId, qty]) => ({ stockId, qty }));
}
export function refundStock(): Ingredient[] {
  return [];
}
// What went back to the guest: the whole total unless the refund was partial (one refund per order; a partial one leaves it 'paid').
// The short number staff say and read; orders from before the running number fall back to the end of the receipt ID.
export const orderNo = (o: { no?: number; receiptId: string }) =>
  o.no !== undefined ? String(o.no).padStart(3, "0") : o.receiptId.slice(-6).toUpperCase();
export const refundOf = (o: Pick<Order, "refund" | "totals">) => (o.refund ? (o.refund.amount ?? o.totals.total) : 0);
export function expectedCash(shift: Shift, orders: Order[], moves: CashMovement[]) {
  return (
    shift.opening +
    orders
      .filter((o) => o.shiftId === shift.id && o.payment?.method === "cash" && o.status !== "refunded")
      .reduce((n, o) => n + o.totals.total - refundOf(o), 0) +
    moves.filter((m) => m.shiftId === shift.id).reduce((n, m) => n + m.amount, 0)
  );
}
// Screens format every row on every render, and building an Intl formatter costs 40-150 µs: build each one once.
// ponytail: the map never shrinks; its keys are the option sets the screens use times the restaurant's timezone.
const formats = new Map<string, Intl.DateTimeFormat>();
const dtf = (locale: string, o: Intl.DateTimeFormatOptions) => {
  const k = locale + JSON.stringify(o);
  let f = formats.get(k);
  if (!f) formats.set(k, (f = new Intl.DateTimeFormat(locale, o)));
  return f;
};
export function businessDay(iso: string, timezone = "Asia/Jakarta", cutoff = 4) {
  const parts = dtf("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (key: string) => parts.find((p) => p.type === key)!.value;
  const date = new Date(`${get("year")}-${get("month")}-${get("day")}T12:00:00Z`);
  if (Number(get("hour")) < cutoff) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
// STN-06: a station ticket belongs to the open shift, or to today's business day while none is open; what was paid and served
// before the tablets were turned on is not a late ticket.
export const onBoard = (
  o: Pick<Order, "shiftId" | "createdAt">,
  shift: Pick<Shift, "id"> | undefined,
  settings: Pick<Settings, "timezone" | "cutoff"> | undefined,
  at: number,
) =>
  shift
    ? o.shiftId === shift.id
    : businessDay(o.createdAt, settings?.timezone, settings?.cutoff) ===
      businessDay(new Date(at).toISOString(), settings?.timezone, settings?.cutoff);
// PUEBI: Rp menempel pada angka (Rp50.000), ribuan bertitik, desimal berkoma. ICU menyisipkan
// spasi tak-putus setelah Rp, jadi dibuang; rupiah tidak memakai pecahan sen.
export const JAKARTA = "Asia/Jakarta";
// Setiap waktu yang dibaca orang memakai zona restoran (bawaan WIB, UTC+7), bukan zona perangkat:
// ponsel yang zonanya meleset atau kasir yang sedang bepergian tidak boleh menggeser jam di layar.
export const when = (
  iso: string | number | Date,
  timezone = JAKARTA,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
) => dtf("id-ID", { timeZone: timezone || JAKARTA, ...options }).format(new Date(iso));
// Untuk CSV: satu kolom yang urut secara leksikografis dan terbaca Excel, tetap zona restoran.
export const stamp = (iso: string, timezone = JAKARTA) => {
  const p = Object.fromEntries(
    dtf("en-CA", {
      timeZone: timezone || JAKARTA,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
};
// <input type="datetime-local"> has no zone: its wall-clock text means the restaurant's zone, never the device's (CAT-5).
export const zonedLocal = (iso: string, timezone = JAKARTA) => stamp(iso, timezone).slice(0, 16).replace(" ", "T");
export const zonedTime = (local: string, timezone = JAKARTA) => {
  const as = Date.parse(local + ":00Z"),
    off = (t: number) => Date.parse(stamp(new Date(t).toISOString(), timezone).replace(" ", "T") + "Z") - t;
  return as - off(as - off(as));
};
const IDR = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
// A zero never carries a minus sign (-0 from a negated empty sum, or -0.4 rounded).
export const rupiah = (v: number) =>
  IDR.format(v)
    .replace(/\s/g, "")
    .replace(/^-(?=Rp0$)/, "");
// Back office arithmetic, mirroring received_value/received_qty/paid_value/unit_cost on the server.
export const receivedQty = (po: { receipts: { lines: { stockId: string; qty: number }[] }[] }, stockId: string) =>
  po.receipts
    .flatMap((r) => r.lines)
    .filter((l) => l.stockId === stockId)
    .reduce((n, l) => n + l.qty, 0);
export const receivedValue = (po: { receipts: { lines: { cost: number }[] }[] }) =>
  po.receipts.flatMap((r) => r.lines).reduce((n, l) => n + l.cost, 0);
export const paidValue = (doc: { payments: { amount: number }[] }) => doc.payments.reduce((n, p) => n + p.amount, 0);
// Latest price per thousandth of a base unit for each item that came in with a cost; the server's
// figures from sign-in (seed) fill in what this device never saw.
export function unitCosts(
  movements: { stockId: string; qty: number; cost: number; kind: string; at: string }[],
  seed: Record<string, number> = {},
) {
  const latest = new Map<string, { at: string; unit: number }>();
  for (const m of movements)
    if (
      m.qty > 0 &&
      m.cost > 0 &&
      ["purchase", "production", "transfer"].includes(m.kind) &&
      (latest.get(m.stockId)?.at ?? "") <= m.at
    )
      latest.set(m.stockId, { at: m.at, unit: m.cost / m.qty });
  const costs = new Map(Object.entries(seed));
  for (const [id, { unit }] of latest) costs.set(id, unit);
  return costs;
}
const QTY = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 });
export const quantity = (v: number) => QTY.format(v / 1000);
// Takar catalog defaults: older catalog versions have no type/station, so every reader goes through these.
export const menuType = (m: Pick<MenuItem, "type" | "category">): MenuType =>
  m.type ??
  (/\b(minum(an)?|drinks?|kopi|coffee|tea|teh|juice|jus)\b/i.test(m.category)
    ? "beverage"
    : /camilan|snack|tambahan|side/i.test(m.category)
      ? "snack"
      : "food");
export const typeLabel: Record<MenuType, string> = { food: "Makanan", beverage: "Minuman", snack: "Camilan" };
export const itemStation = (m: Pick<MenuItem, "station" | "type" | "category">): Station =>
  m.station ?? (menuType(m) === "beverage" ? "bar" : "kitchen");
// "Can make": the lowest whole number of portions any recipe line allows from stock on hand.
export function canMake(item: Pick<MenuItem, "recipe">, balance: (stockId: string) => number) {
  return item.recipe.reduce(
    (n, r) => (r.qty > 0 ? Math.min(n, Math.max(0, Math.floor(balance(r.stockId) / r.qty))) : n),
    Infinity,
  );
}
export const availability = (
  item: Pick<MenuItem, "recipe" | "soldOut" | "ignoreStock" | "lowAt">,
  balance: (stockId: string) => number,
  lowAt = 5,
) => {
  const left = item.ignoreStock ? Infinity : canMake(item, balance);
  return { left, soldOut: item.soldOut || left < 1, low: left <= (item.lowAt ?? lowAt) };
};
// One forgiving search over name, aliases and tags: accent- and case-insensitive, every word of the
// query must start a word or be within one typo of it (POS-1: "amer" and "amricano" find Americano).
const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
function distance(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}
const wordMatch = (token: string, word: string) =>
  word.startsWith(token) ||
  (token.length >= 4 && (distance(token, word) <= 1 || distance(token, word.slice(0, token.length)) <= 1));
export function search<T extends { name: string; aliases?: string[]; tags?: string[] }>(items: T[], query: string) {
  const tokens = plain(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return items;
  return items.filter((i) => {
    const words = plain([i.name, ...(i.aliases ?? []), ...(i.tags ?? [])].join(" "))
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    return tokens.every((t) => words.some((w) => wordMatch(t, w)));
  });
}
// PUR-4: a delivery more than 5× or under ⅕ of the median of the last deliveries needs a second look.
export function sanity(qty: number, history: number[]): "ok" | "high" | "low" {
  const last = history.slice(-5).sort((a, b) => a - b);
  if (last.length < 3) return "ok";
  const median =
    last.length % 2 ? last[(last.length - 1) / 2] : (last[last.length / 2 - 1] + last[last.length / 2]) / 2;
  return qty > median * 5 ? "high" : qty < median / 5 ? "low" : "ok";
}
// CNT-2: gap = counted − expected, valued at the current unit cost (rupiah per thousandth); flagged over 5%.
// Count review: a shortfall read as menu items (−50 g espresso beans ≈ 3 espresso). Uses the active item that
// needs the most of the ingredient per portion, so the estimate errs low.
export function itemsLost(gap: number, stockId: string, menu: Pick<MenuItem, "name" | "active" | "recipe">[]) {
  if (gap >= 0) return undefined;
  const per = menu
    .filter((m) => m.active)
    .map((m) => ({ name: m.name, qty: m.recipe.find((r) => r.stockId === stockId)?.qty ?? 0 }))
    .filter((x) => x.qty > 0)
    .sort((a, b) => b.qty - a.qty)[0];
  return per && { n: Math.round(-gap / per.qty), name: per.name };
}
export function countGap(expected: number, counted: number, unitCost = 0) {
  const gap = counted - expected;
  return {
    gap,
    value: Math.round(gap * unitCost),
    flagged: expected <= 0 ? gap !== 0 : Math.abs(gap) > expected * 0.05,
  };
}
// QA PERF-6: usagePerDay and expiring ask for one ingredient's rows once per ingredient; filtering every movement each time
// was items x movements. Group once per array (a live query hands over a new array on every change; the length check
// covers one that grew), keeping each ingredient's rows in their original order so the sums come out the same.
const grouped = new WeakMap<object, { n: number; by: Map<string, unknown[]> }>();
export function movesOf<M extends { stockId: string }>(movements: M[], stockId: string): M[] {
  let g = grouped.get(movements);
  if (!g || g.n !== movements.length) {
    g = { n: movements.length, by: new Map() };
    for (const m of movements) {
      const a = g.by.get(m.stockId);
      if (a) a.push(m);
      else g.by.set(m.stockId, [m]);
    }
    grouped.set(movements, g);
  }
  return (g.by.get(stockId) ?? []) as M[];
}
// TDY-2: how fast an ingredient leaves stock (sales and batches), and how many days the balance lasts.
export function usagePerDay(
  movements: { stockId: string; qty: number; kind: string; at: string }[],
  stockId: string,
  days = 7,
) {
  const since = Date.now() - days * 86_400_000;
  return (
    movesOf(movements, stockId)
      .filter((m) => m.qty < 0 && ["preparation", "production"].includes(m.kind) && Date.parse(m.at) >= since)
      .reduce((n, m) => n - m.qty, 0) / days
  );
}
export const daysLeft = (balance: number, perDay: number) =>
  perDay > 0 ? Math.max(0, Math.round(balance / perDay)) : Infinity;
// PREP-3: prep items at or below par, with the batches that bring them back to twice par, most urgent first.
export function prepList(stock: StockItem[], balance: (id: string) => number) {
  return stock
    .filter((s) => s.production && balance(s.id) <= s.threshold)
    .map((s) => ({
      item: s,
      balance: balance(s.id),
      batches: Math.max(1, Math.ceil((2 * s.threshold - balance(s.id)) / s.production!.output)),
    }))
    .sort((a, b) => a.balance / Math.max(1, a.item.threshold) - b.balance / Math.max(1, b.item.threshold));
}
// PREP-4: the stock on hand is allocated to the newest batches first; a batch still holding portions is
// listed once its shelf life is within `warnHours` or over, with what is left to throw away.
export function expiring(
  stock: StockItem[],
  movements: { id: string; stockId: string; qty: number; kind: string; at: string }[],
  warnHours = 2,
  now = Date.now(),
) {
  const out: {
    item: StockItem;
    movement: { id: string; stockId: string; qty: number; kind: string; at: string };
    remaining: number;
    expiresAt: number;
    expired: boolean;
  }[] = [];
  for (const s of stock) {
    if (!s.shelfLife) continue;
    const mine = movesOf(movements, s.id);
    let left = mine.reduce((n, m) => n + m.qty, 0);
    for (const b of mine.filter((m) => m.kind === "production" && m.qty > 0).sort((a, b) => b.at.localeCompare(a.at))) {
      if (left <= 0) break;
      const remaining = Math.min(left, b.qty);
      left -= remaining;
      const expiresAt = Date.parse(b.at) + s.shelfLife * 3_600_000;
      if (expiresAt - now <= warnHours * 3_600_000)
        out.push({ item: s, movement: b, remaining, expiresAt, expired: expiresAt <= now });
    }
  }
  return out.sort((a, b) => a.expiresAt - b.expiresAt);
}
// Mirrors prep_state on the server: new = nothing sent, ready = every sent line marked ready by its station.
export function prepState(lines: Pick<Line, "prepared" | "cancelled" | "readyAt">[]): "new" | "preparing" | "ready" {
  const active = lines.filter((l) => !l.cancelled);
  if (!active.some((l) => l.prepared)) return "new";
  return active.every((l) => l.prepared && l.readyAt) ? "ready" : "preparing";
}
// MENU-5 / POS-4: what an option does to stock, in words: a swap pairs a removal with an equal addition.
export function describeDelta(recipe: Ingredient[], stock: Pick<StockItem, "id" | "name" | "unit">[]) {
  const name = (id: string) => stock.find((s) => s.id === id)?.name ?? id,
    unit = (id: string) => stock.find((s) => s.id === id)?.unit ?? "";
  const minus = recipe.filter((r) => r.qty < 0),
    plus = recipe.filter((r) => r.qty > 0),
    used = new Set<string>(),
    parts: string[] = [];
  for (const m of minus) {
    const p = plus.find((p) => !used.has(p.stockId) && p.qty === -m.qty && unit(p.stockId) === unit(m.stockId));
    if (p) {
      used.add(p.stockId);
      parts.push(`ganti ${name(m.stockId)} → ${name(p.stockId)}`);
    } else parts.push(`−${quantity(-m.qty)} ${unit(m.stockId)} ${name(m.stockId)}`);
  }
  for (const p of plus)
    if (!used.has(p.stockId)) parts.push(`+${quantity(p.qty)} ${unit(p.stockId)} ${name(p.stockId)}`);
  return parts.join(", ");
}
// POS-3: every new order starts with the next pager number of the day.
export const nextPager = (labels: string[]) =>
  labels.reduce((n, l) => {
    const m = /^pager\s+(\d+)$/i.exec(l.trim());
    return m ? Math.max(n, Number(m[1])) : n;
  }, 0) + 1;
// CNT-4: the 20 most-used ingredients (most sales/batches in the last 7 days) are due weekly, everything monthly,
// counted from the last approved count of each ingredient.
export function countsDue(
  stock: StockItem[],
  movements: { stockId: string; qty: number; kind: string; at: string }[],
  counts: Pick<CountSession, "status" | "approvedAt" | "lines">[],
  { weeklyTop = 20, now = Date.now() }: { weeklyTop?: number; now?: number } = {},
) {
  const last = new Map<string, number>();
  for (const m of movements)
    if (m.kind === "count") last.set(m.stockId, Math.max(last.get(m.stockId) ?? 0, Date.parse(m.at)));
  for (const c of counts)
    if (c.status === "approved" && c.approvedAt)
      for (const l of c.lines)
        if (l.counted !== undefined) last.set(l.stockId, Math.max(last.get(l.stockId) ?? 0, Date.parse(c.approvedAt)));
  const since = now - 7 * 86_400_000,
    uses = new Map<string, number>();
  for (const m of movements)
    if (m.qty < 0 && ["preparation", "production"].includes(m.kind) && Date.parse(m.at) >= since)
      uses.set(m.stockId, (uses.get(m.stockId) ?? 0) + 1);
  const top = stock
    .filter((s) => uses.has(s.id))
    .sort((a, b) => uses.get(b.id)! - uses.get(a.id)!)
    .slice(0, weeklyTop);
  const stale = (s: StockItem, days: number) => (last.get(s.id) ?? 0) < now - days * 86_400_000;
  return { weekly: top.filter((s) => stale(s, 7)), monthly: stock.filter((s) => stale(s, 30)) };
}
// Chart axis: four equal steps from 0 to a round top just above the peak (finer than 1/2/5 so the tallest bar fills most of the plot).
export function niceStep(peak: number) {
  const raw = peak / 4,
    p = 10 ** Math.floor(Math.log10(raw)),
    n = raw / p;
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s >= n)! * p;
}
