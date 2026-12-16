import { rupiah, typeLabel } from "./calculate";
import type { MenuType } from "./types";

// Stamp cards (docs/superpowers/specs/2026-12-16-stamp-cards-design.md). The server owns every rule; the till and the guest page
// only show what it returns. Keep normalizePhone in step with public.norm_phone.
export interface StampCard {
  id: string;
  name: string;
  earn: "unit" | "amount";
  step: number;
  needed: number;
  validFrom: string;
  validTo: string | null;
  scope: "any" | "category" | "items";
  category: MenuType | null;
  itemIds: string[];
  minSpend: number;
  onePerBill: boolean;
  needsApproval: boolean;
  rewardLabel: string;
  rewardKind: "amount" | "percent";
  rewardValue: number;
  active: boolean;
  members?: number;
}
export interface MemberCard {
  id: string;
  name: string;
  needed: number;
  reward: string;
  stamps: number;
}
// lookup_member: who the number is and where each card stands. attach_member adds what the receipt needs.
export interface MemberState {
  known: boolean;
  name: string;
  phone: string;
  cards: MemberCard[];
}
export interface Attached {
  memberId: string;
  name: string;
  phone: string;
  claimed: boolean;
  code: string | null;
  redeemed: boolean;
  cards: MemberCard[];
}
// 0812-3456 7890, 62812… and +62 812… are one number: digits with 62 in front, 10 to 15 digits. null when it is not a number.
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("0")) d = `62${d.slice(1)}`;
  else if (d.startsWith("8")) d = `62${d}`;
  return /^62\d{8,13}$/.test(d) ? d : null;
}
export const maskPhone = (p: string) => `${p.slice(0, 4)}${"•".repeat(Math.max(0, p.length - 7))}${p.slice(-3)}`;
// "0812 3456 7890" for reading aloud and typing back.
export const showPhone = (p: string) => `0${p.slice(2)}`.replace(/(\d{4})(?=\d)/g, "$1 ");
export const rewardText = (c: Pick<StampCard, "rewardKind" | "rewardValue" | "rewardLabel">) =>
  `${c.rewardLabel} (${c.rewardKind === "percent" ? `${c.rewardValue}%` : rupiah(c.rewardValue)})`;
// One line for the saved list and the preview: how a stamp is earned and what it counts for.
export function stampRuleText(
  c: Pick<StampCard, "earn" | "step" | "scope" | "category" | "itemIds" | "onePerBill" | "minSpend">,
) {
  const per = c.earn === "amount" ? `1 stamp tiap ${rupiah(c.step)}` : "1 stamp tiap item";
  const what =
    c.scope === "category" && c.category
      ? typeLabel[c.category]
      : c.scope === "items"
        ? `${c.itemIds.length} menu pilihan`
        : "semua menu";
  return [per, what, c.onePerBill ? "maks. 1 per struk" : "", c.minSpend ? `min. ${rupiah(c.minSpend)}` : ""]
    .filter(Boolean)
    .join(" · ");
}
// What a receipt says about the guest's stamps (screen, text and bitmap print share it).
export const stampLines = (m?: Attached): string[] =>
  !m || !m.cards.length
    ? []
    : [
        ...m.cards.map(
          (c) =>
            `${c.name}: ${Math.min(c.stamps, c.needed)} dari ${c.needed} stamp${c.stamps >= c.needed ? ` · hadiah siap: ${c.reward}` : ""}`,
        ),
        ...(m.redeemed ? ["Hadiah stamp dipakai"] : []),
      ];
