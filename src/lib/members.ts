import { normalizePhone, type Attached, type MemberState } from "../domain/stamps";
import type { MejaDB } from "./db";
import { supabase } from "./supabase";

// Stamp cards at the till. Online only on purpose: a number is looked up while the cashier types it, and the stamp is credited
// by the server once the paid order has synced. Payment never waits on any of this.
export async function lookupMember(raw: string): Promise<MemberState> {
  const phone = normalizePhone(raw);
  if (!phone) throw new Error("Nomor telepon tidak valid");
  if (!supabase || !navigator.onLine) throw new Error("Member butuh internet");
  const { data, error } = await supabase.rpc("lookup_member", { phone });
  if (error) throw new Error("Nomor belum bisa dicek. Coba lagi.");
  return data as MemberState;
}
// The numbers waiting to be attached to a paid order, kept until the server has taken them (or refused for good).
const KEY = "pending-members";
interface Pending {
  orderId: string;
  phone: string;
  at: number;
}
const DAYS = 3;
// meta values are strings, so lists and receipts are stored as JSON.
const read = async <T>(db: MejaDB, id: string): Promise<T | undefined> => {
  const v = (await db.meta.get(id))?.value;
  return v ? (JSON.parse(v) as T) : undefined;
};
const waiting = async (db: MejaDB) => (await read<Pending[]>(db, KEY)) ?? [];
export async function queueAttach(db: MejaDB, orderId: string, phone: string) {
  const rest = (await waiting(db)).filter((p) => p.orderId !== orderId);
  await db.meta.put({ id: KEY, value: JSON.stringify([...rest, { orderId, phone, at: Date.now() }]) });
}
// Called after every sync. "Pesanan belum dibayar" means the payment has not reached the server yet, and a failed request
// means no network: both stay queued. Any other refusal (a refunded order, a bad number) is dropped.
export async function flushAttaches(db: MejaDB) {
  if (!supabase || !navigator.onLine) return;
  const list = await waiting(db);
  if (!list.length) return;
  const left: Pending[] = [];
  for (const p of list) {
    const { data, error } = await supabase.rpc("attach_member", { order_id: p.orderId, phone: p.phone });
    if (!error) await db.meta.put({ id: `member:${p.orderId}`, value: JSON.stringify(data as Attached) });
    else if ((!error.code || /belum dibayar/.test(error.message)) && Date.now() - p.at < DAYS * 86400000) left.push(p);
  }
  await db.meta.put({ id: KEY, value: JSON.stringify(left) });
}
export const memberOf = (db: MejaDB, orderId: string) => read<Attached>(db, `member:${orderId}`);
