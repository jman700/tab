# Tab: Session Handoff
## 2026-12-26: "elevate" set (branch `elevate`)

Built by five agents and merged: restaurant page buttons + order again / skip next time + share picture; occasion tags; planned nights with add to calendar; Tonight filters and veto; near me; /map; /insights (taste match, spending); /review; "haven't been back" on the guide; home screen card (`Install` in js/ui.js).

Going live needs, in this order: migrations `20261226a_place_links`, `20261226b_plans_occasions`, `20261226c_coordinates`; then the SQL from `node scripts/import-links.mjs` and `node scripts/geocode.mjs --sql`; then the code. Code deployed before 20261226b breaks logging a visit.

Known gaps: 38 places have no coordinates (list in place-coords run; add by hand to the JSON), 43 have no booking link, 63 booking links refuse automated checks so were confirmed from search results only. Uber/Lyft destination fill-in, .ics opening and the share sheet are not tried on a real phone.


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

## 2026-12-26: usability pass (whole app)
Three testers used every screen on local sample data; about 90 findings, most fixed in one commit. Highlights: visit totals now count dish prices, decimal commas, empty visit asks first, "Visit saved" messages, back returns to the list you came from with filters kept in the address, the chosen city is remembered per phone, a first added city keeps the starting city, Forgot PIN routes accounts with no PIN to the right step, "Confirm" hidden while passing the phone, zero-total bills refused, "Bill saved, send the link" card, Remind carries the number, map pins group into count circles, share buttons lock while the preview updates, planned nights: "How was it?" with "Didn't go", past times refused.
Left open (need a decision or a schema change): guests cannot mark "I paid"; no "split what is left with everyone"; a place you added cannot be deleted; white text on the gold buttons is about 3.2:1 contrast; group.html Remind has no recipient; review top favorite only looks at the server's top five (lib/tab/guide/stats.js); signed-out "save this list" lands on a plain sign-in page.
