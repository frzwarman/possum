# Stamp cards and the guest page — design

Date: 2026-12-16. Status: awaiting approval. Source of truth for the staff screens is the Figma file TAKAR POS
(frames "Manager 8 · Stamp cards", node 551-16528, and "Cashier 8 · Stamp card"). The guest page has no Figma frame; it is
designed from the same system.

## Intent

Ziggy wants guests to come back. A guest collects a stamp for each qualifying purchase; a full card turns into a reward
(a free drink, for example) that the cashier redeems in one tap. The owner sets the rules once, without touching the
cashier app. The guest sees their card and history on their own page.

## Goals

- Manager sets up stamp cards in Discounts → "Stamp cards" tab, as in Figma: name, earn per drink or per amount,
  stamps needed, valid dates, what counts (any item, a category, some items), rules (minimum spend, one stamp per bill,
  reward needs a manager's approval), reward, with a live preview of the cashier tablet. Saving puts it live at the till.
- Cashier, after the payment is approved, taps **Add number** on the payment sheet and types the guest's phone number
  (or scans the guest's QR). A new number starts a card. The stamp counts when the payment is confirmed; the receipt shows
  it. When a card is full, the reward is in the cashier's discount list and applies with one tap like any discount.
- Guest signs in on a public page (Google; email link when email is set up), claims their number with the QR on a receipt,
  then sees stamps toward each card and their purchase history. The guest page has its own QR (member code) the cashier can scan.
- Payment never depends on this. Offline, or if the lookup fails, "Add number" is disabled ("Member butuh internet") and
  the sale goes through as normal.

## Non-goals (v1)

SMS or WhatsApp codes, push notifications, points or tiers, several outlets, ordering from the guest page, the cashier
moving stamps between numbers (the manager can do it later, not in v1), paper cards.

## Anti-goals (a failure even if it technically works)

- A stamp without a real, paid order.
- Anyone being able to read a stranger's purchase history by typing their phone number.
- Loyalty slowing down or blocking a payment.
- A guest account reaching any staff data.

## Constraints

- Stack as is: React PWA, Supabase (same project, same hosted DB), Cloudflare static hosting, Bahasa Indonesia UI.
- The till is offline-first for everything except this feature; the stamp credit is online-only on purpose.
- Stamps are tied to the phone number (Figma note: "not to a device or a plastic card").
- Phone numbers are personal data (UU PDP): a short privacy line on first sign-in, manager-only member list, and a way for
  a guest to ask for their data to be deleted.
- Supabase's built-in email sending is rate-limited on the free plan, so Google sign-in is the primary route and the email
  link needs the owner's own SMTP before it is relied on.

## Approaches considered

How a guest proves a number is theirs (picked in conversation):
1. SMS code at sign-up: strongest, costs per message, needs an SMS provider. Not chosen.
2. **Chosen:** Google/email sign-in, then claim the number with a one-time code carried by the QR on a receipt. Free;
   you must hold a receipt for a purchase made with that number. A lost phone is reset by staff.
3. Phone number only, no check: leaks purchase history. Rejected.

## Design

**Data (new tables, all keyed by restaurant):**
- `stamp_cards`: id, name, earn kind (`drink` | `amount`) and amount step, stamps needed, valid from/to, scope
  (`any` | category | item ids), min spend, one-per-bill, reward (a discount definition: free item or amount), reward
  needs approval, active.
- `members`: id, phone (normalised, unique per restaurant), name, `user_id` (null until claimed), created at.
- `stamp_entries`: member, card, order id, quantity (+earn, −redeem), kind (`earn` | `redeem` | `reverse`), at.
  Unique on (card, order, kind) so a payment replayed from the outbox cannot stamp twice. Balance = sum.
- `claim_codes`: random 128-bit code (stored hashed), member, order, used at. The receipt QR holds a link with the code.
  A successful claim sets `members.user_id` and burns all codes for that member.

**Server (all inside the existing `apply_operation` and new RPCs):**
- `stampcard.save` / `stampcard.end` operations, manager or owner only, in the audit log.
- `payment.record` gains an optional `member` (`{phone}`) and `redeem` (card id). In the same transaction it upserts
  the member, writes earn entries for every active card the order qualifies for, writes the redeem entry after checking the
  balance, and returns the member's stamp state for the receipt. A refund or void writes `reverse` entries.
- `lookup_member(phone)`: staff only, online; returns name, stamps per card, rewards waiting, so the till can show
  "Budi, 5 of 8" and add the reward to the discount list before payment.
- Guest RPCs (`authenticated`, guest users only): `my_cards()`, `my_history()`, `claim_member(code)`, `delete_my_data()`.
  Guests have no membership row, and every table keeps its membership-based policy, so a guest reads nothing else.
  Every existing security-definer function must reject non-members (the existing `pnpm test:db` security checks cover
  this and are extended).

**Till:** payment sheet gets "Add number" (type, or scan the guest QR); the discount list shows a waiting reward as a saved
discount (redeem recorded on payment). Phone input accepts 08…, 62… and +62…; normalised to digits with 62.

**Receipt:** a stamp line ("Stamp 5 dari 8") and a QR to the guest page with the claim code, on the screen receipt, the text
print and the bitmap print (`receipt-image.ts`). No QR when no member was attached.

**Guest page:** public route (`/kartu`) outside the staff shell, mobile first, Bahasa Indonesia, Takar tokens (Plus Jakarta
Sans, ink, lime), designed with the design skills. Screens: sign in; claim (scan or paste the receipt code, then confirm
the number); card (stamp grid per card, reward status, member QR); history; delete my data.

## Calls I made (check these)

- Offline: the member step is disabled, never queued, so stamps always reach the guest straight away.
- Reward appears once the number is on the order (cart or payment sheet), applied through the normal discount path, so
  reports count it as a discount.
- A number's first claim wins; a different Google account cannot take it over without staff.
- Google first, email link later; the owner sets up the Google OAuth client and redirect URLs in Supabase.
- Stamp rules are their own table, not part of `settings.discounts`, because members and stamp entries must reference them.

## Left to the builder

Exact table and column types, RLS policies, the QR library (use one already installed if there is one), screen layouts
within the Figma system, the stamp-card list columns, error and empty states, the e2e flow.
