// Takar roles: the owner is the brand account, the manager runs the lounge, the admin keeps stock,
// the chef writes recipes, cashiers sell, baristas and kitchen crew work the station tablets. The accountant
// keeps the books: reads the Akuntansi page and the audit log and writes the cash book of costs, nothing that changes the store.
export type Role = "owner" | "manager" | "admin" | "chef" | "cashier" | "barista" | "kitchen" | "accountant";
export type Station = "kitchen" | "bar";
// A paired device: the one till (pos), a station tablet, or a back-office laptop. null = not paired.
export type DeviceMode = "pos" | "station" | "office";
// A manager's or the owner's PIN entered at the till, checked by the server; good for one action.
// 'voidline' is one line of an order (bound to the order, the line and its value); 'void' is the whole order (bound to its total);
// 'discard' releases a refused operation from a cashier's queue and carries nothing.
export type ApprovalAction =
  "discount" | "void" | "voidline" | "refund" | "cashout" | "count" | "variance" | "publish" | "discard";
export interface Approval {
  id: string;
  by: string;
  action: ApprovalAction;
  amount?: number;
  orderId?: string;
  lineId?: string;
  at: number;
}
export interface Identity {
  id: string;
  name: string;
  role: Role;
  restaurantId: string;
  deviceId: string;
  primary: boolean;
  demo: boolean;
  mode?: DeviceMode | null;
}
export interface Ingredient {
  stockId: string;
  qty: number;
}
// An option changes the recipe: an add-on adds lines, a swap or a level carries negative deltas
// (oat milk = −195 ml fresh milk, +195 ml oat milk). Consumption clamps each ingredient at zero.
export interface Modifier {
  id: string;
  name: string;
  price: number;
  recipe: Ingredient[];
  group?: string;
  default?: boolean;
}
export interface OptionGroup {
  id: string;
  name: string;
  kind: "add" | "swap" | "level" | "size";
  required?: boolean;
}
export type MenuType = "food" | "beverage" | "snack";
export interface MenuItem {
  id: string;
  name: string;
  category: string;
  price: number;
  active: boolean;
  soldOut: boolean;
  favorite: boolean;
  photo?: string;
  recipe: Ingredient[];
  modifiers: Modifier[];
  version: number;
  // Takar fields; older catalog versions lack them, so readers use menuType()/itemStation() defaults.
  type?: MenuType;
  tags?: string[];
  aliases?: string[];
  station?: Station;
  lowAt?: number;
  ignoreStock?: boolean;
  groups?: OptionGroup[];
}
export interface Settings {
  id: string;
  appName: string;
  name: string;
  address: string;
  phone: string;
  footer: string;
  timezone: string;
  cutoff: number;
  taxBps: number;
  serviceBps: number;
  receiptWidth: 58 | 80;
  printableWidth: number;
  goLive: string;
  packaging: Ingredient[];
  // Target minutes per station, the cash gap a cashier may close without a PIN, the default "running low" portions.
  stations?: { kitchen: number; bar: number };
  varianceLimit?: number;
  lowAt?: number;
  // Pilot: no bar or kitchen tablets yet, the cashier tells them and stock moves at payment. Switch on for a bigger outlet.
  stationTablets?: boolean;
  // cashless = the store takes no cash (no float, no drawer count). edcs = the EDC machines card and QRIS go through;
  // each one's settlement slip is matched at close. A store may take cash, use EDCs, or both.
  cashless?: boolean;
  edcs?: string[];
  // The owner's own line under the store name in the sidebar (a tagline, a branch); empty shows nothing.
  tagline?: string;
  // A shared till or station tablet locks after this many idle minutes (default 2, 0 = never).
  lockMinutes?: number;
  // Staff meals and the owner's family: what they may take free each month, in rupiah. 0 or unset = no budget.
  complimentBudget?: number;
  // The owner's family by name (not staff accounts): one-tap names when the cashier records a family compliment.
  family?: string[];
  // Saved discounts and vouchers the cashier applies in one tap (Figma Manager 7). An order's copy of the settings is
  // compared without this list. The server accepts an order priced by the live definition or by one changed, ended or
  // deleted since the till's shift opened (kept 13 hours), so an edit on the laptop does not turn down an order the till
  // priced before its next pull.
  discounts?: Discount[];
}
// A saved discount: a percent or a rupiah amount off the whole order, one menu type or chosen items, between two
// business days (inclusive), from a minimum spend. approval = the cashier needs a manager's PIN the first time it goes
// on an order; ended = stopped early. Priced by discountFor() here and public.saved_discount() on the server.
export interface Discount {
  id: string;
  name: string;
  note: string;
  kind: "percent" | "amount";
  value: number;
  scope: "order" | MenuType | "items";
  items?: string[];
  from: string;
  to: string;
  minSpend?: number;
  approval?: boolean;
  ended?: boolean;
}
// A manual discount's rule (QA 2026-11-25, TILL-02): kept on the draft and the order so the till re-prices it as the lines
// change, exactly as it re-prices a saved discount; never beside discountId. Orders and drafts from before carry none and
// keep their fixed amount. The server checks the amount against the rule the way it checks a saved discount.
export type DiscountRule = Pick<Discount, "kind" | "value" | "scope" | "items">;
// A pack is how an ingredient is bought: "karton = 12 × 1 L" is {name:'karton', qty:12_000_000} in thousandths of ml.
export interface Pack {
  name: string;
  qty: number;
}
export interface StockItem {
  id: string;
  name: string;
  unit: "g" | "ml" | "pcs";
  threshold: number;
  // Made in-house: what one batch uses and how much it yields, in thousandths of the base unit.
  production?: { inputs: Ingredient[]; output: number };
  aliases?: string[];
  area?: string;
  packs?: Pack[];
  shelfLife?: number;
  station?: Station;
  photo?: string;
}
// A line is what was ordered or received: quantity in thousandths of the base unit, cost = line total.
export interface PurchaseLine {
  stockId: string;
  qty: number;
  cost: number;
}
// Money that changed hands: from the till's cash drawer, or outside it (transfer, owner's cash).
// Negative = given back.
export interface Payment {
  at: string;
  amount: number;
  from: "drawer" | "outside";
}
export interface Supplier {
  id: string;
  name: string;
  phone: string;
  address: string;
  note: string;
  active: boolean;
}
// lines = what was ordered; receipts = each delivery as it arrived. Owed = received − paid.
export interface PurchaseOrder {
  id: string;
  number: string;
  supplierId?: string;
  supplier: string;
  note: string;
  lines: PurchaseLine[];
  total: number;
  receipts: { at: string; lines: PurchaseLine[]; photo?: string }[];
  payments: Payment[];
  status: "ordered" | "partial" | "received" | "cancelled";
  revision: number;
  createdAt: string;
  updatedAt: string;
  closeReason?: string;
  cancelReason?: string;
}
export interface SalesLine {
  id: string;
  itemId: string;
  name: string;
  qty: number;
  price: number;
  catalogVersion: number;
}
// Catering / B2B: delivered later, at a negotiated price, paid with a down payment and the rest later.
export interface SalesOrder {
  id: string;
  number: string;
  customer: { name: string; phone: string; address: string };
  deliverAt: string;
  lines: SalesLine[];
  discount: number;
  note: string;
  totals: Totals;
  payments: Payment[];
  status: "confirmed" | "delivered" | "cancelled";
  revision: number;
  createdAt: string;
  updatedAt: string;
  deliveredAt?: string;
  cancelReason?: string;
}
export interface Outlet {
  id: string;
  name: string;
}
export interface Transfer {
  id: string;
  number: string;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  lines: { stockId: string; name: string; unit: StockItem["unit"]; qty: number; value: number }[];
  note: string;
  status: "sent" | "received" | "cancelled";
  sentAt: string;
  received?: { stockId: string; target: string; qty: number }[];
  receivedAt?: string;
  cancelReason?: string;
}
export interface Line {
  id: string;
  itemId: string;
  name: string;
  price: number;
  qty: number;
  modifiers: Modifier[];
  note: string;
  recipe: Ingredient[];
  catalogVersion: number;
  prepared: boolean;
  cancelled: boolean;
  // A made line taken off the bill later needs a manager's PIN; it stays on the order, cancelled, with why and who approved.
  voidReason?: string;
  voidApprovedBy?: string;
  // Where the ticket goes, when it was sent, and when that station marked it ready.
  station?: Station;
  preparedAt?: string;
  readyAt?: string;
  // The menu type of the catalog version it was rung up from: the server prices a staff meal or a saved discount by that
  // version, not a newer one. Older lines without it read the item's current type.
  type?: MenuType;
}
export interface Totals {
  subtotal: number;
  discount: number;
  service: number;
  tax: number;
  total: number;
}
// Compliment: a staff meal (drinks free, food half price, the staff member pays the food part) or the owner's family
// (everything free). It still takes stock, is not a sale, and counts against the monthly compliment budget.
export type OrderMode = "dinein" | "takeaway" | "compliment";
export interface Compliment {
  kind: "staff" | "family";
  who: string;
}
export interface OrderPayment {
  method: "cash" | "qris" | "card" | "none";
  tendered: number;
  change: number;
  verified: boolean;
  at: string;
  edc?: string;
  approvalCode?: string;
}
export interface Order {
  /** The day's running number, from 1 each business day: what is said aloud and shown (receiptId stays the unique key). */
  no?: number;
  id: string;
  restaurantId: string;
  shiftId: string;
  actor: string;
  cashier: string;
  revision: number;
  receiptId: string;
  label: string;
  name?: string;
  mode: OrderMode;
  compliment?: Compliment;
  lines: Line[];
  status: "open" | "paid" | "void" | "refunded";
  prep: "new" | "preparing" | "ready";
  discount: number;
  discountReason: string;
  settings: Settings;
  totals: Totals;
  createdAt: string;
  updatedAt: string;
  payment?: OrderPayment;
  refund?: {
    reason: string;
    at: string;
    actor: string;
    approvedBy?: string;
    amount?: number;
    method?: string;
    lines?: { id: string; qty: number }[];
  };
  voidReason?: string;
  voidApprovedBy?: string;
  discountApprovedBy?: string;
  // The saved discount on this order, if any: its amount follows the order's lines by the discount's own rule.
  discountId?: string;
  discountRule?: DiscountRule;
  // Server-written beside discountApprovedBy: the amount the manager's approval covers. A re-priced manual or 'needs PIN'
  // saved discount under it needs no new approval; above it the till asks again. Absent on orders approved before this.
  discountApproved?: number;
}
export interface Shift {
  id: string;
  actor: string;
  cashier: string;
  openedAt: string;
  expiresAt: string;
  opening: number;
  status: "open" | "closed";
  closedAt?: string;
  counted?: number;
  expected?: number;
  variance?: number;
  varianceApprovedBy?: string;
  varianceNote?: string;
  // Cashless close: what Takar recorded on each EDC against the total on that EDC's settlement slip.
  settlements?: Settlement[];
}
export interface Settlement {
  edc: string;
  expected: number;
  slip: number;
}
export interface Movement {
  id: string;
  stockId: string;
  qty: number;
  kind: "opening" | "purchase" | "waste" | "count" | "adjustment" | "preparation" | "production" | "transfer";
  reason: string;
  actor: string;
  at: string;
  recordId: string;
  cost: number;
  photo?: string;
}
export interface CashMovement {
  id: string;
  shiftId: string;
  amount: number;
  reason: string;
  at: string;
  actor: string;
  recordId?: string;
  approvedBy?: string;
}
// A stock count: started on a tablet for one storage area, paused and resumed locally, then
// submitted for review and approved into one count.record operation.
export interface CountSession {
  id: string;
  area: string;
  status: "draft" | "submitted" | "approved";
  lines: { stockId: string; counted?: number; expected?: number; reason?: string; at?: string }[];
  startedBy: string;
  startedAt: string;
  submittedAt?: string;
  approvedAt?: string;
  approvedBy?: string;
}
export type OpKind =
  | "shift.open"
  | "shift.close"
  | "shift.cash"
  | "order.save"
  | "order.prepare"
  | "order.ready"
  | "order.void"
  | "order.voidline"
  | "payment.record"
  | "refund.record"
  | "stock.record"
  | "catalog.publish"
  | "catalog.remove"
  | "settings.update"
  | "purchase.save"
  | "purchase.receive"
  | "purchase.cancel"
  | "purchase.pay"
  | "production.record"
  | "supplier.save"
  | "salesorder.save"
  | "salesorder.pay"
  | "salesorder.deliver"
  | "salesorder.cancel"
  | "transfer.send"
  | "transfer.receive"
  | "transfer.cancel"
  | "count.record"
  | "count.submit";
export interface Operation {
  id: string;
  kind: OpKind;
  actor: string;
  restaurantId: string;
  deviceId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  state: "pending" | "synced" | "rejected";
  attempts: number;
  nextAttempt: number;
  error?: string;
  receivedAt?: string;
  seq?: number;
}
export interface PrintAttempt {
  id: string;
  orderId: string;
  kind: "receipt" | "kitchen" | "test";
  at: string;
  status: "requested" | "confirmed";
  reprint: boolean;
  lineIds: string[];
}
export interface Draft {
  id: string;
  orderId?: string;
  revision: number;
  label: string;
  name?: string;
  mode: OrderMode;
  compliment?: Compliment;
  lines: Line[];
  discount: number;
  discountReason: string;
  discountApproval?: Approval;
  discountId?: string;
  discountRule?: DiscountRule;
  by?: string;
}
