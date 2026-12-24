# Tab security model (C1 lockdown 2026-10-22, PINs and partners 2026-12-23)

The repo is public and the Supabase anon key is public by design, so **nothing in the browser may be trusted and the
database must not be reachable from the browser at all.**

## Rules
1. The browser never queries schema `tab` or the `receipts` bucket. It calls `POST /api/tab { op, ... }`
   (`js/api.js`). `scripts/check-no-direct-db.mjs` fails if `db.from(`, `.rpc(`, `postgres_changes`,
   `getPublicUrl` or a direct storage call reappears in browser code.
2. `api/tab.js` -> `lib/tab/router.js` -> `lib/tab/ops/*` uses the **service role** key (env only, never committed).
   Every op authorizes against relationships it reads from the database:
   - session token (HMAC, env `TAB_SESSION_SECRET`) gives the *phone*; the phone is never taken from a request body (see Sign-in);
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
6. OCR endpoints require an account session token checked against the database (bill sessions are refused) in addition to the existing Origin check and per-IP rate limit.
   Each call is counted in the database *before* it is made (`lib/tab/ai-limit.js`, `tab.ai_take`): 40 receipt scans and 100 typed expenses per
   account per day (US Eastern), 300 and 1000 for the whole app. If the count cannot be read, the call is refused.
7. Claims, guest removal, merging a guest and saving an edited bill are database functions (`20261224e_bills_safety.sql`) that lock the bill row, so
   nothing lands after a close or finalize. An edit must say which version it started from (`rev`) and is refused if the bill changed since.
8. The id of a deleted bill is kept in `tab.deleted_bills` (by a trigger) and refused for new bills and uploads, so an old link never opens someone else's bill.
   Bills deleted before that migration are not in the list.

## Sign-in
Phone number + PIN (4 to 6 digits). No texts, no email. Code: `lib/tab/secrets.js`, `lib/tab/ops/session.js`, `lib/tab/ctx.js`.

| session | token | reaches |
|---|---|---|
| account | `{ p: phone, v: session_version }` | everything the phone is allowed to do |
| bill link | `{ p: phone or @guest, b: bill id }` | the ops in `BILL_OPS` (`router.js`) for that one bill, plus a `me` with no profile |

- **Hashes.** PINs, security answers and one-time codes are scrypt with their own salt, in `tab.user_secrets` (never in `tab.users`).
- **Guess limits.** `tab.secret_attempt` counts a try *before* the secret is looked at: 5 tries, then 15 minutes, 1 hour, 24 hours.
  PIN tries and recovery tries (answers and codes together) are counted separately. A right answer clears the count.
- **Signing out everywhere.** Every new PIN changes `session_version`; `loadCtx` compares it on each request. A missing row means version 1.
  Versions are random, so a token from a deleted account with the same number never matches. v1 tokens (before PINs) are refused.
- **First PIN on an account from before PINs:** whoever types the number first chooses it, with no code. Accepted risk, Antonio's decision
  (2026-12-23): until someone sets their PIN, a person who knows their number could take the account; an admin code takes it back and signs
  the other person out. **Admin accounts** always need a one-time code or `TAB_ADMIN_KEY`. Device ids prove nothing: before PINs, any caller could write theirs onto anyone's guest rows. Sign-up can never replace an existing PIN.
- **Deleted accounts.** While a number without an account still owns bills or groups, sign-up is refused until the admin creates the account
  again and makes a code. A number that is only a guest on bills can sign up freely.
- **Forgotten PIN:** both security answers, or a one-time code (60 bits, one use, shown once on /admin; 24 hours, or 7 days when the account has no PIN yet).
- **Bill links stay PIN-free.** Picking a name gives a bill session. It is refused for the bill's owner, has no owner, admin or group powers,
  never records the device id and never sees the bill's group. New ops are closed to bill sessions until added to `BILL_OPS`.
  Ops that take a claim, guest or item id have the bill looked up from that row.
- **Partners** (`ops/partners.js`): one accepted link per person, nothing shared before the other accepts, no op returns a phone number,
  except the last 4 digits of the asker's number on an incoming request, so an impostor with the same name shows.
- **Moving a bill-link guest into an account** (`guest_merge`) is refused when the bill is closed or in a finalized group, or the guest is a payer or
  covers someone. If the caller is already on the bill, only a guest this device added itself (`session_guest`, marked in the token) is merged.

## Known limits (product decisions, not bugs)
- A number with **no account yet** can be claimed by anyone who types it first, even if it is a guest on bills. The admin can delete the account.
- `session_check` says whether a number has an account, because the sign-in page needs to know which form to show. Exact-number search already did.
  A pending partner request also shows in the asker's own list with that person's name.
- **Someone can keep a number locked by guessing wrong on purpose**, for as long as they keep at it (up to 24 hours per 5 guesses). They get no
  closer to the PIN. A one-time code, or the admin key on an admin account, gets past a locked PIN, because recovery tries are counted separately.
  If the recovery tries are being locked too, making a new code clears that lock; the admin key works anyway if it is 20 characters
  or longer. With a shorter key, an admin who is signed out everywhere has to wait it out (or clear `qa_locked_until` in the database).
- Anyone with a bill link can pick another guest's name on that bill (not the owner's), as before.
- Co-guests on a bill see each other's phone numbers.
- The people on a bill can see each other's payment handles (Venmo, Cash App and so on, as saved in the profile). That includes anyone who joined from the link.
- The owner of a bill can add any registered number to it, without that person agreeing first. Their account name then shows on the bill, and the bill shows in their list.
- There is no per-IP rate limit on `/api/tab` (serverless, no shared state), so sign-up and bill-link joins are only limited per phone and per bill.
- Name autocomplete when adding guests only finds people you already share a bill/group with; typing a full phone number
  still finds that account.

## Env vars (Vercel -> Project `tab` -> Production + Preview)
| name | what |
|---|---|
| `TAB_SUPABASE_URL` | `https://xittuxwilxmzzawjdivd.supabase.co` |
| `TAB_SUPABASE_SERVICE_KEY` | service-role key of that project (server only) |
| `TAB_SESSION_SECRET` | 32+ random bytes (hex); rotating it signs everybody out (they sign in again with their PIN) and changes the made-up security questions shown for unknown numbers |
| `TAB_ADMIN_KEY` | random string typed once on /admin per device; also works as the one-time code for admin accounts |
| `ANTHROPIC_API_KEY` | existing |

## Local dev
`npm run dev:local` runs everything on an in-memory database with sample people and touches nothing live
(`/dev/login?as=5550100001` signs in without a PIN). `npm test` covers sessions, PINs, partners and who-may-do-what
(`tests/session.test.mjs`, `partners.test.mjs`, `rules.test.mjs`). `node scripts/dev-server.mjs 3100` with `.env.local` uses the live project.
