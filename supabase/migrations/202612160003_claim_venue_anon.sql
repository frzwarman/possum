-- The one logged-out function: a receipt code (128 bits, unused) names the venue, so the guest page can show
-- "Takar x <venue>" before sign-in. It returns the venue's name and logo only, nothing about any guest, and nothing
-- for a code that is wrong or already used. Allowed by name in scripts/db-checks/qa-security.mjs.
grant execute on function public.claim_venue(text) to anon;
