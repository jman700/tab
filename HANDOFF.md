# Tab: Session Handoff

## Status: LIVE since 2026-12-23
The restaurant guide, PIN sign-in, partner linking, sharing and the audit fixes are on `main` and at tab-gray.vercel.app.
Migrations `20261224a` to `20261224e` are applied to live (bills, people and claims checked unchanged; 150 Orlando places in).
Design: `docs/superpowers/specs/2026-12-23-restaurant-guide-design.md`. Contracts: `docs/superpowers/plans/2026-12-23-restaurant-guide.md`.
Security: `docs/security-model.md`.

**Next step:** Antonio opens Admin (`TAB_ADMIN_KEY`, visible in Vercel, Environment Variables), filters "No PIN yet" and texts each
person a one-time code. Then try the share sheet, "Text it" and the payment buttons on a real phone.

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
