// ============================================================
// TAB — Utilities
// ============================================================

// ── Payment methods ──────────────────────────────────────────
const PAYMENT_METHODS_CONFIG = {
  venmo:    { label: 'Venmo',      prefix: '@', placeholder: 'username',        color: '#3D95CE' },
  cashapp:  { label: 'Cash App',   prefix: '$', placeholder: 'cashtag',         color: '#00A844' },
  paypal:   { label: 'PayPal',     prefix: '',  placeholder: 'username',         color: '#0070BA' },
  zelle:    { label: 'Zelle',      prefix: '',  placeholder: 'email or phone',   color: '#6D1ED4' },
  applepay: { label: 'Apple Cash', prefix: '',  placeholder: 'Apple ID or name', color: '#1c1c1e' },
};

// Returns a deep-link URL string, or null if the method has no deep link.
function paymentDeepLink(type, handle, usdAmt, note) {
  const h = (handle || '').trim();
  if (!h) return null;
  switch (type) {
    case 'venmo':
      return usdAmt
        ? `venmo://paycharge?txn=pay&recipients=${encodeURIComponent(h)}&amount=${usdAmt}&note=${encodeURIComponent(note || '')}`
        : null;
    case 'cashapp': {
      const tag = h.startsWith('$') ? h : '$' + h;
      return `https://cash.app/${encodeURIComponent(tag)}${usdAmt ? '/' + usdAmt : ''}`;
    }
    case 'paypal':
      return `https://paypal.me/${encodeURIComponent(h)}${usdAmt ? '/' + usdAmt : ''}`;
    default:
      return null;
  }
}

// Returns handle formatted for display (@user, $tag, etc.).
function paymentDisplayHandle(type, handle) {
  const h = (handle || '').trim();
  if (!h) return '';
  if (type === 'venmo')   return '@' + h.replace(/^@/, '');
  if (type === 'cashapp') return h.startsWith('$') ? h : '$' + h;
  return h;
}

// Normalizes a handle for storage (strips prefix).
function paymentNormalizeHandle(type, handle) {
  const h = (handle || '').trim();
  return type === 'venmo' || type === 'cashapp' ? h.replace(/^[@$]/, '') : h;
}

// What is wrong with a handle, in words for the person who typed it, or '' when it is fine.
function paymentHandleProblem(type, handle) {
  const h = paymentNormalizeHandle(type, handle), c = PAYMENT_METHODS_CONFIG[type];
  if (!h) return `Add your ${c.label} ${c.placeholder}, or remove this line.`;
  if ((type === 'venmo' || type === 'cashapp') && !/^[A-Za-z0-9_-]+$/.test(h)) return `A ${c.label} ${c.placeholder} has only letters, numbers, - and _, with no spaces.`;
  return '';
}

// ── Currency list ────────────────────────────────────────────
const CURRENCIES = [
  { code: 'USD', name: 'US Dollar'          },
  { code: 'EUR', name: 'Euro'               },
  { code: 'GBP', name: 'British Pound'      },
  { code: 'MXN', name: 'Mexican Peso'       },
  { code: 'CAD', name: 'Canadian Dollar'    },
  { code: 'AUD', name: 'Australian Dollar'  },
  { code: 'JPY', name: 'Japanese Yen'       },
  { code: 'CNY', name: 'Chinese Yuan'       },
  { code: 'BRL', name: 'Brazilian Real'     },
  { code: 'INR', name: 'Indian Rupee'       },
  { code: 'KRW', name: 'Korean Won'         },
  { code: 'SGD', name: 'Singapore Dollar'   },
  { code: 'HKD', name: 'Hong Kong Dollar'   },
  { code: 'CHF', name: 'Swiss Franc'        },
  { code: 'NOK', name: 'Norwegian Krone'    },
  { code: 'SEK', name: 'Swedish Krona'      },
  { code: 'NZD', name: 'New Zealand Dollar' },
  { code: 'ZAR', name: 'South African Rand' },
  { code: 'AED', name: 'UAE Dirham'         },
  { code: 'THB', name: 'Thai Baht'          },
  { code: 'MYR', name: 'Malaysian Ringgit'  },
  { code: 'PHP', name: 'Philippine Peso'    },
  { code: 'IDR', name: 'Indonesian Rupiah'  },
  { code: 'COP', name: 'Colombian Peso'     },
  { code: 'CLP', name: 'Chilean Peso'       },
  { code: 'PEN', name: 'Peruvian Sol'       },
  { code: 'ARS', name: 'Argentine Peso'     },
];

function fmtCurrency(amount, code) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code || 'USD' }).format(amount || 0);
  } catch {
    return `${code} ${(amount || 0).toFixed(2)}`;
  }
}

const _rateCache = {};
async function getExchangeRate(from, to) {
  if (!from || from === to) return 1;
  const key = `${from}_${to}`;
  if (_rateCache[key]) return _rateCache[key];
  try {
    const res  = await fetch(`/api/exchange-rate?from=${from}&to=${to}`);
    if (!res.ok) return null;
    const data = await res.json();
    const rate = data.rate;
    if (rate) _rateCache[key] = rate;
    return rate || null;
  } catch {
    return null;
  }
}

// ── Amount formatting ────────────────────────────────────────
function fmt(n, currency = '') {
  const abs = Math.abs(n || 0);
  const hasCents = abs % 1 !== 0;
  const s = abs.toLocaleString('en-US', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return currency ? `${currency}${s}` : `$${s}`;
}

function fmtFull(n) {
  return `$${(n || 0).toFixed(2)}`;
}

// ── Date ────────────────────────────────────────────────────
function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDateShort(iso) {
  if (!iso) return '';
  // DATE strings (YYYY-MM-DD) must be parsed as local, not UTC midnight
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ── HTML escaping ────────────────────────────────────────────
function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Initials ────────────────────────────────────────────────
function getInitials(name) {
  return (name || '')
    .trim()
    .split(/\s+/)
    .map(p => p[0] || '')
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

// ── Colors ─ consistent color per person ────────────────────
const PERSON_COLORS = [
  '#C4813A', '#5B9BD5', '#6DB87A', '#C47A5B',
  '#9B6BC4', '#5BB8C4', '#C45B8A', '#8AC45B',
];

function getPersonColor(index) {
  return PERSON_COLORS[index % PERSON_COLORS.length];
}

function getPersonColorByPhone(phone, guestList) {
  const idx = guestList.findIndex(g => g.phone === phone);
  return idx >= 0 ? getPersonColor(idx) : PERSON_COLORS[0];
}

// ── Tax and fee lines ─────────────────────────────────────────
// A bill can say "tax is already in the prices". Its tax lines are then not charged again,
// but fees (delivery, service, ...) always are.
const TAX_WORDS = /(^|[^\p{L}])(tax|taxes|iva|i\.v\.a|vat|gst|hst|pst|qst|igv|itbis|mwst|tva|icms|ieps|impuestos?)(?![\p{L}])/iu;
const FEE_WORDS = /(^|[^\p{L}])(fees?|deliver(y|ies)|service|servicio|surcharge|gratuity|propina|charges?|cover|cubierto|envio|envío|bags?|corkage|booking|reservation)(?![\p{L}])/iu;
const isTaxLabel = label => TAX_WORDS.test(label || '');
// Lines saved by this version carry kind 'tax' | 'fee'. Older ones are judged by name, and only a
// clear fee is ever added to a tax-included bill.
const isFeeLine  = t => t.kind ? t.kind === 'fee' : !isTaxLabel(t.label) && FEE_WORDS.test(t.label || '');

// [{ label, amount }] charged on top of the items.
function getBillTaxLines(bill) {
  const lines = (Array.isArray(bill.tax_items) ? bill.tax_items : []).filter(t => t.amount > 0);
  if (bill.tax_included) return lines.filter(isFeeLine);
  if (lines.length) return lines;
  return bill.tax_amount > 0 ? [{ label: 'Tax', amount: bill.tax_amount }] : [];
}

function getBillTotalTax(bill) {
  return getBillTaxLines(bill).reduce((s, t) => s + t.amount, 0);
}

// ── Money: the one place shares are worked out ────────────────
// Smallest unit of a currency: 100 per dollar, 1 per yen.
function currencyScale(code) {
  try { return 10 ** new Intl.NumberFormat('en-US', { style: 'currency', currency: code || 'USD' }).resolvedOptions().maximumFractionDigits; }
  catch { return 100; }
}

// Round amounts to whole units so they add up to exactly round(sum): largest remainder.
function splitExact(amounts, scale = 100) {
  const exact = amounts.map(a => Math.round(a * scale * 1e6) / 1e6);
  const units = exact.map(Math.floor);
  let left = Math.round(exact.reduce((s, n) => s + n, 0) + 1e-6) - units.reduce((s, n) => s + n, 0);
  const order = exact.map((n, i) => [n - units[i], i]).filter(([f]) => f > 0).sort((x, y) => y[0] - x[0] || x[1] - y[1]);
  for (const [, i] of order) { if (left <= 0) break; units[i]++; left--; }
  return units.map(u => u / scale);
}

// Everything the bill adds up to, before anyone claims. A fixed tip wins over the percentage.
function getBillTotals(items, bill) {
  const subtotal     = items.reduce((s, i) => s + i.price * i.quantity, 0);
  const itemDiscount = items.reduce((s, i) => s + (i.discount || 0) * i.quantity, 0);
  const discount     = bill.discount_amount || 0;
  const taxLines     = getBillTaxLines(bill);
  const tax          = taxLines.reduce((s, t) => s + t.amount, 0);
  const tipIsFixed   = bill.tip_fixed_amount > 0;
  const tip          = tipIsFixed ? bill.tip_fixed_amount : subtotal * (bill.tip_percentage || 0) / 100;
  return { subtotal, itemDiscount, discount, taxLines, tax, tip, tipIsFixed, total: subtotal - itemDiscount - discount + tax + tip };
}

function tipLabel(totals, bill) {
  return totals.tipIsFixed ? 'Tip' : `Tip (${Math.round((bill.tip_percentage || 0) * 100) / 100}%)`;
}

// Who owes what. Returns:
//   total, unclaimed      the bill total and the part nobody has claimed yet
//   owes[phone]           what that person pays (someone covered pays 0, whoever covers them pays both)
//   own[phone]            their own share, before covering
//   lines[phone]          [{ item, units, split, amount }] what they claimed (split = most people on one unit)
//   units, unclaimedUnits, allClaimed
// sum(owes) + unclaimed === total, to the cent. With `rate` every amount is converted to USD first.
function getBillShares(claims, items, guests, bill, rate = 0) {
  const t = getBillTotals(items, bill), k = rate || 1;
  const scale = currencyScale(rate ? 'USD' : bill.currency);
  const guestOf = Object.fromEntries(guests.map(g => [g.phone, g]));
  const heads = phone => guestOf[phone]?.headcount || 1;

  // What each item weighs when tax, tip and discount are shared out. Free or fully discounted
  // bills have no prices to go by, so fall back to list prices, then to one per item.
  const net = i => i.price - (i.discount || 0);
  const weigh = [net, i => i.price, () => 1].find(f => items.reduce((s, i) => s + f(i) * i.quantity, 0) > 0) || net;
  const allWeight = items.reduce((s, i) => s + weigh(i) * i.quantity, 0);

  const byUnit = {};
  for (const c of claims) (byUnit[`${c.item_id}-${c.unit_index}`] ||= new Set()).add(c.guest_phone);

  const food = {}, weight = {}, lines = {};
  let units = 0, unclaimedUnits = 0, unclaimedFood = 0, unclaimedWeight = 0;
  for (const item of items) {
    const mine = {};
    for (let u = 0; u < item.quantity; u++) {
      units++;
      const people = [...(byUnit[`${item.id}-${u}`] || [])];
      if (!people.length) { unclaimedUnits++; unclaimedFood += net(item); unclaimedWeight += weigh(item); continue; }
      const all = people.reduce((s, p) => s + heads(p), 0);
      for (const p of people) {
        const part = heads(p) / all;
        food[p]   = (food[p] || 0) + net(item) * part;
        weight[p] = (weight[p] || 0) + weigh(item) * part;
        const l = mine[p] ||= { item, units: 0, split: 1, amount: 0 };
        l.units++; l.split = Math.max(l.split, people.length); l.amount += net(item) * part * k;
      }
    }
    for (const [p, l] of Object.entries(mine)) (lines[p] ||= []).push(l);
  }

  // An equal tip goes by head among the people who claimed something.
  const active = [...guests.map(g => g.phone).filter(p => p in food), ...Object.keys(food).filter(p => !guestOf[p])];
  const equalTip = bill.tip_split_type === 'equal' && active.length > 0;
  const allHeads = active.reduce((s, p) => s + heads(p), 0);
  const extra = t.tax - t.discount + (equalTip ? 0 : t.tip);
  const share = w => allWeight > 0 ? w / allWeight : 0;
  const exact = active.map(p => food[p] + extra * share(weight[p]) + (equalTip ? t.tip * heads(p) / allHeads : 0));
  const claimedSum = exact.reduce((s, n) => s + n, 0);
  if (unclaimedUnits || !active.length) exact.push(t.total - claimedSum);

  const rounded = splitExact(exact.map(n => n * k), scale);
  const own = {}, owes = {};
  for (const g of guests) own[g.phone] = owes[g.phone] = 0;
  active.forEach((p, i) => { own[p] = rounded[i]; owes[p] ||= 0; });

  // Follow "covered by" to the person who really pays; ignore links that lead nowhere or in a circle.
  const payerOf = phone => {
    const seen = new Set();
    let p = phone;
    while (guestOf[p]?.covered_by_phone && guestOf[guestOf[p].covered_by_phone]) {
      if (seen.has(p)) return phone;
      seen.add(p); p = guestOf[p].covered_by_phone;
    }
    return p;
  };
  const add = (x, y) => Math.round((x + y) * scale) / scale;
  for (const p of active) owes[payerOf(p)] = add(owes[payerOf(p)] || 0, own[p]);

  return {
    total: rounded.reduce(add, 0),
    unclaimed: rounded.length > active.length ? rounded.at(-1) : 0,
    owes, own, lines, units, unclaimedUnits, allClaimed: units > 0 && unclaimedUnits === 0,
  };
}

// What one person pays on a bill.
function getPersonShare(phone, claims, items, guests, bill) {
  return getBillShares(claims, items, guests, bill).owes[phone] || 0;
}

// ── Toast ───────────────────────────────────────────────────
let toastContainer;

// An open native <dialog> covers everything outside it, so messages move into it while it is open.
function ensureToastContainer() {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
  }
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body;
  if (toastContainer.parentNode !== host) {
    host.appendChild(toastContainer);
    if (host !== document.body) host.addEventListener('close', () => ensureToastContainer(), { once: true });
  }
  return toastContainer;
}

// action (optional): { label, run } adds a button to the message, such as Undo.
function showToast(msg, type = '', duration = 2800, action = null) {
  const container = ensureToastContainer();
  container.setAttribute('role', 'status');
  container.setAttribute('aria-live', 'polite');
  const el = document.createElement('div');
  el.className = `toast${type ? ` ${type}` : ''}`;
  el.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast-action'; b.textContent = action.label;
    b.addEventListener('click', action.run, { once: true });
    el.classList.add('has-action');
    el.appendChild(b);
  }
  el.addEventListener('click', () => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); });
  container.appendChild(el);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => el.classList.add('show'));
  });
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, duration);
}

// Friendly wrapper for backend errors — users never see raw Postgres/Supabase
// internals; the real error goes to the console for debugging.
function friendlyError(err, fallback = 'Something went wrong. Try again.') {
  console.error(err);
  return fallback;
}

// ── Dialogs ─────────────────────────────────────────────────
// Keep Tab inside `el` while it is open.
function trapTab(e, el) {
  if (e.key !== 'Tab') return;
  const can = [...el.querySelectorAll('a[href], button, input, select, textarea, [tabindex="0"]')].filter(x => !x.disabled && x.offsetParent !== null);
  if (!can.length) { e.preventDefault(); return; }
  const first = can[0], last = can[can.length - 1], at = document.activeElement;
  if (!el.contains(at)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && (at === first || at === el)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
}

// Small centred dialog. `html` must already be escaped and hold an <h2>. Returns { el, close(result), done }.
// Escape, the backdrop and [data-close] close it; focus goes in, stays in, and returns to where it was.
function openDialog(html) {
  const prevFocus = document.activeElement, prevOverflow = document.body.style.overflow;
  const backdrop = document.createElement('div'), el = document.createElement('div');
  backdrop.className = 'sheet-backdrop visible';
  backdrop.style.zIndex = 450; // above the pass-the-phone and pick-your-name screens
  el.className = 'dialog';
  el.tabIndex = -1;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
  el.innerHTML = html;
  const title = el.querySelector('h2');
  if (title) { title.id ||= 'dialog-title'; el.setAttribute('aria-labelledby', title.id); }
  document.body.append(backdrop, el);
  document.body.style.overflow = 'hidden';
  let finish;
  const done = new Promise(r => { finish = r; });
  function close(result) {
    document.removeEventListener('keydown', onKey, true);
    if (el.classList.contains('leaving')) return;
    el.inert = true; backdrop.classList.add('leaving');
    Motion.leave(el).then(() => { backdrop.remove(); el.remove(); });
    document.body.style.overflow = prevOverflow;
    if (prevFocus && document.contains(prevFocus)) prevFocus.focus();
    finish(result);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else trapTab(e, el);
  }
  document.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('click', () => close());
  el.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
  (el.querySelector('[autofocus]') || el).focus();
  return { el, close, done };
}

// Replaces native confirm(). Returns a Promise<boolean>: if (!(await confirmDialog({...}))) return;
async function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  const d = openDialog(`
    <h2>${escHtml(title)}</h2>
    ${message ? `<p>${escHtml(message)}</p>` : ''}
    <div class="dialog-actions">
      <button type="button" class="btn btn-secondary" data-close>${escHtml(cancelLabel)}</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok autofocus>${escHtml(confirmLabel)}</button>
    </div>`);
  d.el.querySelector('[data-ok]').addEventListener('click', () => d.close(true));
  return !!(await d.done);
}

// Tapping a link on a page with unsaved changes asks first. unsaved() says whether there are any;
// left() runs once the person chose to leave, before the page goes away.
function askBeforeLeaving(unsaved, left = () => {}) {
  document.addEventListener('click', async e => {
    const a = e.target.closest?.('a[href]');
    if (!a || a.target === '_blank' || e.ctrlKey || e.metaKey || e.shiftKey || !unsaved()) return;
    e.preventDefault(); e.stopPropagation();
    if (!(await confirmDialog({ title: 'Leave without saving?', message: 'What you changed here is not saved yet.', confirmLabel: 'Leave', cancelLabel: 'Stay' }))) return;
    left();
    navigateTo(a.href);
  }, true);
}

// ── Activity log ────────────────────────────────────────────
// Fire-and-forget audit trail. Money disputes get resolved by the log.
// verb examples: 'claimed', 'unclaimed', 'joined', 'guest_added',
// 'guest_removed', 'closed', 'reopened', 'expense_added', 'expense_edited',
// 'expense_deleted', 'settled', 'member_added', 'member_removed',
// 'bill_linked', 'bill_unlinked', 'finalized'
function logActivity({ billId = null, groupId = null, verb, detail = {} }) {
  try {
    const u = Auth.getUser();
    if (!u) return;
    // The server records the actor from the session; the name is display-only.
    Api.call('activity_add', { bill_id: billId, group_id: groupId, actor_name: u.name, verb, detail }).then(() => {});
  } catch { /* never block the action being logged */ }
}

function describeActivity(a) {
  const d = a.detail || {};
  const who = a.actor_name;
  switch (a.verb) {
    case 'claimed':         return `${who} claimed ${d.item || 'an item'}`;
    case 'unclaimed':       return `${who} unclaimed ${d.item || 'an item'}`;
    case 'joined':          return `${who} joined the bill`;
    case 'guest_added':     return `${who} added ${d.name || 'a guest'}`;
    case 'guest_removed':   return `${who} removed ${d.name || 'a guest'}`;
    case 'split_rest':      return `${who} split ${d.items === 1 ? 'the last unclaimed item' : `${d.items || 'the'} unclaimed items`} between everyone`;
    case 'said_paid':       return `${who} said they paid`;
    case 'closed':          return `${who} closed the bill`;
    case 'reopened':        return `${who} reopened ${d.what || 'the bill'}`;
    case 'expense_added':   return `${who} added "${d.description || 'an expense'}" (${d.amount || ''})`;
    case 'expense_edited':  return `${who} edited "${d.description || 'an expense'}"`;
    case 'expense_deleted': return `${who} deleted "${d.description || 'an expense'}" (${d.amount || ''})`;
    case 'settled':         return `${who} recorded ${d.from || '?'} paying ${d.to || '?'} ${d.amount || ''}`;
    case 'settlement_deleted': return `${who} deleted the payment of ${d.amount || ''} from ${d.from || '?'} to ${d.to || '?'}`;
    case 'member_added':    return `${who} added ${d.name || 'a member'}`;
    case 'member_removed':  return `${who} removed ${d.name || 'a member'}`;
    case 'bill_linked':     return `${who} moved bill "${d.name || ''}" into the group`;
    case 'bill_unlinked':   return `${who} removed bill "${d.name || ''}" from the group`;
    case 'finalized':       return `${who} finalized the group`;
    default:                return `${who}: ${a.verb}`;
  }
}

function timeAgo(ts) {
  const s = Math.floor((Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60)     return 'just now';
  if (s < 3600)   return `${Math.floor(s / 60)}m ago`;
  if (s < 86400)  return `${Math.floor(s / 3600)}h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)}d ago`;
  return formatDateShort(ts);
}

// ── SMS reminder deep link ──────────────────────────────────
// `sms:?&body=` opens the user's Messages app with prefilled text on both
// iOS and Android. With a real phone number it is addressed to them; without one the sender picks who to text.
function smsReminderLink(message, phone = '') {
  const to = /^\d{7,15}$/.test(phone || '') ? (phone.length === 10 ? '+1' : phone.length > 10 ? '+' : '') + phone : '';
  return `sms:${to}?&body=${encodeURIComponent(message)}`;
}

// ── Clipboard ───────────────────────────────────────────────
async function copyToClipboard(text, done = 'Link copied') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(done, 'success');
    return true;
  } catch {
    const link = /^https?:/.test(text);
    const d = openDialog(`
      <h2>${link ? 'Copy this link' : 'Copy this'}</h2>
      <p>Your browser did not let Tab copy it. Tap the text, then choose Copy.</p>
      <input class="input" type="text" readonly value="${escHtml(text)}" aria-label="${link ? 'Link' : 'Text'} to copy" autofocus />
      <button type="button" class="btn btn-secondary btn-full mt-16" data-close>Done</button>`);
    const input = d.el.querySelector('input'), all = () => input.setSelectionRange(0, input.value.length);
    input.addEventListener('focus', all); input.addEventListener('click', all);
    all();
    return false;
  }
}

// ── URL helpers ─────────────────────────────────────────────
function getBillIdFromUrl() {
  return window.location.pathname.split('/').filter(Boolean).pop() || null;
}

function navigateTo(path) {
  window.location.href = path;
}

// ── DOM helpers ─────────────────────────────────────────────
function $(id)    { return document.getElementById(id); }
function $$(sel)  { return [...document.querySelectorAll(sel)]; }
function show(el) { if (el) el.classList.remove('hidden'); }
function hide(el) { if (el) el.classList.add('hidden'); }

function setHTML(id, html) {
  const el = $(id);
  if (el) el.innerHTML = html;
}

function setText(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
}

// ── Sheet / overlay helpers ──────────────────────────────────
// Escape closes the top sheet, body scroll is locked while any sheet is open,
// and focus returns to the element that opened it.
const _sheetStack = [];

function _sheetKeyHandler(e) {
  if (_sheetStack.length === 0 || document.querySelector('.dialog:not(.leaving)')) return;
  const top = _sheetStack[_sheetStack.length - 1];
  if (e.key === 'Escape') closeSheet(top.backdropId, top.sheetId);
  else trapTab(e, $(top.sheetId));
}

function openSheet(backdropId, sheetId) {
  const backdrop = $(backdropId);
  const sheet    = $(sheetId);
  if (!backdrop || !sheet) return;

  _sheetStack.push({ backdropId, sheetId, prevFocus: document.activeElement });
  if (_sheetStack.length === 1) {
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', _sheetKeyHandler);
  }
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  const title = sheet.querySelector('h2');
  if (title) { title.id ||= sheetId + '-title'; sheet.setAttribute('aria-labelledby', title.id); }
  sheet.tabIndex = -1;
  sheet.scrollTop = 0;

  backdrop.style.display = 'block';
  sheet.style.display    = 'block';
  sheet.focus({ preventScroll: true });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      backdrop.classList.add('visible');
      sheet.classList.add('visible');
    });
  });
}

function closeSheet(backdropId, sheetId) {
  const backdrop = $(backdropId);
  const sheet    = $(sheetId);
  if (!backdrop || !sheet) return;

  const idx = _sheetStack.findIndex(s => s.sheetId === sheetId);
  let prevFocus = null;
  if (idx >= 0) {
    prevFocus = _sheetStack[idx].prevFocus;
    _sheetStack.splice(idx, 1);
  }
  if (_sheetStack.length === 0) {
    document.body.style.overflow = '';
    document.removeEventListener('keydown', _sheetKeyHandler);
  }

  backdrop.classList.remove('visible');
  sheet.classList.remove('visible');
  setTimeout(() => {
    if (_sheetStack.some(s => s.sheetId === sheetId)) return; // opened again meanwhile
    backdrop.style.display = 'none';
    sheet.style.display    = 'none';
    if (prevFocus?.focus && document.contains(prevFocus)) prevFocus.focus();
  }, 300);
}

// ── Debounce ─────────────────────────────────────────────────
function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ── Number input guard ───────────────────────────────────────
function toNum(val, fallback = 0) {
  const n = parseFloat(val);
  return isNaN(n) ? fallback : n;
}

// ── Image helpers (OCR) ──────────────────────────────────────
function compressImage(file, maxPx = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale   = Math.min(1, maxPx / Math.max(img.width, img.height));
      const canvas  = document.createElement('canvas');
      canvas.width  = Math.round(img.width  * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality).split(',')[1]);
    };
    img.onerror = reject;
    img.src = url;
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
