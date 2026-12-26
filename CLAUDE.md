# Tab — Bill Splitter

## What This Is
Real-time bill splitter plus a restaurant guide. Upload a receipt → Claude Vision parses items → share link → everyone claims their items. The guide keeps visits, dishes, ratings from both partners, notes, photos and receipts per city, and shares lists as a link, JPG or PDF.

## Stack
- Frontend: Vanilla HTML/CSS/JS, no framework
- Database + Realtime: Supabase (schema: `tab`, project: `xittuxwilxmzzawjdivd.supabase.co` — the shared "JSE" project, migrated 2026-07-19 off the free-tier `fcscdimjhycxgstnzucd` project which kept auto-suspending from inactivity. Old project kept intact as a backup, not in active use.)
- Hosting: Vercel (auto-deploy from main)
- OCR: Claude Vision API via Vercel serverless (`api/parse-receipt.js`)
- Storage: Supabase `receipts` bucket (**private**; signed URLs only)
- Data access: the browser NEVER touches the database. All reads/writes go through `POST /api/tab` (`api/tab.js` ->
  `lib/tab/*`, service-role key in env). See `docs/security-model.md` (C1 lockdown, 2026-10-22).

## Pages
| File | Route | Purpose |
|------|-------|---------|
| `index.html` | `/` | Sign in with phone + PIN, first PIN, forgot PIN |
| `dashboard.html` | `/dashboard.html` | Active + closed bills, admin link |
| `setup.html` | `/setup` | Create/edit bill, multi-photo receipt upload |
| `bill.html` | `/bill/:id` | Claim items, summary, Venmo pay button |
| `admin.html` | `/admin` | Accounts + bill guests management |
| `profile.html` | `/profile` | Name, payment handles, PIN, security questions, partner, theme |
| `guide.html` | `/guide` | Guide home: top table, been there, where you two disagree, want to try |
| `places.html`, `place.html` | `/places`, `/place/:id` | City list with filters, one restaurant |
| `log.html`, `visit.html` | `/log`, `/visit/:id` | Log or edit a visit, read one |
| `tonight.html` | `/tonight` | Picks from Want to try: filters, one veto each per night, planned nights with add to calendar |
| `map.html` | `/map` | Pins for been there and want to try; OpenStreetMap pictures load only after "Show map" |
| `insights.html`, `review.html` | `/insights`, `/review` | Taste match, spending; year in review with a shareable picture |
| `share.html`, `shared.html` | `/share`, `/r/:token` | Make and manage shared lists, public view |

## Key Files
- `js/api.js` — browser client for `/api/tab` (`Api.call`, `Api.pub`), realtime ping helper
- `api/tab.js`, `lib/tab/` — the data API: router, authorization (`ctx.js`), ops (`ops/*.js`)
- `js/config.js` — public Supabase URL + anon key; used ONLY for Realtime Broadcast pings and signed receipt uploads
- `supabase/migrations/20261022a_tab_lockdown.sql` — drops `public_all`, revokes anon/authenticated, private bucket (apply AFTER deploy)
- `scripts/` — `dev-server.mjs` (`--local` = in-memory sample data), `local/` (test harness, headless screenshots), `build-seed.mjs` (Orlando list), guards. Tests: `npm test`
- `lib/sw-template.js`, `api/sw.js` — service worker (`/sw.js`): app files and guide photos open from the phone
- `js/auth.js` — session management, `updateLocalUser()`
- `js/links.js`, `js/place-card.js` — restaurant page buttons (directions, call, website, reserve, menu, ride, Instagram) and the share picture
- `js/geo.js`, `js/calendar.js`, `js/insights.js` — distance on the phone only, .ics files, insights pages
- `scripts/data/place-links.json`, `place-coords.json` + `scripts/import-links.mjs`, `scripts/geocode.mjs --sql` — one-time data for the shared list; both print SQL and never connect to a database
- `js/motion.js`, `css/motion.css` — page transitions, button and sheet motion; off with "reduce motion"
- `js/utils.js` — `fmt`, `fmtCurrency`, `getPersonShare`, etc.
- `css/style.css` — full design system
- `supabase-schema.sql` — full schema + all migration comments
- `api/parse-receipt.js` — Claude Vision OCR with JSON fallback

## Auth Model
Phone + PIN (4 to 6 digits, hashed in `tab.user_secrets`, tries limited). No email or SMS, by choice. Forgot PIN: two security
questions, then a one-time code from Admin. An account from before PINs chooses its first PIN with no code (Antonio's decision); an admin account needs a code or the admin key.
`session_login` returns an HMAC token (`tab_token`) checked against `session_version` on every request; the server takes the
phone from the token, never from a request body. Someone opening a bill link needs no PIN and gets a session for that bill only
(allow-list `BILL_OPS` in `lib/tab/router.js`). Partners (`tab.partner_links`) see each other's visits; unlinking ends that.
Bill UUID in the share link = capability; owner/guest/admin/group-member checks per op. Admin also needs `TAB_ADMIN_KEY`.
Env vars: `TAB_SUPABASE_URL`, `TAB_SUPABASE_SERVICE_KEY`, `TAB_SESSION_SECRET`, `TAB_ADMIN_KEY`, `ANTHROPIC_API_KEY`.
Never add `db.from(...)` to browser code (`node scripts/check-no-direct-db.mjs`).

## Venmo Integration
- Payer sets Venmo handle in profile
- Owner designates bill payer via `bills.paid_by_phone`
- Pay button: `venmo://paycharge?txn=pay&recipients=HANDLE&amount=X&note=BILLNAME`

## Migrations Run (all in `supabase-schema.sql`)
```sql
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'USD';
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS receipt_urls TEXT[] DEFAULT '{}';
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS paid_by_phone TEXT;
-- tab.users table with RLS
```


## SESSION START
At the start of every session: read `HANDOFF.md` and `.claude/memory/*.md` before doing anything else. These files contain the current project state and exact next step. Do not rely on git log or assumptions — read the files.

## Migration rules (Supabase default privileges, 2026-10-22 / 2026-10-30)

New tables, functions and views get NO browser-role access by default any more. Every new migration must:

- **table:** `enable row level security` + explicit minimal `grant ... to authenticated` (anon only for public-by-design data) + `grant all ... to service_role` (+ sequences).
- **function:** `revoke execute ... from public, anon, authenticated`, then grant only what is needed; `set search_path`.
- **view:** `with (security_invoker = on)` - re-state it on every `create or replace view`.

Copy-paste template and details: `docs/MIGRATION_RULES.md`. Enforced for migrations dated on/after 2026-10-22 by `scripts/check-migration-rules.cjs` (`node scripts/check-migration-rules.cjs`).
