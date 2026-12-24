import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { start } from '../scripts/local/harness.mjs';
import { mintToken, mintBillToken } from '../lib/tab/core.js';

const ALEX = '5550100001', SAM = '5550100002', PAT = '5550100003', NEW = '5550100009';
const BILL = '11111111-1111-4111-8111-111111111111', ADMIN = { 'x-tab-admin': 'local-admin-key' };
const Q = [{ q: 'first_car', a: 'Red Beetle' }, { q: 'first_pet', a: 'Rex' }];
const t = await start({ seed: true });
test.after(() => t.stop());
const code = r => r.error?.code || r.status;
const signup = (phone, pin, more = {}) => t.api(null, 'session_signup', { phone, name: 'Nia', pin, questions: Q, ...more });
const login = (phone, pin) => t.api(null, 'session_login', { phone, pin });
const redeem = (phone, given, pin = '4821') => t.api(null, 'pin_reset', { phone, pin, code: given, questions: Q });
// A code from the admin.
const adminCode = async phone => (await t.api(await adminToken(), 'admin_pin_reset', { phone }, ADMIN)).data.code;
const adminToken = async () => { const [s] = await t.sql('select session_version v from tab.user_secrets where phone = $1', [ALEX]); await t.login(ALEX); return mintToken(ALEX, s?.v ?? 1); };
const wipe = () => t.sql('delete from tab.user_secrets');
const guestId = async phone => (await t.sql('select id from tab.guests where bill_id = $1 and phone = $2', [BILL, phone]))[0]?.id;

test('new account: sign up, sign in, weak PINs and bad questions refused', async () => {
  assert.equal((await t.api(null, 'session_check', { phone: NEW })).data.state, 'new');
  for (const pin of ['1111', '1234', '987654', '7890', '0009']) assert.equal(code(await signup(NEW, pin)), 'weak_pin', pin);
  for (const pin of ['12', '1234567', 'abcd', 4821, null]) assert.equal(code(await signup(NEW, pin)), 'bad_pin', String(pin));
  assert.equal((await signup(NEW, '4821', { questions: [Q[0], Q[0]] })).status, 400);
  assert.equal((await signup(NEW, '4821', { questions: [Q[0], { q: '__proto__', a: 'xx' }] })).status, 400);
  assert.equal((await t.sql('select 1 from tab.users where phone = $1', [NEW])).length, 0, 'a refused sign-up leaves nothing behind');
  const r = await signup('+1 (555) 010-0009', '4821');
  assert.equal(r.status, 200); assert.deepEqual(r.data.user, { name: 'Nia', phone: NEW });
  assert.equal((await t.api(r.data.token, 'me')).data.profile.name, 'Nia');
  assert.equal((await t.api(null, 'session_check', { phone: NEW })).data.state, 'pin');
  assert.equal((await login(NEW, '4821')).status, 200);
  const [s] = await t.sql('select * from tab.user_secrets where phone = $1', [NEW]);
  // Hashes are random text that can contain "4821" or "rex" by chance, so they are checked by shape and left out of the search.
  const HASH = /^s1\$[\w-]{16,}\$[\w-]{32,}$/;
  for (const h of [s.pin_hash, ...s.questions.map(q => q.hash)]) assert.match(h, HASH);
  assert.ok(!Object.values(s).some(v => String(v) === '4821') && !/beetle|rex/i.test(JSON.stringify(s, (k, v) => HASH.test(v) ? '' : v)), 'only hashes are stored');
});

test('sign-up never replaces a PIN, whatever is sent with it', async () => {
  assert.equal(code(await signup(NEW, '7351', { fingerprint: 'fp-sam', code: 'local-admin-key' })), 'has_pin');
  assert.equal((await login(NEW, '7351')).status, 403);
  assert.equal((await login(NEW, '4821')).status, 200);
});

test('the sixth wrong PIN is refused even if right; parallel guesses count too', async () => {
  const seen = [];
  for (let i = 0; i < 5; i++) seen.push(code(await login(NEW, '9' + i + '27')));
  assert.deepEqual(seen, ['wrong_pin', 'wrong_pin', 'wrong_pin', 'wrong_pin', 'locked']);
  const r = await login(NEW, '4821');
  assert.equal(code(r), 'locked'); assert.match(r.error.message, /15 minutes/);
  await t.sql(`update tab.user_secrets set pin_locked_until = now() - interval '1 second' where phone = $1`, [NEW]);
  assert.equal((await login(NEW, '4821')).status, 200);
  assert.deepEqual((await t.sql('select pin_fails, pin_locked_until from tab.user_secrets where phone = $1', [NEW]))[0], { pin_fails: 0, pin_locked_until: null });
  const many = await Promise.all(Array.from({ length: 12 }, (_, i) => login(NEW, String(5200 + i))));
  assert.equal(many.filter(x => code(x) === 'wrong_pin').length, 4);
  assert.equal(many.filter(x => code(x) === 'locked').length, 8);
  await t.sql('update tab.user_secrets set pin_fails = 0, pin_locked_until = null');
});

test('unknown numbers answer like known ones', async () => {
  assert.equal(code(await login('5550109999', '4821')), 'wrong_pin');
  assert.equal(code(await login(PAT, '4821')), 'wrong_pin');
  const a = await t.api(null, 'pin_questions', { phone: '5550109999' }), b = await t.api(null, 'pin_questions', { phone: '5550109999' });
  assert.equal(a.data.questions.length, 2); assert.deepEqual(a.data, b.data); assert.notEqual(a.data.questions[0], a.data.questions[1]);
  assert.equal(code(await t.api(null, 'pin_reset', { phone: '5550109999', pin: '7351', answers: ['x', 'y'] })), 'wrong_answers');
  assert.equal(code(await t.api(null, 'pin_reset', { phone: PAT, pin: '7351', answers: ['', ''] })), 'wrong_answers');
  assert.equal(code(await t.api(null, 'pin_reset', { phone: '5550109999', pin: '7351', code: 'ABCD', questions: Q })), 'wrong_code');
});

test('an account from before PINs chooses its first PIN without a code, once', async () => {
  await wipe();
  const check = phone => t.api(null, 'session_check', { phone }).then(r => r.data.state);
  assert.equal(await check(SAM), 'choose');
  assert.equal(code(await signup(SAM, '1234')), 'weak_pin');
  const r = await signup(SAM, '4821', { name: 'Hacker' });
  assert.equal(r.status, 200); assert.equal(r.data.user.name, 'Sam', 'the name on file stays');
  assert.equal(await check(SAM), 'pin');
  assert.equal(code(await signup(SAM, '7351')), 'has_pin');
  assert.equal((await login(SAM, '4821')).status, 200);
  await wipe();
  const both = await Promise.all([signup(SAM, '4821'), signup(SAM, '7351')]);
  assert.equal(both.filter(x => x.status === 200).length, 1, 'two at once: only one wins');
});

test('an admin account never gets a first PIN without a code, and a code takes an account back', async () => {
  await wipe();
  assert.equal((await t.api(null, 'session_check', { phone: ALEX })).data.state, 'code');
  for (const more of [{}, { code: '' }, { fingerprint: 'fp-alex' }]) assert.equal(code(await signup(ALEX, '4821', more)), 'needs_code');
  assert.equal(code(await signup(ALEX, '4821', { code: 'nope' })), 'wrong_code');
  assert.equal((await t.api(null, 'session_check', { phone: ALEX })).data.state, 'code');
  const thief = (await signup(SAM, '4821')).data.token;
  assert.equal((await t.api(null, 'pin_reset', { phone: SAM, pin: '7351', code: await adminCode(SAM), questions: Q })).status, 200);
  assert.equal((await t.api(thief, 'me')).status, 401);
  assert.equal(code(await login(SAM, '4821')), 'wrong_pin');
});

test('a code lasts 7 days with no PIN yet, 24 hours after that', async () => {
  await wipe();
  const alex = await t.login(ALEX), hours = async () => Math.round((new Date((await t.api(alex, 'admin_pin_reset', { phone: SAM }, ADMIN)).data.expires_at) - Date.now()) / 36e5);
  assert.equal(await hours(), 168);
  await signup(SAM, '4821', { code: await adminCode(SAM) });
  assert.equal(await hours(), 24);
});

test('the admin key and a code get past a locked PIN', async () => {
  await wipe();
  await signup(ALEX, '4821', { code: 'local-admin-key' });
  for (let i = 0; i < 5; i++) await login(ALEX, '90' + i + '7');
  assert.equal(code(await login(ALEX, '4821')), 'locked');
  assert.equal((await t.api(null, 'pin_reset', { phone: ALEX, pin: '7351', code: 'local-admin-key', questions: Q })).status, 200);
  assert.equal((await login(ALEX, '7351')).status, 200, 'and the lock is gone');
  await wipe();
  await signup(SAM, '4821', { code: await adminCode(SAM) });
  for (let i = 0; i < 5; i++) await login(SAM, '90' + i + '7');
  assert.equal((await t.api(null, 'pin_reset', { phone: SAM, pin: '7351', code: await adminCode(SAM), questions: Q })).status, 200);
});

test('a long admin key works while recovery is locked; a short one waits', async () => {
  const old = process.env.TAB_ADMIN_KEY, long = 'local-admin-key-long-enough';
  try {
    for (const [key, want] of [['short-key', 429], [long, 200]]) {
      await wipe();
      process.env.TAB_ADMIN_KEY = key;
      for (let i = 0; i < 5; i++) await signup(ALEX, '4821', { code: 'WRONG' + i });
      assert.equal(code(await signup(ALEX, '4821', { code: 'WRONG9' })), 'locked');
      assert.equal((await signup(ALEX, '4821', { code: key })).status, want);
    }
    await wipe();
    assert.equal(code(await redeem(SAM, long)), 'wrong_code', 'never for anyone else');
  } finally { process.env.TAB_ADMIN_KEY = old; }
});

test('a sign-up that fails half way leaves no account', async () => {
  const P = '5550100055';
  await t.sql(`create function tab.boom() returns trigger language plpgsql as $$ begin if new.phone = '${P}' then raise exception 'boom'; end if; return new; end $$`);
  await t.sql('create trigger boom before insert on tab.user_secrets for each row execute function tab.boom()');
  assert.equal((await signup(P, '4821')).status, 500);
  assert.equal((await t.sql('select 1 from tab.users where phone = $1', [P])).length, 0);
  await t.sql('drop trigger boom on tab.user_secrets');
  assert.equal((await signup(P, '4821')).status, 200, 'and trying again works');
});

test('a deleted account that still owns bills or groups cannot be taken by signing up', async () => {
  await wipe();
  const P = '5550100056', alex = await t.login(ALEX), bill = crypto.randomUUID();
  await t.sql(`insert into tab.users (phone, name) values ($1, 'Lee')`, [P]);
  await t.sql(`insert into tab.bills (id, name, created_by_phone, created_by_name) values ($1, 'Lunch', $2, 'Lee')`, [bill, P]);
  assert.equal((await t.api(alex, 'admin_user_delete', { phone: P }, ADMIN)).status, 200);
  assert.equal((await t.api(null, 'session_check', { phone: P })).data.state, 'code');
  assert.equal(code(await signup(P, '4821')), 'needs_code');
  assert.equal(code(await signup(P, '4821', { code: 'local-admin-key' })), 'needs_code');
  assert.ok((await t.api(alex, 'admin_overview', {}, ADMIN)).data.guests.some(g => g.phone === P && g.owns_bills), 'the admin can still find them');
  await t.api(alex, 'admin_user_create', { phone: P, name: 'Lee' }, ADMIN);
  assert.equal((await signup(P, '4821', { code: await adminCode(P) })).status, 200);
  const G = '5550100057';
  await t.sql(`insert into tab.groups (name, created_by) values ('Trip', $1)`, [G]);
  assert.equal(code(await signup(G, '4821')), 'needs_code');
  const guest = '5550100058';
  await t.sql(`insert into tab.guests (bill_id, name, phone) values ($1, 'Kim', $2)`, [BILL, guest]);
  assert.equal((await signup(guest, '4821')).status, 200, 'someone who is only a guest signs up freely');
});

test('null characters and broken emoji are a 400, wherever they are', async () => {
  for (const bad of ['Zo\0e', 'Zo\ud83d']) {
    assert.equal((await signup('5550100059', '4821', { name: bad })).status, 400);
    assert.equal((await t.api(null, 'session_guest', { bill_id: BILL, name: bad })).status, 400);
    const sam = await t.login(SAM);
    assert.equal((await t.api(sam, 'bill_join', { id: BILL, name: 'Sam', fingerprint: bad })).status, 400);
    assert.equal((await t.api(sam, 'activity_add', { bill_id: BILL, verb: 'x', detail: { a: [{ b: bad }] } })).status, 400);
  }
  assert.equal((await t.api(await t.login(SAM), 'activity_add', { bill_id: BILL, verb: 'x', detail: { a: '\\u0000 \u{1F355}' } })).status, 200, 'the same thing typed as text is fine');
});

test('admin code: once, for one person, limited tries, 24 hours', async () => {
  await wipe();
  const alex = await t.login(ALEX);
  assert.equal(code(await t.api(alex, 'admin_pin_reset', { phone: SAM })), 'admin_key_required');
  assert.equal(code(await t.api(await t.login(SAM), 'admin_pin_reset', { phone: SAM }, ADMIN)), 'not_admin');
  const { data } = await t.api(alex, 'admin_pin_reset', { phone: SAM }, ADMIN);
  assert.match(data.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(code(await redeem(PAT, data.code)), 'wrong_code');
  assert.equal(code(await redeem(SAM, 'AAAA-AAAA-AAAA')), 'wrong_code');
  await t.sql(`update tab.user_secrets set reset_expires_at = now() - interval '1 minute' where phone = $1`, [SAM]);
  assert.equal(code(await redeem(SAM, data.code)), 'wrong_code');
  await t.sql(`update tab.user_secrets set reset_expires_at = now() + interval '1 hour' where phone = $1`, [SAM]);
  const both = await Promise.all(['4821', '7351'].map(pin => t.api(null, 'pin_reset', { phone: SAM, pin, code: data.code.toLowerCase().replace(/-/g, ' '), questions: Q })));
  assert.equal(both.filter(r => r.status === 200).length, 1, 'a code works once');
  assert.notEqual((await t.api(null, 'pin_reset', { phone: SAM, pin: '8264', code: data.code, questions: Q })).status, 200);
  for (let i = 0; i < 6; i++) await t.api(null, 'pin_reset', { phone: SAM, pin: '8264', code: 'WRONG' + i, questions: Q });
  assert.equal(code(await t.api(null, 'pin_reset', { phone: SAM, pin: '8264', code: 'X', questions: Q })), 'locked');
  assert.equal((await t.api(alex, 'admin_pin_reset', { phone: SAM }, ADMIN)).status, 200, 'a new code lifts the lock');
  assert.equal(code(await t.api(null, 'pin_reset', { phone: SAM, pin: '8264', code: 'X', questions: Q })), 'wrong_code');
});

test('the admin key opens admin accounts only', async () => {
  await wipe();
  assert.equal(code(await redeem(SAM, 'local-admin-key')), 'wrong_code');
  assert.equal((await signup(ALEX, '4821', { code: 'local-admin-key' })).status, 200);
});

test('forgotten PIN: answers ignore case and spaces, old sessions end, tries are limited', async () => {
  await wipe();
  const first = (await signup(SAM, '4821', { code: await adminCode(SAM) })).data.token;
  assert.deepEqual((await t.api(null, 'pin_questions', { phone: SAM })).data.questions, ['What was your first car?', 'What was the name of your first pet?']);
  assert.equal(code(await t.api(null, 'pin_reset', { phone: SAM, pin: '7351', answers: ['red beetle', 'max'] })), 'wrong_answers');
  assert.equal(code(await t.api(null, 'pin_reset', { phone: SAM, pin: '7351', answers: ['Rex', 'red beetle'] })), 'wrong_answers');
  const r = await t.api(null, 'pin_reset', { phone: SAM, pin: '7351', answers: ['  RED   beetle ', 'rex'] });
  assert.equal(r.status, 200);
  assert.equal((await t.api(first, 'me')).status, 401); assert.equal((await t.api(r.data.token, 'me')).status, 200);
  assert.equal(code(await login(SAM, '4821')), 'wrong_pin'); assert.equal((await login(SAM, '7351')).status, 200);
  for (let i = 0; i < 5; i++) await t.api(null, 'pin_reset', { phone: SAM, pin: '8264', answers: ['a' + i, 'b'] });
  assert.equal(code(await t.api(null, 'pin_reset', { phone: SAM, pin: '8264', answers: ['red beetle', 'rex'] })), 'locked');
});

test('changing the PIN and questions needs the current PIN', async () => {
  await wipe();
  const tok = (await signup(SAM, '4821', { code: await adminCode(SAM) })).data.token;
  assert.equal(code(await t.api(tok, 'pin_change', { pin: '9999', new_pin: '7351' })), 'wrong_pin');
  assert.equal(code(await t.api(tok, 'pin_change', { pin: '4821', new_pin: '5555' })), 'weak_pin');
  assert.equal(code(await t.api(tok, 'questions_save', { pin: '9999', questions: Q })), 'wrong_pin');
  assert.equal((await t.api(tok, 'questions_save', { pin: '4821', questions: [{ q: 'nickname', a: 'Bo' }, Q[0]] })).status, 200);
  assert.equal((await t.api(null, 'pin_questions', { phone: SAM })).data.questions[0], 'What was your childhood nickname?');
  const r = await t.api(tok, 'pin_change', { pin: '4821', new_pin: '7351' });
  assert.equal(r.status, 200);
  assert.equal((await t.api(tok, 'me')).status, 401); assert.equal((await t.api(r.data.token, 'me')).status, 200);
});

test('tokens: old, forged, altered, and those of deleted accounts are refused', async () => {
  await wipe();
  const good = mintToken(SAM), [v, body, mac] = good.split('.');
  assert.equal((await t.api(good, 'me')).status, 200);
  assert.equal((await t.api(mintToken(SAM, 2), 'me')).status, 401);
  assert.equal((await t.api(`v1.${body}.${mac}`, 'me')).status, 401);
  const oldBody = Buffer.from(JSON.stringify({ p: SAM, iat: 1, exp: 9e9 })).toString('base64url');
  const oldMac = crypto.createHmac('sha256', process.env.TAB_SESSION_SECRET).update(oldBody).digest('base64url');
  assert.equal((await t.api(`v1.${oldBody}.${oldMac}`, 'me')).status, 401, 'a genuine token from before PINs');
  assert.equal((await t.api(`v2.${oldBody}.${oldMac}`, 'me')).status, 401);
  const swapped = Buffer.from(JSON.stringify({ p: ALEX, v: 1, exp: 9e9 })).toString('base64url');
  assert.equal((await t.api(`${v}.${swapped}.${mac}`, 'me')).status, 401);
  await t.sql(`insert into tab.users (phone, name) values ('5550100008', 'Gone')`);
  const gone = mintToken('5550100008');
  assert.equal((await t.api(gone, 'me')).status, 200);
  await t.sql(`delete from tab.users where phone = '5550100008'`);
  assert.equal((await t.api(gone, 'me')).status, 401);
  assert.equal((await signup('5550100008', '4821')).status, 200);
  assert.equal((await t.api(gone, 'me')).status, 401, 'and stays refused when the number is used again');
  // The same after PIN changes: versions never repeat in a pattern.
  const ver = async () => (await t.sql(`select session_version v from tab.user_secrets where phone = '5550100008'`))[0].v;
  const v1 = await ver(), kept = mintToken('5550100008', v1);
  const changed = await t.api(kept, 'pin_change', { pin: '4821', new_pin: '7351' });
  assert.ok(![v1, v1 + 1, 1, 2].includes(await ver()));
  await t.sql(`delete from tab.users where phone = '5550100008'`); await signup('5550100008', '4821');
  for (const old of [kept, changed.data.token]) assert.equal((await t.api(old, 'me')).status, 401);
});

test('a picked name works on that bill only, with no owner, account or group powers', async () => {
  await wipe();
  const other = crypto.randomUUID();
  await t.sql(`insert into tab.bills (id, name, created_by_phone, created_by_name, status) values ($1, 'Other', $2, 'Sam', 'active')`, [other, SAM]);
  await t.sql(`insert into tab.items (bill_id, name, price) values ($1, 'Tea', 3)`, [other]);
  await t.sql(`insert into tab.guests (bill_id, name, phone) values ($1, 'Sam', $2)`, [other, SAM]);
  assert.equal(code(await t.api(null, 'session_pick', { bill_id: BILL, guest_id: await guestId(ALEX) })), 'owner_must_sign_in');
  const sam = await t.api(null, 'session_pick', { bill_id: BILL, guest_id: await guestId(SAM) });
  assert.equal(sam.status, 200);
  const tok = sam.data.token;
  assert.deepEqual((await t.api(tok, 'me')).data, { phone: SAM, is_admin: false, profile: null });
  for (const op of ['bills_mine', 'groups_mine', 'users_search', 'profile_save', 'bill_status', 'bill_save', 'bill_delete', 'bill_payers', 'bill_group', 'guests_add', 'guest_remove',
    'receipt_upload', 'group_get', 'group_expenses', 'group_join', 'partner_get', 'partner_request', 'pin_change', 'guest_merge', 'admin_overview', 'guide_home', 'visit_from_bill', 'share_create']) {
    assert.equal(code(await t.api(tok, op, { id: BILL, bill_id: BILL, q: 'al', phone: ALEX, status: 'closed' }, ADMIN)), 'needs_account', op);
  }
  const mine = (await t.api(tok, 'bill_load', { id: BILL })).data, item = mine.items[0].id;
  const claim = await t.api(tok, 'claim_add', { bill_id: BILL, item_id: item, unit_index: 0, guest_phone: SAM });
  assert.equal(claim.status, 200);
  assert.equal((await t.api(tok, 'item_edit', { item_id: item, field: 'note', value: 'spicy' })).status, 200);
  assert.equal((await t.api(tok, 'item_edit', { item_id: item, field: 'name', value: 'x' })).status, 403);
  assert.equal((await t.api(tok, 'claim_add', { bill_id: BILL, item_id: item, unit_index: 0, guest_phone: ALEX })).status, 403);
  assert.equal((await t.api(tok, 'guest_update', { guest_id: await guestId(SAM), patch: { has_paid: true } })).status, 403);
  assert.equal((await t.api(tok, 'guest_update', { guest_id: await guestId(PAT), patch: { name: 'x' } })).status, 403);
  assert.equal((await t.api(tok, 'claim_remove', { claim_id: claim.data.id })).status, 200);
  assert.equal((await t.api(tok, 'claim_remove', { claim_id: claim.data.id })).status, 200, 'a second tap is fine');

  // Sam owns the other bill, and the picked session still cannot touch it by any kind of id.
  const [oi] = await t.sql('select id from tab.items where bill_id = $1', [other]), [og] = await t.sql('select id from tab.guests where bill_id = $1', [other]);
  const [oc] = await t.sql('insert into tab.claims (bill_id, item_id, unit_index, guest_phone) values ($1, $2, 0, $3) returning id', [other, oi.id, SAM]);
  for (const [op, a] of [['bill_load', { id: other }], ['bill_load', { id: [BILL] }], ['bill_join', { id: other }], ['bill_profiles', { id: other, phones: [SAM] }], ['claim_add', { bill_id: other, item_id: oi.id, unit_index: 0, guest_phone: SAM }],
    ['claim_remove', { claim_id: oc.id }], ['guest_update', { guest_id: og.id, patch: { name: 'x' } }], ['item_edit', { item_id: oi.id, field: 'name', value: 'x' }], ['activity_list', { bill_id: other }], ['activity_list', { group_id: '22222222-2222-4222-8222-222222222222' }]]) {
    assert.ok((await t.api(tok, op, a)).status >= 400, op + JSON.stringify(a));
  }
  // Group links of the bill stay hidden, and group activity cannot ride along.
  await t.sql(`update tab.bills set group_id = '22222222-2222-4222-8222-222222222222' where id = $1`, [BILL]);
  assert.equal((await t.api(tok, 'bill_load', { id: BILL })).data.bill.group_id, null);
  await t.api(tok, 'activity_add', { bill_id: BILL, group_id: '22222222-2222-4222-8222-222222222222', verb: 'claimed' });
  assert.equal((await t.sql(`select 1 from tab.activity where group_id is not null`)).length, 0);
  await t.sql('update tab.bills set group_id = null where id = $1', [BILL]);
});

test('picking a name never records the device', async () => {
  await wipe();
  const pick = async phone => (await t.api(null, 'session_pick', { bill_id: BILL, guest_id: await guestId(phone) })).data.token;
  await t.api(await pick(PAT), 'bill_join', { id: BILL, name: 'Pat', fingerprint: 'fp-thief' });
  await t.api(await pick(SAM), 'bill_join', { id: BILL, name: 'Sam', fingerprint: 'fp-thief' });
  assert.deepEqual((await t.sql('select device_fingerprint f from tab.guests where phone in ($1, $2) and bill_id = $3 order by phone', [SAM, PAT, BILL])).map(r => r.f), ['fp-sam', null]);
});

test('scan endpoints refuse bill sessions', async () => {
  const { makeCtx } = await import('../lib/tab/ctx.js');
  const as = token => makeCtx({ headers: { authorization: 'Bearer ' + token } }).phone;
  assert.equal(as(mintBillToken(SAM, BILL)), null);
  assert.equal(as(mintToken(SAM)), SAM);
});

test('joining from a link, old link guests, and moving into the account after sign-in', async () => {
  await wipe();
  const g = await t.api(null, 'session_guest', { bill_id: BILL, name: "Zoë O'Neil" });
  assert.equal(g.status, 200); assert.match(g.data.user.phone, /^@guest_/);
  assert.equal(code(await t.api(null, 'session_resume', { bill_id: BILL, phone: SAM })), 'sign_in');
  assert.equal((await t.api(null, 'session_resume', { bill_id: BILL, phone: '@guest_nobody1' })).status, 404);
  assert.equal((await t.api(null, 'session_resume', { phone: g.data.user.phone })).status, 400);
  assert.equal((await t.api(null, 'session_resume', { bill_id: BILL, phone: g.data.user.phone })).status, 200);
  const load = async () => (await t.api(g.data.token, 'bill_load', { id: BILL })).data;
  const items = (await load()).items;
  for (const i of [0, 1]) await t.api(g.data.token, 'claim_add', { bill_id: BILL, item_id: items[i].id, unit_index: 0, guest_phone: g.data.user.phone });

  const zoe = (await signup('5550100007', '4821', { name: 'Zoë' })).data.token;
  const sam = await t.login(SAM);
  assert.equal((await t.api(zoe, 'guest_merge', { bill_id: BILL, bill_token: 'nope' })).status, 400);
  assert.equal((await t.api(zoe, 'guest_merge', { bill_id: crypto.randomUUID(), bill_token: g.data.token })).status, 400);
  assert.equal((await t.api(zoe, 'guest_merge', { bill_id: BILL, bill_token: mintToken(SAM) })).status, 400);
  assert.deepEqual((await t.api(zoe, 'guest_merge', { bill_id: BILL, bill_token: mintBillToken(SAM, BILL) })).data, { merged: false }, 'a picked phone number is not taken over');
  assert.deepEqual((await t.api(zoe, 'guest_merge', { bill_id: BILL, bill_token: g.data.token })).data, { merged: true });
  assert.deepEqual((await t.sql('select name, phone from tab.guests where bill_id = $1 and phone = $2', [BILL, '5550100007'])), [{ name: 'Zoë', phone: '5550100007' }]);
  assert.equal((await t.sql('select 1 from tab.claims where guest_phone = $1', ['5550100007'])).length, 2);

  // Someone already on the bill: claims join up, the same claim twice counts once.
  const g2 = (await t.api(null, 'session_guest', { bill_id: BILL, name: 'Sammy' })).data;
  for (const i of [0, 2]) await t.api(g2.token, 'claim_add', { bill_id: BILL, item_id: items[i].id, unit_index: 0, guest_phone: g2.user.phone });
  await t.api(sam, 'claim_add', { bill_id: BILL, item_id: items[0].id, unit_index: 0, guest_phone: SAM });
  const merge = async token => (await t.api(sam, 'guest_merge', { bill_id: BILL, bill_token: token })).data.merged;
  // Sam is on the bill already, so a name he only picked from the list stays put.
  const picked = await t.api(null, 'session_pick', { bill_id: BILL, guest_id: await guestId(g2.user.phone) });
  assert.equal(await merge(picked.data.token), false);
  assert.equal(await merge((await t.api(null, 'session_resume', { bill_id: BILL, phone: g2.user.phone })).data.token), false);
  // Nor does anyone who paid or covers someone, or anyone on a closed or settled bill.
  for (const [on, off] of [
    [`update tab.bills set payers = '[{"phone":"${g2.user.phone}","amount":5}]'`, `update tab.bills set payers = '[]'`],
    [`update tab.bills set paid_by_phone = '${g2.user.phone}'`, 'update tab.bills set paid_by_phone = null'],
    [`update tab.guests set covered_by_phone = '${g2.user.phone}' where phone = '${PAT}'`, 'update tab.guests set covered_by_phone = null'],
    [`update tab.bills set status = 'closed'`, `update tab.bills set status = 'active'`],
    [`with g as (update tab.groups set closed_at = now() returning id) update tab.bills set group_id = (select id from g limit 1) where id = '${BILL}'`, `with g as (update tab.groups set closed_at = null) update tab.bills set group_id = null`],
  ]) {
    await t.sql(on);
    assert.equal(await merge(g2.token), false, on);
    if (/closed/.test(on)) {
      assert.equal(code(await t.api(null, 'session_guest', { bill_id: BILL, name: 'Late' })), 'bill_closed', on);
      const fresh = (await signup('5550100060', '4821')).data?.token;
      if (fresh) assert.deepEqual((await t.api(fresh, 'guest_merge', { bill_id: BILL, bill_token: g2.token })).data, { merged: false }, 'also for someone not on it yet');
    }
    await t.sql(off);
  }
  assert.deepEqual((await t.api(sam, 'guest_merge', { bill_id: BILL, bill_token: g2.token })).data, { merged: true });
  assert.equal((await t.sql('select 1 from tab.claims where guest_phone = $1 and bill_id = $2', [SAM, BILL])).length, 2);
  assert.equal((await t.sql('select 1 from tab.guests where phone = $1', [g2.user.phone])).length, 0);

  await t.sql(`update tab.bills set status = 'closed' where id = $1`, [BILL]);
  assert.equal(code(await t.api(null, 'session_guest', { bill_id: BILL, name: 'Late' })), 'bill_closed');
  await t.sql(`update tab.bills set status = 'active' where id = $1`, [BILL]);
});
