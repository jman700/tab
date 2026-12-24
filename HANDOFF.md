# Tab: Session Handoff

## Status (2026-12-23)
Branch `restaurant-guide` holds the restaurant guide, PIN sign-in, partner linking, sharing, and fixes for every finding
of the app audit. Design: `docs/superpowers/specs/2026-12-23-restaurant-guide-design.md`. Contracts, audit items and
release steps: `docs/superpowers/plans/2026-12-23-restaurant-guide.md`. Security: `docs/security-model.md`.

**Release order. The migrations are additive, and the code fails without them:**
1. Apply to live, in this order: `20261224a` (tables), `20261224b` (150 Orlando places), `20261224c` (fixed tip), `20261224d` (visit functions), `20261224e` (bill safety: locking, deleted ids, daily AI limits).
2. Check RLS and grants on the new tables and functions (service_role only).
3. Merge to `main` and push (Vercel deploys by itself).
4. Antonio signs in with the admin key as the one-time code, chooses a PIN, then sends each person a code from Admin ("Text it").

## Good to know
- Every account from before PINs needs a one-time code. Old device ids prove nothing: the old app wrote them for anyone who picked a name.
- Friends on a bill link need no PIN. Their session opens that one bill only.
- Codes and the admin key share the recovery try limit; an admin key of 20 characters or more works even while that is locked.
- Local work never touches live data: `node scripts/dev-server.mjs 3000 --local`, then `/dev/login?as=5550100001&to=/guide`.
  Screenshots without opening a window: `scripts/local/shot.mjs`. Tests: `npm test`.
- The local sample data includes Papa Llama, which has closed. The real list does not.
- To change the Orlando list, edit `data/orlando.json`, then run `node scripts/build-seed.mjs`.

## Supabase
- Project `xittuxwilxmzzawjdivd` (shared "JSE", Postgres 17), schema `tab`, private bucket `receipts` (signed links only).
- The C1 lockdown migration (`20261022a`) is applied: the browser has no direct database access.
- The old free-tier project `fcscdimjhycxgstnzucd` is an untouched backup.

## Known limits
- Contact Picker is not available on iOS (Apple limitation).
- COP, CLP, PEN, ARS and AED have no published exchange rate, so those bills stay in their own currency.
- Not tried on a real phone yet: the share sheet, "Text it", payment apps opening.
