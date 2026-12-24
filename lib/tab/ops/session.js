// ============================================================
// TAB - ops: sessions, PINs, profile, people search.
// ============================================================
import crypto from 'node:crypto';
import { sb, ok, bad, conflict, forbidden, notFound, str, uuid, realPhone, normalizePhone, mintToken, mintBillToken, verifyToken } from '../core.js';
import { needUser, needRealUser, getBill, isAdmin, isBillLocked } from '../ctx.js';
import { notifyBill } from '../realtime.js';
import {
  QUESTIONS, pinFormat, newPin, newQuestions, hashQuestions, checkAnswers, checkSecret, decoyQuestions, codeText,
  getSecrets, ensureSecrets, guarded, guardCode, replacePin, wrongPin, wrongAnswers, wrongCode,
} from '../secrets.js';

const nowIso = () => new Date().toISOString();
const findUser = async phone => ok(await sb().from('users').select('phone, name, is_admin').eq('phone', phone).maybeSingle());
const signedIn = (user, version) => ({ token: mintToken(user.phone, version), user: { name: user.name, phone: user.phone } });

// Nobody has an account with this number, but it still owns bills or groups (the account was deleted).
// Signing up would hand those over, so it takes the admin to open the account again.
async function ownsLeftovers(phone) {
  const [b, g] = await Promise.all([['bills', 'created_by_phone'], ['groups', 'created_by']].map(([t, c]) => sb().from(t).select('id').eq(c, phone).limit(1)));
  return ok(b).length > 0 || ok(g).length > 0;
}

// ── Sign in ─────────────────────────────────────────────────
// new = no account, pin = enter your PIN, code = has no PIN yet and needs a one-time code from the admin to choose one.
// Nothing a browser sends can stand in for the code: device ids saved before PINs were never proof of who was using them.
export async function session_check(ctx, a) {
  const phone = realPhone(a.phone, 'phone');
  if (!(await findUser(phone))) return { state: await ownsLeftovers(phone) ? 'code' : 'new' };
  return { state: (await getSecrets(phone))?.pin_hash ? 'pin' : 'code' };
}

export async function session_login(ctx, a) {
  const phone = realPhone(a.phone, 'phone'), pin = pinFormat(a.pin);
  const s = await getSecrets(phone);
  if (!s?.pin_hash) { await checkSecret(pin, null); throw wrongPin(); }
  await guarded(phone, 'pin', () => checkSecret(pin, s.pin_hash), wrongPin());
  return signedIn(await findUser(phone), s.session_version);
}

const hasPin = () => conflict('This number already has a PIN. Sign in, or choose Forgot PIN.', 'has_pin');

// A new account, or with a code the first PIN for an account from before PINs. Never replaces a PIN.
export async function session_signup(ctx, a) {
  const phone = realPhone(a.phone, 'phone'), pin = newPin(a.pin, phone), questions = newQuestions(a.questions);
  const user = await findUser(phone);
  if (user) {
    if ((await getSecrets(phone))?.pin_hash) throw hasPin();
    if (!codeText(a.code)) throw forbidden('This number already has an account. Enter a one-time code from the admin to choose its PIN.', 'needs_code');
    await guardCode(user, a.code);
    return await firstPin(user, pin, questions);
  }
  const name = str(a.name, { min: 1, max: 100, what: 'name' });
  if (await ownsLeftovers(phone)) throw forbidden('This number had an account before, and its bills are still here. Ask the admin to open it again and give you a one-time code.', 'needs_code');
  const ins = await sb().from('users').insert({ phone, name });
  if (ins.error?.code === '23505') throw conflict('This number was just used to create an account. Try signing in.', 'has_pin');
  ok(ins);
  try {
    const session = await firstPin({ phone, name }, pin, questions);
    await renameOnOpenBills(phone, name);
    return session;
  } catch (e) { // no half-made account: they can simply try again
    ok(await sb().from('users').delete().eq('phone', phone));
    throw e;
  }
}
async function firstPin(user, pin, questions) {
  await ensureSecrets(user.phone);
  const seen = await getSecrets(user.phone);
  if (!seen || seen.pin_hash) throw hasPin();
  return signedIn(user, await replacePin(seen, pin, questions));
}

// Closed bills are historical records and keep the name they had.
async function renameOnOpenBills(phone, name) {
  const rows = ok(await sb().from('guests').select('bill_id').eq('phone', phone)) || [];
  if (!rows.length) return;
  const open = ok(await sb().from('bills').select('id').in('id', [...new Set(rows.map(r => r.bill_id))]).neq('status', 'closed')) || [];
  if (open.length) ok(await sb().from('guests').update({ name }).eq('phone', phone).in('bill_id', open.map(b => b.id)));
}

// ── Forgotten and changed PINs ──────────────────────────────
export async function questions_list() {
  return Object.entries(QUESTIONS).map(([q, text]) => ({ q, text }));
}

export async function pin_questions(ctx, a) {
  const phone = realPhone(a.phone, 'phone');
  const mine = ((await getSecrets(phone))?.questions || []).map(x => QUESTIONS[x.q]).filter(Boolean);
  return { questions: mine.length === 2 ? mine : decoyQuestions(phone) };
}

export async function pin_reset(ctx, a) {
  const phone = realPhone(a.phone, 'phone'), pin = newPin(a.pin, phone);
  const user = await findUser(phone);
  if (a.code != null) {
    const questions = newQuestions(a.questions);
    if (!user) { await checkSecret(codeText(a.code), null); throw wrongCode(); }
    await ensureSecrets(phone);
    const seen = await getSecrets(phone);
    await guardCode(user, a.code);
    return signedIn(user, await replacePin(seen, pin, questions));
  }
  const seen = user && await getSecrets(phone);
  if (!seen?.pin_hash || seen.questions?.length !== 2) { await checkAnswers(a.answers, []); throw wrongAnswers(); }
  await guarded(phone, 'qa', () => checkAnswers(a.answers, seen.questions), wrongAnswers());
  return signedIn(user, await replacePin(seen, pin));
}

// The current PIN is asked for again, so a phone left unlocked is not enough.
async function confirmPin(ctx, given) {
  const phone = needRealUser(ctx), pin = pinFormat(given), s = await getSecrets(phone);
  if (!s?.pin_hash) throw conflict('Sign out and sign in again to choose a PIN first.', 'no_pin');
  await guarded(phone, 'pin', () => checkSecret(pin, s.pin_hash), forbidden('That is not your current PIN.', 'wrong_pin'));
  return s;
}
export async function pin_change(ctx, a) {
  const pin = newPin(a.new_pin, needRealUser(ctx));
  const s = await confirmPin(ctx, a.pin);
  return { token: mintToken(s.phone, await replacePin(s, pin)) };
}
export async function questions_save(ctx, a) {
  needRealUser(ctx);
  const questions = newQuestions(a.questions);
  const s = await confirmPin(ctx, a.pin);
  ok(await sb().from('user_secrets').update({ questions: await hashQuestions(questions), updated_at: nowIso() }).eq('phone', s.phone));
  return { ok: true };
}

// ── Bill links: no PIN, good for that one bill only ─────────
const billSession = (billId, guest, own) => ({ token: mintBillToken(guest.phone, billId, own), user: { name: guest.name, phone: guest.phone } });

export async function session_guest(ctx, a) {
  const bill = await getBill(a.bill_id, 'id, status, group_id');
  if (await isBillLocked(bill)) throw conflict('This bill is closed, so nobody new can join.', 'bill_closed');
  const name = str(a.name, { min: 1, max: 100, what: 'name' });
  const { count, error } = await sb().from('guests').select('id', { count: 'exact', head: true }).eq('bill_id', bill.id);
  ok({ error });
  if (count >= 100) throw conflict('This bill is full. Ask the person who made it.', 'bill_full');
  const guest = ok(await sb().from('guests').insert({ bill_id: bill.id, name, phone: '@guest_' + crypto.randomBytes(8).toString('hex') }).select('name, phone').single());
  await notifyBill(bill.id, ['guests']);
  return billSession(bill.id, guest, true);
}

export async function session_pick(ctx, a) {
  const bill = await getBill(a.bill_id, 'id, created_by_phone');
  const guest = ok(await sb().from('guests').select('name, phone').eq('id', uuid(a.guest_id, 'guest id')).eq('bill_id', bill.id).maybeSingle());
  if (!guest) throw notFound('Guest not found');
  if (guest.phone === bill.created_by_phone) throw forbidden('This bill is theirs, so they need to sign in with their PIN.', 'owner_must_sign_in');
  return billSession(bill.id, guest);
}

// A browser from before PINs that joined this bill without an account ('@guest_' id in its storage).
export async function session_resume(ctx, a) {
  const billId = uuid(a.bill_id, 'bill id'), phone = String(a.phone ?? '');
  if (!/^@guest_[A-Za-z0-9_-]{4,34}$/.test(phone)) throw bad('Please sign in again', 'sign_in');
  const guest = ok(await sb().from('guests').select('name, phone').eq('bill_id', billId).eq('phone', phone).maybeSingle());
  if (!guest) throw notFound('Guest not found');
  return billSession(billId, guest);
}

// After signing in: a bill joined without an account on this device becomes part of the account.
// The bill token shows which guest this device was. merged: false = left as it is, because it could move money:
//   the bill is closed or settled, that guest paid or covers someone, or the caller is already on the bill and
//   only picked that name (anyone with the link can), rather than adding it themselves.
export async function guest_merge(ctx, a) {
  const phone = needRealUser(ctx), billId = uuid(a.bill_id, 'bill id'), t = verifyToken(a.bill_token);
  if (t?.bill !== billId) throw bad('Invalid bill session');
  const from = t.phone;
  if (!from.startsWith('@')) return { merged: false };
  const bill = await getBill(billId, 'id, status, group_id, payers, paid_by_phone');
  const rows = ok(await sb().from('guests').select('*').eq('bill_id', billId).in('phone', [from, phone])) || [];
  const guest = rows.find(g => g.phone === from), mine = rows.find(g => g.phone === phone);
  if (!guest || (mine && !t.own) || await isBillLocked(bill)) return { merged: false };
  if (bill.paid_by_phone === from || (bill.payers || []).some(p => p?.phone === from)) return { merged: false };
  if (ok(await sb().from('guests').select('id').eq('bill_id', billId).eq('covered_by_phone', from).limit(1)).length) return { merged: false };

  const user = await findUser(phone);
  if (mine) {
    const have = new Set((ok(await sb().from('claims').select('item_id, unit_index').eq('bill_id', billId).eq('guest_phone', phone)) || []).map(c => c.item_id + c.unit_index));
    const theirs = ok(await sb().from('claims').select('id, item_id, unit_index').eq('bill_id', billId).eq('guest_phone', from)) || [];
    const twice = theirs.filter(c => have.has(c.item_id + c.unit_index)).map(c => c.id);
    if (twice.length) ok(await sb().from('claims').delete().in('id', twice));
  } else {
    ok(await sb().from('guests').update({ phone, name: user.name }).eq('id', guest.id));
  }
  ok(await sb().from('claims').update({ guest_phone: phone }).eq('bill_id', billId).eq('guest_phone', from));
  if (mine) {
    ok(await sb().from('guests').update({ has_paid: !!(mine.has_paid && guest.has_paid) }).eq('id', mine.id));
    ok(await sb().from('guests').delete().eq('id', guest.id));
  }
  ok(await sb().from('guests').update({ covered_by_phone: null }).eq('bill_id', billId).eq('phone', phone).eq('covered_by_phone', phone));
  await notifyBill(billId, ['guests', 'claims']);
  return { merged: true };
}

// What someone with only the share link may see before joining: bill name + guest names.
export async function bill_peek(ctx, a) {
  const { created_by_phone: owner, ...bill } = await getBill(a.id, 'id, name, status, created_by_name, created_by_phone');
  const guests = ok(await sb().from('guests').select('id, name, phone').eq('bill_id', bill.id).order('joined_at')) || [];
  return { bill, guests: guests.map(g => ({ id: g.id, name: g.name, is_owner: g.phone === owner })) };
}

export async function me(ctx) {
  needUser(ctx);
  if (ctx.billScope || ctx.phone.startsWith('@')) return { phone: ctx.phone, is_admin: false, profile: null };
  const u = ok(await sb().from('users').select('name, venmo_handle, payment_methods, is_admin').eq('phone', ctx.phone).maybeSingle());
  return {
    phone: ctx.phone,
    is_admin: !!u?.is_admin,
    admin_unlocked: u?.is_admin ? await isAdmin(ctx) : false,
    profile: u ? { name: u.name, venmo_handle: u.venmo_handle, payment_methods: u.payment_methods } : null,
  };
}

const METHOD_TYPES = new Set(['venmo', 'cashapp', 'paypal', 'zelle', 'applepay']);

// Profile page. Only the caller's own row; is_admin is never writable here.
export async function profile_save(ctx, a) {
  const phone = needRealUser(ctx);
  const name  = str(a.name, { min: 1, max: 100, what: 'name' });
  const methods = (Array.isArray(a.payment_methods) ? a.payment_methods : [])
    .slice(0, 10)
    .map(m => {
      const type = String(m?.type || '');
      let handle = String(m?.handle || '').trim().slice(0, 100);
      if (type === 'venmo') handle = handle.replace(/^@/, '');
      if (type === 'cashapp') handle = handle.replace(/^\$/, '');
      return { type, handle };
    })
    .filter(m => METHOD_TYPES.has(m.type) && m.handle);
  const venmo = methods.find(m => m.type === 'venmo')?.handle || null;
  ok(await sb().from('users').upsert(
    { phone, name, venmo_handle: venmo, payment_methods: methods, updated_at: nowIso() },
    { onConflict: 'phone' }
  ));
  ok(await sb().from('guests').update({ name }).eq('phone', phone));
  return { ok: true };
}

// Autocomplete for adding people. Name search only covers people you already share a bill or
// group with; an exact phone lookup returns that one account (name + phone you typed).
export async function users_search(ctx, a) {
  const me_ = needRealUser(ctx);
  if (typeof a.phone === 'string' && a.phone) {
    const phone = normalizePhone(a.phone);
    if (phone.length < 10 || phone.length > 15) return [];
    const r = ok(await sb().from('users').select('name, phone').eq('phone', phone).limit(1));
    return r || [];
  }
  const q = typeof a.q === 'string' ? a.q.trim().slice(0, 60) : '';
  if (q.length < 2) return [];

  const mine = ok(await sb().from('guests').select('bill_id').eq('phone', me_)) || [];
  const owned = ok(await sb().from('bills').select('id').eq('created_by_phone', me_)) || [];
  const billIds = [...new Set([...mine.map(r => r.bill_id), ...owned.map(r => r.id)])].slice(0, 500);
  const myGroups = ok(await sb().from('group_members').select('group_id').eq('phone', me_)) || [];
  const groupIds = myGroups.map(r => r.group_id).slice(0, 200);

  const phones = new Set();
  if (billIds.length) {
    const g = ok(await sb().from('guests').select('phone').in('bill_id', billIds).limit(3000)) || [];
    g.forEach(r => phones.add(r.phone));
  }
  if (groupIds.length) {
    const m = ok(await sb().from('group_members').select('phone').in('group_id', groupIds).limit(3000)) || [];
    m.forEach(r => phones.add(r.phone));
  }
  const list = [...phones].filter(p => p && !p.startsWith('@')).slice(0, 1000);
  if (!list.length) return [];
  const like = '%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%';
  const rows = ok(await sb().from('users').select('name, phone').in('phone', list).ilike('name', like).order('name').limit(5));
  return rows || [];
}
