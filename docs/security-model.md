# Tab security model (C1 lockdown, 2026-10-22)

The repo is public and the Supabase anon key is public by design, so **nothing in the browser may be trusted and the
database must not be reachable from the browser at all.**

## Rules
1. The browser never queries schema `tab` or the `receipts` bucket. It calls `POST /api/tab { op, ... }`
   (`js/api.js`). `scripts/check-no-direct-db.mjs` fails if `db.from(`, `.rpc(`, `postgres_changes`,
   `getPublicUrl` or a direct storage call reappears in browser code.
2. `api/tab.js` -> `lib/tab/router.js` -> `lib/tab/ops/*` uses the **service role** key (env only, never committed).
   Every op authorizes against relationships it reads from the database:
   - session token (HMAC, env `TAB_SESSION_SECRET`) gives the *phone*; the phone is never taken from a request body;
   - bill UUID in the share link = read/join capability; guests change only their own claims/confirmation/party size;
   - owner (`created_by_phone`) or unlocked admin for everything else on a bill;
   - groups: membership (`group_members.phone`), invite token to join, creator to finalize/delete/remove members;
   - dashboards and search are scoped to the caller's own bills/groups; profiles (Venmo) only for people on the same
     bill/group; the shareable recap replaces phone numbers with opaque ids.
3. `tab.users.is_admin` is writable only by `admin_user_save`, which needs a session whose user is already admin **and**
   the `x-tab-admin` header equal to env `TAB_ADMIN_KEY` (entered once per device on /admin; fails closed if unset).
4. Receipts: bucket is private; uploads go to a one-time signed upload slot the server issues after an ownership/membership
   check; reads are 4-hour signed URLs embedded in server responses; stored paths are validated against the bill/group prefix.
5. Realtime: no tables in the publication. The server sends Broadcast pings (`bill-<uuid>` / `group-<uuid>`, payload =
   changed table names only); clients refetch through the API.
6. OCR endpoints require a valid session token in addition to the existing Origin check and rate limit.

## Known limits (product decisions, not bugs)
- **The phone number is still the credential.** Anyone who knows someone's phone can sign in as them, and co-guests on a
  bill see each other's numbers (the login screen has always said so). Closing this needs an SMS/email one-time code:
  only `session_login` / `session_resume` would change, not the 40 ops behind them.
- Rate limiting on `session_*` is not implemented (serverless, no shared state); add Upstash/DB-backed limiting with OTP.
- Name autocomplete when adding guests only finds people you already share a bill/group with; typing a full phone number
  still finds that account. (Previously it searched every account.)
- Choosing a name on the zero-login picker gives that guest's session (as before); the phone number is not sent to the
  browser until that choice is made.

## Env vars (Vercel -> Project `tab` -> Production + Preview)
| name | what |
|---|---|
| `TAB_SUPABASE_URL` | `https://xittuxwilxmzzawjdivd.supabase.co` |
| `TAB_SUPABASE_SERVICE_KEY` | service-role key of that project (server only) |
| `TAB_SESSION_SECRET` | 32+ random bytes (hex); rotating it signs everybody out, the app re-establishes sessions silently |
| `TAB_ADMIN_KEY` | random string typed once on /admin per device |
| `ANTHROPIC_API_KEY` | existing |

## Local dev
`.env.local` (gitignored) with the same names, then `node scripts/dev-server.mjs 3100`. `node scripts/smoke-test.mjs
http://localhost:3100` runs ~90 authorization checks against the real database using clearly fake `ZZ ...` data and
cleans up after itself.
