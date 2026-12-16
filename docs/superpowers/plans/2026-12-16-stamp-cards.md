# Stamp cards and guest page — implementation plan

> For agentic workers: execute task by task (superpowers:executing-plans). Checkbox steps.

**Goal:** managers define stamp cards, the cashier attaches a guest's phone number at payment, stamps and rewards flow to the
guest, and guests see them on a public page.

**Architecture:** server logic lives in new SECURITY DEFINER RPCs plus tables (no change to `apply_operation`): the stamp is
credited by `attach_member` after the paid order has synced, online only. Rewards are saved discounts (`stamp:<cardId>`)
that `save_stamp_card` writes into `restaurants.settings.discounts`, so the existing discount path prices them. The guest
page uses its own Supabase client (own storage key) so a guest session never touches the staff session.

**Tech stack:** Postgres (PGlite checks in `scripts/test-db.mjs`), React + TanStack Router, Dexie, `qrcode` (new dependency,
QR drawing only), native `BarcodeDetector` for scanning.

**Spec:** `docs/superpowers/specs/2026-12-16-stamp-cards-design.md`

## Global constraints

- UI copy in Bahasa Indonesia; Figma tokens (Plus Jakarta Sans, ink #1B1D21, lime #D3F26A) via existing CSS variables.
- Payment never waits on loyalty; offline disables "Add number" ("Member butuh internet").
- Guests never reach staff data: authenticated role keeps SELECT-only table grants; guest RPCs read only the caller's rows.
- Phone normalised to digits with `62` prefix (08…, 62…, +62… all accepted), 9–14 digits.
- Claim codes: 128-bit random, stored hashed, burned on claim. First claim wins.
- No `apply_operation` edits; do not touch the QA-run tree files beyond those listed.

## Review focus

- Same payment attached twice (outbox replay, double tap) must not stamp twice.
- Refund/void of a stamped order takes the stamp back; a refunded redeemed order returns the stamps.
- Wrong or too-short phone number, number with spaces/dashes/+62.
- Guest A cannot read guest B's card or history; an anonymous caller reads nothing.
- Card ended or outside its dates earns nothing; one-stamp-per-bill vs one-per-drink counts.

## Files

- Create `supabase/migrations/202612160001_stamp_cards.sql`, `scripts/db-checks/qa-stamps.mjs`
- Create `src/domain/stamps.ts`, `tests/unit/stamps.test.ts`
- Create `src/features/discounts/StampCards.tsx` (list + form + preview), modify `src/features/discounts/Discounts.tsx` (tabs)
- Create `src/features/pos/MemberDialog.tsx`; modify `src/features/pos/Pos.tsx`, `src/features/pos/DiscountDialog.tsx`
- Modify `src/features/orders/Receipt.tsx`, `src/features/orders/receipt-image.ts`, `src/lib/printer.ts` (stamp line, QR)
- Create `src/guest/` (`GuestApp.tsx`, `client.ts`, `guest.css`); modify `src/main.tsx` (route outside the staff shell)
- Modify `scripts/test-db.mjs` (register the new check)

### Task 1: Migration and server rules

**Interfaces — Produces (SQL):** tables `stamp_cards`, `members`, `stamp_entries`, `claim_codes`;
`save_stamp_card(card jsonb) returns jsonb` (owner/manager, audit event, upserts discount `stamp:<id>` in settings, bumps catalog_at);
`list_stamp_cards() returns jsonb` (owner/manager/cashier); `lookup_member(phone text) returns jsonb` (staff: `{name, phone, cards:[{id,name,stamps,needed,reward}]}`);
`attach_member(order_id uuid, phone text) returns jsonb` (staff, order must be paid on the server; `{stamps, claimUrlCode, cards:[…]}`);
trigger `orders` status → void/refunded writes `reverse` entries;
guest: `my_cards()`, `my_history()`, `claim_member(code text)`, `delete_my_data()`.

- [ ] Write `qa-stamps.mjs` checks first (Review focus items) and run to see them fail.
- [ ] Implement the migration; RLS on the new tables (members select where `user_id=auth.uid()` or staff role; no write grants).
- [ ] `revoke all … from public, anon` on every new function; grant execute to `authenticated` only where listed.
- [ ] Run `pnpm test:db`; all prior checks plus the new ones pass.
- [ ] Commit.

### Task 2: Domain helpers

**Produces:** `normalizePhone(raw: string): string | null`, `stampRuleText(card: StampCard): string`, types `StampCard`, `MemberState`.

- [ ] Test names: `normalizes 0812-3456 7890 to 6281234567890`, `accepts +62 and 62`, `rejects 8 digits and letters`.
- [ ] Implement; run `pnpm vitest run tests/unit/stamps.test.ts`; commit.

### Task 3: Manager "Stamp cards" tab

**Consumes:** `list_stamp_cards`, `save_stamp_card`. **Produces:** `<StampCards />`.

- [ ] Discounts page gets tabs Diskon / Kartu stamp; list per Figma (name, earn, reward, rules, valid, status, members).
- [ ] New/edit form with the fields and the live "On the cashier tablet" preview and example order; save disabled offline.
- [ ] Unit test for `stampRuleText`; screenshot check against Figma frame 551-16712; commit.

### Task 4: Till — Add number, reward, attach

**Consumes:** `normalizePhone`, `lookup_member`, `attach_member`. **Produces:** `<MemberDialog />`, local pending-attach queue (`db.meta` key `pending-members`).

- [ ] Payment sheet: "Add number" (type or scan QR via `BarcodeDetector`); disabled when offline.
- [ ] After lookup, a waiting reward shows in the discount list (`stamp:<id>` discounts are hidden otherwise).
- [ ] After payment syncs, call `attach_member`; failures stay in the pending queue and retry in the sync loop.
- [ ] Tests: queue retry and phone normalisation; commit.

### Task 5: Receipt

- [ ] Screen receipt, text print and bitmap print show "Stamp x dari y" and a QR (claim link) when a member is attached.
- [ ] Test the text receipt lines; render one bitmap and look at it; commit.

### Task 6: Guest page

**Consumes:** guest RPCs, own client (`storageKey: "takar-guest"`).

- [ ] Invoke the design skills first (design-taste-frontend, impeccable, hallmark, emil-design-eng, ui-ux-pro-max), then build: sign in (Google), claim (receipt code from QR link or pasted), card, history, member QR, delete my data.
- [ ] Route `/kartu` handled before the staff shell mounts; mobile first; check at 375 px.
- [ ] Commit.

### Task 7: Verify

- [ ] `npx tsc --noEmit -p .`, `pnpm vitest run` (stamp and printer tests), `pnpm test:db`, `pnpm build`.
- [ ] security-review pass on the migration; list what the owner must do (Google OAuth client, redirect URLs, `supabase db push`, deploy).
