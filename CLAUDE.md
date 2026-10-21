# Tab — Bill Splitter

## What This Is
Real-time bill splitter. Upload a receipt → Claude Vision parses items → share link → everyone claims their items. Includes Venmo pay integration.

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
| `index.html` | `/` | Login (name + phone, no password) |
| `dashboard.html` | `/dashboard.html` | Active + closed bills, admin link |
| `setup.html` | `/setup` | Create/edit bill, multi-photo receipt upload |
| `bill.html` | `/bill/:id` | Claim items, summary, Venmo pay button |
| `admin.html` | `/admin` | Accounts + bill guests management |
| `profile.html` | `/profile` | Display name + Venmo handle |

## Key Files
- `js/api.js` — browser client for `/api/tab` (`Api.call`, `Api.pub`), realtime ping helper
- `api/tab.js`, `lib/tab/` — the data API: router, authorization (`ctx.js`), ops (`ops/*.js`)
- `js/config.js` — public Supabase URL + anon key; used ONLY for Realtime Broadcast pings and signed receipt uploads
- `supabase/migrations/20261022a_tab_lockdown.sql` — drops `public_all`, revokes anon/authenticated, private bucket (apply AFTER deploy)
- `scripts/` — `dev-server.mjs`, `smoke-test.mjs` (authorization tests), `check-no-direct-db.mjs` (guard)
- `js/auth.js` — session management, `updateLocalUser()`
- `js/utils.js` — `fmt`, `fmtCurrency`, `getPersonShare`, etc.
- `css/style.css` — full design system
- `supabase-schema.sql` — full schema + all migration comments
- `api/parse-receipt.js` — Claude Vision OCR with JSON fallback

## Auth Model
The phone number is the identity (no SMS/OTP, by design for MVP): name + phone at login -> `session_login` returns an
HMAC session token (`tab_token` in localStorage). The server derives the phone from the token, never from a request body.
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
