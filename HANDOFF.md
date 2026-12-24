# Tab: Session Handoff

## Status: LIVE since 2026-12-23
The restaurant guide, PIN sign-in, partner linking, sharing and the audit fixes are on `main` and at tab-gray.vercel.app.
Migrations `20261224a` to `20261224e` are applied to live (bills, people and claims checked unchanged; 150 Orlando places in).
Locations (`20261225a`, `20261225b`, 14 extra addresses) applied to live and published 2026-12-24. Motion across the whole app published the same day.
Design: `docs/superpowers/specs/2026-12-23-restaurant-guide-design.md`. Contracts: `docs/superpowers/plans/2026-12-23-restaurant-guide.md`.
Security: `docs/security-model.md`.

**Next step:** Antonio asks everyone to sign in and choose a PIN soon (Admin, "No PIN yet", shows who has not). Then try the share
sheet and the payment buttons on a real phone.

## Good to know
- Accounts from before PINs choose their first PIN with no code (his decision). Admin accounts and deleted accounts that still own bills need one.
- Friends on a bill link need no PIN. Their session opens that one bill only.
- Codes and the admin key share the recovery try limit; an admin key of 20 characters or more works even while that is locked.
- Local work never touches live data: `node scripts/dev-server.mjs 3000 --local`, then `/dev/login?as=5550100001&to=/guide`.
  Screenshots without opening a window: `scripts/local/shot.mjs`. Tests: `npm test`.
- The local sample data includes Papa Llama, which has closed. The real list does not.
- Restaurants can have several locations (`tab.restaurant_locations`, design in `docs/superpowers/specs/2026-12-23-restaurant-locations-design.md`).
- Motion lives in `js/motion.js` (in `<head>`, before the styles) and `css/motion.css` (last stylesheet). Content settles in when it replaces a
  `.skeleton` or loses `hidden`; later refreshes never move. New pages need both files and `<i id="page-end" hidden></i>` before `</body>`.
- Pages open from the phone. `/sw.js` is made by `api/sw.js` from `lib/sw-template.js` with a hash of every page, script, style and font, so a deploy
  needs no version bump; people get it on the next page they open. `js/api.js` keeps the last copy of each screen (`Kept`): use `Api.feed` to draw it
  first and correct it after. A new write op that makes a kept screen wrong goes in `SPOILS`. Signing out clears copies and photos.
- To change the Orlando list, edit `data/orlando.json` or `data/orlando-locations.json`, then run `node scripts/build-seed.mjs`.

## Supabase
- Project `xittuxwilxmzzawjdivd` (shared "JSE", Postgres 17), schema `tab`, private bucket `receipts` (signed links only).
- The C1 lockdown migration (`20261022a`) is applied: the browser has no direct database access.
- The old free-tier project `fcscdimjhycxgstnzucd` is an untouched backup.

## Known limits
- Contact Picker is not available on iOS (Apple limitation).
- COP, CLP, PEN, ARS and AED have no published exchange rate, so those bills stay in their own currency.
- Not tried on a real phone yet: the share sheet, "Text it", payment apps opening.
