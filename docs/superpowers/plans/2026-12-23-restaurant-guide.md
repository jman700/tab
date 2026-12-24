# Restaurant guide, PINs and partners: build plan

> **For agentic workers:** each task has one owner and its own files. Several agents share this checkout at the same time. Steps: write the failing test, build, run `npm test`, look at it in a browser, commit only your own files.

**Goal:** ship the design in `docs/superpowers/specs/2026-12-23-restaurant-guide-design.md` and fix the audit findings.
**Architecture:** static HTML pages + vanilla JS call named ops on `POST /api/tab` (`lib/tab/ops/*.js`, service role). New tables are in `supabase/migrations/20261224a_pins_partners_guide.sql`.
**Tech stack:** vanilla JS, Vercel functions, Supabase, node:test with an in-memory database.

## Global constraints
- Branch `restaurant-guide`. **Never push, never switch branches, never stash, never `git add -A`.** Commit with `git commit -m "..." -- <your paths>` (after `git add` for new files), ending with the line `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. If git reports a lock, wait and retry.
- **Touch only files your task owns.** Need a change elsewhere? Put it in your report. Exception: the shared files marked "append only".
- **Never contact the live database, Vercel or Supabase.** Test with `node scripts/dev-server.mjs <your port> --local` (sample data in `scripts/local/seed.mjs`) and `scripts/local/harness.mjs`. The server must be restarted after a change under `lib/`.
- Database access in `lib/` uses `sb()` with the methods in `scripts/local/backend.mjs`: no embedded selects. Check every relationship on the server; never trust a phone sent by the browser. Validate with the helpers in `core.js`. Never return a phone number other than the caller's own in guide, partner or share results.
- Never build HTML with inline `onclick` containing data. Use `data-*` + `addEventListener`, and `escHtml` for every value.
- Colours only through the CSS variables, so dark mode works (no hard-coded hex or `#fff` backgrounds in pages). Light mode: no dark buttons, no blues or blacks. Lucide icons via `icon()` / `data-icon`; no emoji, no text glyphs (`×`, `←`, `✓`, `›`) as icons. Minimum input font 16px (iOS zoom), touch targets 44px, a real `<label>` or `aria-label` on every control, dialogs trap and return focus.
- Pages load in this order: `theme.js` in head before the stylesheet; then `vendor/supabase` (only if needed), `config.js`, `auth.js`, `api.js`, `utils.js`, `ui.js`. No request to any third party.
- Copy: plain words, sentence case, no em dashes, say what happened and what to do.
- Prefer the simplest code that works; reuse helpers; no speculative options.
- Browser checks: `node scripts/local/shot.mjs <out.png> <url> --as 5550100001 [--dark] [--full] [--js "..."]` (hidden Chrome at 390px; prints errors and third-party requests). Save screenshots in your scratch folder and LOOK at every one with Read, light and dark. Do not use the Claude in Chrome tools, the browser pane or computer-use, and never minimise, move or resize windows. Stop every server you started.
- Signing in for tests: `t.login(phone)` in the harness, `/dev/login?as=5550100001&to=/guide` in the browser. Task 1 keeps `mintToken(phone, version = 1)` and treats a missing `user_secrets` row as version 1.

## Shared contracts

### Sessions (task 1 owns; everyone relies on it)
- Account token: `{ p: phone, v: session_version }`. Bill token: `{ p: phone-or-@guest, b: bill_id }`. `ctx.phone`, `ctx.billScope` (null or bill id).
- The router refuses any op for a bill-scoped session except an allow-list, and only for that bill. `needRealUser(ctx)` refuses bill-scoped sessions with code `needs_account`.
- `lib/tab/partners.js`: `getPartner(phone) -> Promise<{ phone, name } | null>` (accepted link only). Already created as a working helper.
- Browser: `Auth.getUser()` keeps its shape `{ name, phone, fingerprint }`. `Api.call(op, args) -> { data, error: { code, message } }`. On `/bill/<id>` `Api` and `Auth` use the bill session if there is no account session.

### Partner and session ops
| op | args | returns |
|---|---|---|
| `session_check` (public) | `phone, fingerprint` | `{ state: 'new' \| 'pin' \| 'choose' \| 'code' }` |
| `session_login` (public) | `phone, pin, fingerprint` | `{ token, user: { name, phone } }`; errors `wrong_pin`, `locked` (message says when) |
| `session_signup` (public) | `phone, name, pin, questions: [{ q, a }] x2, fingerprint, code?` | same; covers new accounts and existing ones choosing a first PIN |
| `pin_questions` (public) | `phone` | `{ questions: [text, text] }` (the same made-up-but-stable pair for unknown phones) |
| `pin_reset` (public) | `phone, pin, answers: [a, a]` or `phone, pin, code, questions` | `{ token, user }` |
| `pin_change` | `pin, new_pin` | `{ token }` |
| `questions_save` | `pin, questions` | `{ ok }` |
| `session_guest` (public) | `bill_id, name` | `{ token, user }` bill-scoped new guest |
| `session_pick` (public) | `bill_id, guest_id` | bill-scoped; refuses the owner with `owner_must_sign_in` |
| `admin_pin_reset` | `phone` | `{ code, expires_at }` (code shown once) |
| `partner_get` | | `{ partner: { name } \| null, incoming: [{ id, name }], outgoing: [{ id, name }] }` |
| `partner_request` | `phone` | `{ ok }`; `partner_answer` `id, accept`; `partner_unlink` |

### Guide ops (task 4 owns). `me` / `partner` are always from the caller's side.
```
Scores    = { me: int|null, partner: int|null }
PlaceCard = { id, name, cuisine, neighborhood, price_level, michelin, blurb, photo_url|null, scores: Scores, visits_count, last_visited_on|null, want: { me: bool, partner: bool }, mine: bool }
Rating    = { score: int|null, note: string|null, note_private: bool, again: bool|null, entered_by_other: bool }
Photo     = { id, url, mine: bool, dish_id|null }
```
| op | args | returns |
|---|---|---|
| `guide_home` | `city_id?` | `{ me: { name }, partner: { name }\|null, city: { id, name, region }, cities: [{ id, name, region }], top: PlaceCard\|null, been: PlaceCard[], want: PlaceCard[], disagree: [{ restaurant_id, restaurant, dish: string\|null, photo_url, scores, gap }], catalog_count }` |
| `cities_list` | | `[{ id, name, region, mine: bool, count }]` |
| `city_add` | `name, region` | `{ id }` (adds to my cities; reuses an existing one) |
| `cities_set` | `ids` | `{ ok }` ordered |
| `places_search` | `city_id, q?, michelin?: bool, price?: int[], cuisine?, status?: 'been'\|'want'\|'new', offset?` | `{ rows: PlaceCard[] (30), total, cuisines: string[] }` |
| `place_get` | `id` | `PlaceCard & { address, phone, website, city, source_url, checked_on, rating: { me: Rating\|null, partner: Rating\|null }, dishes: [{ name, price, currency, photo_url, visit_id, rating: { me, partner } }], photos: Photo[], visits: [{ id, visited_on, people: ['me','partner'], dishes_count, has_receipt, bill_id\|null }] }` |
| `place_save` | `id?, city_id, name, cuisine, neighborhood, price_level, address, website, phone` | `{ id }`; edits only your own (or partner's) additions |
| `place_want` | `id, want` | `{ ok }` |
| `visit_get` | `id` | `{ id, restaurant: { id, name }, visited_on, people, currency, subtotal, tax, tip, total, bill_id, receipts: [{ path, url }], rating: { me, partner }, dishes: [{ id, name, price, quantity, photos: Photo[], rating: { me, partner } }], photos: Photo[], can_delete }` |
| `visit_save` | `id?, restaurant_id, visited_on, people: ['me','partner'], currency, subtotal, tax, tip, total, bill_id?, receipt_paths, rating: { me?, partner? }, dishes: [{ id?, name, price, quantity, rating: { me?, partner? }, photo_paths_add: [] }], photo_paths_add: [], photo_ids_remove: [] }` | `{ id, skipped: ['restaurant'\|dish name] }` (partner ratings they had already entered themselves) |
| `visit_delete` | `id` | `{ ok }` creator only |
| `visit_from_bill` | `bill_id` | `{ existing_visit_id\|null, restaurant_guess: { id, name }\|null, name, visited_on, currency, subtotal, tax, tip, total, receipt_paths, dishes: [{ name, price, quantity }] }` caller must be the owner or a guest |
| `guide_upload` | `kind: 'photo'\|'receipt'` | `{ path, token }` signed upload under the caller's own prefix |
| `photo_add` | `restaurant_id, paths` | `{ ok }`; `photo_remove` `id` |
| `tonight` | `city_id` | `[{ place: PlaceCard, reason }]` shuffled: wants first, then places both scored 8+, then one the partner loved |

### Share ops (task 6 owns)
`options = { include: 'been'|'want'|'both', dishes, photos, prices, notes: bool, whose: 'both'|'me', ids?: uuid[] }`
| op | returns |
|---|---|
| `share_create { city_id, title, options }` | `{ id, token }` |
| `share_mine` | `[{ id, token, title, created_at }]`; `share_revoke { id }` |
| `share_view { token }` (public) | `{ title, by: [names], city, places: [{ id, name, cuisine, neighborhood, price_level, michelin, photo_url, scores: { a, b }, notes: [{ by, text }], dishes: [{ name, price, scores: { a, b }, notes }] }] }` |
| `share_save { token, restaurant_id? }` | `{ added }` to my wants |

## Tasks

### 1. Sign-in, partners, profile, admin
**Owns:** `lib/tab/core.js`, `ctx.js`, `router.js` (others: append only their import), `ops/session.js`, `ops/admin.js`, `ops/partners.js`, `partners.js`, `index.html`, `profile.html`, `admin.html`, `privacy.html`, `js/auth.js`, `js/api.js`, `docs/security-model.md`, `scripts/smoke-test.mjs` (replace), `tests/session.test.mjs`, `tests/partners.test.mjs`, `tests/rules.test.mjs`.
- [ ] Everything in "Sessions" and "Partner and session ops". Old v1 tokens are rejected. `session_resume` only accepts an `@guest_` id that is already on the given bill. A bill-scoped session must never write `device_fingerprint`. A fingerprint counts as recognised only if it belongs to exactly one phone.
- [ ] Port the old smoke test's authorization checks to `tests/rules.test.mjs` on the local harness; delete `scripts/smoke-test.mjs`.
- [ ] Pages: sign in (Option B look), create PIN with questions, forgot PIN, profile (name, payment methods, partner card, change PIN, questions, theme switch, sign out), admin (reset PIN with the code shown once, and existing features). Update `privacy.html` for PINs, partner sharing, guide data and photos.
- [ ] After sign-in, bills claimed as an `@guest_` on this device merge into the account (op `guest_merge { bill_id, bill_token }`).
- [ ] Tests: a picked session cannot call `bills_mine`, `me` for profile data, `bill_status`, or another bill; the sixth wrong PIN is refused even if right; reset invalidates old tokens; unrecognised device on an existing account gets `code`; a third person cannot link to someone already linked; partner ops never return a phone.

### 2. Bills
**Owns:** `lib/tab/ops/bills.js`, `bill.html`, `setup.html`, `dashboard.html`, `js/utils.js`, `js/user-search.js`, `js/receipt-scan.js`, `api/parse-receipt.js`, `api/exchange-rate.js`, `css/style.css` (existing rules), `scripts/local/fixtures/parse-receipt.json`, `tests/bills.test.mjs`, `tests/math.test.mjs`.
- [ ] Produces `js/receipt-scan.js`: `ReceiptScan.scan(files, onProgress) -> Promise<{ items: [{ name, price, quantity, discount }], tax_items: [{ label, amount }], tip: { amount, percentage }|null, discount, currency, restaurant, tax_included, failed: int }>` combining **all** photos, and `ReceiptScan.upload(kindArgs, blob)`.
- [ ] Audit fixes B1 to B16 below.
- [ ] Finished bill shows "Save to your guide" -> `/log?bill=<id>` (or "In your guide" -> the visit). `/setup?visit=<id>` starts a bill from `visit_get`.
- [ ] Dashboard: bottom bar, Bills and Groups views driven by `?tab=`, dark mode, icons.

### 3. Groups
**Owns:** `lib/tab/ops/groups.js`, `group.html`, `recap.html`, `api/parse-expense.js`, `js/groups.js`, `js/balance.js`, `scripts/local/fixtures/parse-expense.json`, `tests/groups.test.mjs`.
- [ ] Audit fixes G1 to G9 below. Uses `ReceiptScan` from task 2.

### 4. Guide API
**Owns:** `lib/tab/ops/guide.js`, `lib/tab/guide/*.js`, `tests/guide.test.mjs`; may append sample guide rows to `scripts/local/seed.mjs`.
- [ ] Every guide op above. Tests: strangers see nothing; partner sees solo visits; unlink rules; entering for a partner never overwrites their own; `disagree` threshold and order; private path prefixes; a user-added place is invisible to others; two people saving the same visit do not erase each other's ratings.

### 5. Guide pages
**Owns:** `guide.html`, `places.html`, `place.html`, `log.html`, `visit.html`, `tonight.html`, `css/guide.css`, `js/guide.js`.
- [ ] Build from the Option B screens, plus "Where you two disagree" on the guide home, cities, search and filters, add a place, and empty states.

### 6. Sharing
**Owns:** `lib/tab/ops/share.js`, `share.html`, `shared.html`, `js/share-image.js`, `js/share-pdf.js`, `css/share.css`, `tests/share.test.mjs`.
- [ ] Share ops, choose-what-to-send page, public list page, JPG and PDF made on the phone, `navigator.share({ files })` with a download fallback.

### 7. Orlando list
**Owns:** `data/orlando.json`, `scripts/build-seed.mjs`, `supabase/migrations/20261224b_orlando_seed.sql`.
- [ ] 120 to 150 open restaurants, each with a source and the date checked.

## Audit fixes
**Bills.** B1 inline `onclick` with names breaks for O'Brien and allows script injection (`bill.html:621, 1794`). B2 editing a no-tip bill resets it to 20% (`setup.html:272`); a fixed-dollar tip is stored only as a percentage (`:935, 980`). B3 multi-photo scan reads tax, fees, tip and discount from photo 1 only (`:554, 598-670`). B4 tax-included bills never charge fees (`setup.html:801`, `js/utils.js` getBillTaxLines) and tax-included cannot be turned off. B5 long receipts may be cut off at `max_tokens: 1024` in `api/parse-receipt.js`; detect truncation. B6 editing reopens a closed bill (`bills.js:146`), Edit shows after closing (`bill.html:1113`), Reopen hidden until reload (`:582`), finalized groups not enforced for claims, saves and payers. B7 stale totals: refetch on visibility, online and pageshow; guest and claim changes refresh everything (`:2034-2051`). B8 failures ignored: unclaim (`:964`), remove guest (`:1068`), item edit (`:673`). B9 "+ Add payer" saves a blank payer at once (`:1460`), stale mismatch warning (`:1475`), paid people still see Pay (`:1801`). B10 party-of-2 breakdown wrong (`:1842, 1905`) and "Claim for" uses the owner's headcount (`:709`). B11 currencies without an exchange rate fail silently (`setup.html:808, 431`). B12 placeholder guests hit dead ends (`dashboard.html:173`), any load failure bounces to the dashboard (`bill.html:525`). B13 setup has no draft or leave warning, photos cannot be removed (`:504-548`), buttons dead until groups load (`:245, 255`). B14 Closed accordion gets double listeners (`dashboard.html:213, 287`); search hits hide inside collapsed Closed. B15 inputs under 16px (`css/style.css:480`), missing labels, keyboard access and dialog focus. B16 cents: shares must add up to the bill total exactly (largest remainder), tested.
**Groups.** G1 a foreign-currency settlement records the debtor's whole balance (`group.html:1712-1719`). G2 a settlement cannot be deleted (add op `settlement_delete`: payer, payee, or group owner). G3 partly claimed group bills over-credit the payer (`:553-563`). G4 member removal ignores bill claims (`groups.js:91`). G5 group scan ignores tip and discount (`:1980`). G6 quick entry treats "me" as the first member (`api/parse-expense.js:64`, `group.html:1290`). G7 recap mixes currencies (`recap.html:107-134`), missing rates (`group.html:597`). G8 placeholder dead end (`group.html:276`), names in inline handlers. G9 dark mode, icons, labels, 16px inputs.

## Review focus
1. Two people save ratings on the same visit at the same time: both survive.
2. Names with apostrophes, accents or markup: shown as typed, never run.
3. Photos fail to upload on a weak connection: the visit still saves and says which photo failed.
4. A place with no photo, no price and one rating: still looks finished.
5. The link holder of a revoked or bad share link: sees a plain message, no data.

## Release
Integration check by the lead (all tests, whole-flow browser run in light and dark, security review), then: apply the two migrations (additive), merge to `main`, push, verify live, update `HANDOFF.md` and `CLAUDE.md`.
