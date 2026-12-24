// ============================================================
// TAB - PINs, security questions and one-time codes: hashing, rules, attempt limits.
// Server-side only.
// ============================================================
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { sb, ok, bad, conflict, str, safeEqual, ApiError } from './core.js';

const scrypt = promisify(crypto.scrypt);

// Every PIN, answer and code gets its own salt.
export async function hashSecret(text) {
  const salt = crypto.randomBytes(16);
  return `s1$${salt.toString('base64url')}$${(await scrypt(text, salt, 32)).toString('base64url')}`;
}
// With no stored hash it does the same work and says no, so a missing account does not answer faster.
export async function checkSecret(text, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  const got  = await scrypt(text, Buffer.from(salt || 'no-such-account', 'base64url'), 32);
  const want = Buffer.from(hash || '', 'base64url');
  return kind === 's1' && want.length === got.length && crypto.timingSafeEqual(got, want);
}

// ── PIN rules ───────────────────────────────────────────────
export function pinFormat(v) {
  if (typeof v !== 'string' || !/^\d{4,6}$/.test(v)) throw bad('A PIN is 4 to 6 digits.', 'bad_pin');
  return v;
}
export function newPin(v, phone) {
  const pin = pinFormat(v);
  const run = '01234567890123456789', back = '98765432109876543210';
  if (/^(\d)\1+$/.test(pin) || run.includes(pin) || back.includes(pin) || phone.endsWith(pin)) {
    throw bad('That PIN is too easy to guess. Avoid repeated digits, runs like 1234, and the end of your phone number.', 'weak_pin');
  }
  return pin;
}

// ── Security questions ──────────────────────────────────────
export const QUESTIONS = {
  first_car:      'What was your first car?',
  first_street:   'What street did you grow up on?',
  first_concert:  'What was the first concert you went to?',
  nickname:       'What was your childhood nickname?',
  first_job:      'Where was your first job?',
  best_friend:    'Who was your best friend when you were ten?',
  first_teacher:  'What was the name of your favorite teacher?',
  first_flight:   'Where did you go on your first flight?',
  first_pet:      'What was the name of your first pet?',
  parents_met:    'In what city did your parents meet?',
};
const answerText = a => str(a, { max: 100, what: 'answer' }).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');

// [{ q, a }] x2 -> checked, not yet hashed.
export function newQuestions(list) {
  if (!Array.isArray(list) || list.length !== 2) throw bad('Choose two security questions and answer both.');
  const out = list.map(x => ({ q: String(x?.q), a: answerText(x?.a ?? '') }));
  if (out.some(x => !Object.hasOwn(QUESTIONS, x.q))) throw bad('Choose a question from the list.');
  if (out[0].q === out[1].q) throw bad('Choose two different questions.');
  if (out.some(x => x.a.length < 2)) throw bad('Answer both questions with at least 2 letters.');
  return out;
}
export const hashQuestions = list => Promise.all(list.map(async x => ({ q: x.q, hash: await hashSecret(x.a) })));

// Always checks both answers and never says which one was wrong.
export async function checkAnswers(answers, stored) {
  const given = Array.isArray(answers) ? answers : [];
  const res = await Promise.all([0, 1].map(i => checkSecret(answerText(given[i] ?? ''), stored?.[i]?.hash)));
  return res[0] && res[1];
}
// The pair shown for a phone with no questions on file: made up, but the same every time.
export function decoyQuestions(phone) {
  const h = crypto.createHmac('sha256', process.env.TAB_SESSION_SECRET || '').update('questions:' + phone).digest();
  const all = Object.values(QUESTIONS), i = h[0] % all.length, j = (i + 1 + h[1] % (all.length - 1)) % all.length;
  return [all[i], all[j]];
}

// ── One-time codes from the admin ───────────────────────────
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1
export const codeText = c => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
export function newCode() { // 12 characters = 60 bits
  const c = Array.from(crypto.randomBytes(12), b => CODE_CHARS[b % 32]).join('');
  return c.replace(/(.{4})(?=.)/g, '$1-');
}

// ── Rows and attempt limits ─────────────────────────────────
export const getSecrets = async phone => ok(await sb().from('user_secrets').select('*').eq('phone', phone).maybeSingle());
// Attempts can only be counted on a row that exists. The account must exist too (foreign key).
export async function ensureSecrets(phone) {
  ok(await sb().from('user_secrets').upsert({ phone }, { onConflict: 'phone', ignoreDuplicates: true }));
}

export function lockedError(until) {
  const mins = until ? Math.max(1, Math.ceil((new Date(until) - Date.now()) / 60000)) : 15;
  const when = mins < 60 ? `${mins} minute${mins === 1 ? '' : 's'}` : `${Math.ceil(mins / 60)} hour${mins <= 60 ? '' : 's'}`;
  return new ApiError(429, 'locked', `Too many wrong tries. Try again in ${when}.`);
}

// Counts the try BEFORE the secret is looked at (so parallel guesses cannot slip past), then runs `check`.
// A right answer clears the counter; a wrong one throws `wrong`, or the lock it caused.
export async function guarded(phone, kind, check, wrong) {
  const r = ok(await sb().rpc('secret_attempt', { p_phone: phone, p_kind: kind }))?.[0];
  if (!r?.allowed) throw lockedError(r?.locked_until);
  if (!(await check())) throw r.locked_until ? lockedError(r.locked_until) : wrong;
  ok(await sb().from('user_secrets').update({ [`${kind}_fails`]: 0, [`${kind}_locked_until`]: null }).eq('phone', phone));
}

export const wrongPin  = () => new ApiError(403, 'wrong_pin', 'That phone number and PIN do not match.');
export const wrongAnswers = () => new ApiError(403, 'wrong_answers', 'Those answers do not match. Check both and try again.');
export const wrongCode = () => new ApiError(403, 'wrong_code', 'That code is not right, or it has expired. Ask for a new one.');

// One-time code, or the admin key when this account is an admin.
// A right admin key works even while the tries are locked, so nobody can lock the admin out for good by guessing on purpose.
// Only a key too long to guess gets that; a short one stays behind the limit.
const LONG_KEY = 20;
export async function guardCode(user, code) {
  await ensureSecrets(user.phone);
  const adminKey = process.env.TAB_ADMIN_KEY || '';
  if (user.is_admin && adminKey.length >= LONG_KEY && safeEqual(String(code).trim(), adminKey)) return;
  await guarded(user.phone, 'qa', async () => {
    const s = await getSecrets(user.phone), key = process.env.TAB_ADMIN_KEY || '';
    const right = await checkSecret(codeText(code), s?.reset_code_hash);
    if (right && new Date(s.reset_expires_at) > new Date()) return true;
    return !!(user.is_admin && key && safeEqual(String(code).trim(), key));
  }, wrongCode());
}

// Replaces the PIN, signs out every device and returns the new session version. `seen` is the row the decision was made on:
// if anything replaced the PIN or used the code in between, nothing is written.
// The new version is random: every new PIN changes it,
// and a token kept from a deleted account with the same number can never match.
export async function replacePin(seen, pin, questions) {
  let version;
  do version = crypto.randomInt(2, 2 ** 30); while (version === seen.session_version);
  const patch = {
    pin_hash: await hashSecret(pin), pin_set_at: new Date().toISOString(), updated_at: new Date().toISOString(), session_version: version,
    pin_fails: 0, pin_locked_until: null, qa_fails: 0, qa_locked_until: null, reset_code_hash: null, reset_expires_at: null,
  };
  if (questions) patch.questions = await hashQuestions(questions);
  const rows = ok(await sb().from('user_secrets').update(patch).eq('phone', seen.phone).eq('session_version', seen.session_version).select('phone'));
  if (!rows?.length) throw conflict('Your PIN was just changed somewhere else. Sign in with the new one.');
  return version;
}
