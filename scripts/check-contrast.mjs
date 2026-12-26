// Text on filled surfaces must be readable: WCAG contrast of at least 4.5:1, in the light and the dark theme.
// Reads the colours from css/style.css, so a changed variable is checked the next time this runs.
//   node scripts/check-contrast.mjs        exit 1 if a pair is under 4.5, or a filled gold surface goes back to the plain accent
import fs from 'node:fs';

const root = new URL('../', import.meta.url), read = f => fs.readFileSync(new URL(f, root), 'utf8');
const css = read('css/style.css').replace(/\/\*[\s\S]*?\*\//g, ''), MIN = 4.5;

// ── Colours ─────────────────────────────────────────────────
const hex = h => { const s = h.replace('#', ''), f = s.length === 3 ? [...s].map(c => c + c).join('') : s; return [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16)); };
const lum = rgb => { const [r, g, b] = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const ratio = (a, b) => { const [x, y] = [lum(hex(a)), lum(hex(b))]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

// Variables of every block with this selector, later ones winning, as the browser reads them.
function vars(selector) {
  const out = {}, blocks = css.matchAll(/([^{}]+)\{([^{}]*)\}/g);
  for (const [, sel, body] of blocks) {
    if (!sel.split(',').some(s => s.trim() === selector)) continue;
    for (const [, k, v] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  }
  return out;
}
const light = vars(':root'), themes = { light, dark: { ...light, ...vars('[data-theme="dark"]') } };
// The background a rule sets: a hex, or the variable name.
function ruleColor(selector, prop = 'background') {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), m = new RegExp(`(?:^|[},])\\s*${esc}\\s*\\{[^}]*?\\b${prop}\\s*:\\s*([^;}]+)`, 'm').exec(css);
  if (!m) throw new Error(`No ${prop} found for ${selector} in css/style.css`);
  return m[1].trim();
}
function resolve(value, theme) {
  const v = /^var\((--[\w-]+)\)$/.exec(value);
  const out = v ? themes[theme][v[1]] : value;
  if (!/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(out || '')) throw new Error(`Cannot read a colour from "${value}" (${theme})`);
  return out;
}

// ── What is checked: [what it is, text, background] ─────────
const PAIRS = [
  ['Gold button (.btn-primary, .pill, the + in the bottom bar)', 'var(--on-accent)', 'var(--accent-fill)'],
  ['Gold button, hover and pressed', 'var(--on-accent)', 'var(--accent-fill-hover)'],
  ['Message (.toast)', ruleColor('.toast', 'color'), ruleColor('.toast')],
  ['Message, success', ruleColor('.toast', 'color'), ruleColor('.toast.success')],
  ['Message, error', ruleColor('.toast', 'color'), ruleColor('.toast.error')],
  ['All claimed tick (.all-claimed-check)', ruleColor('.all-claimed-check', 'color'), ruleColor('.all-claimed-check')],
  ['Map pin with an initial (css/map.css .pin.been)', 'var(--bg)', 'var(--accent-text)'],
];

let bad = 0;
const line = (ok, text) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
for (const theme of Object.keys(themes)) {
  for (const [name, fg, bg] of PAIRS) {
    const [f, b] = [resolve(fg, theme), resolve(bg, theme)], r = ratio(f, b);
    line(r >= MIN, `${r.toFixed(2).padStart(5)}:1  ${theme.padEnd(5)} ${name}: ${f} on ${b}`);
  }
}

// The plain accent stays for lines, icons and outlines. It is too light under white text, so no rule may pair them.
const FILES = ['css', 'js'].flatMap(d => fs.readdirSync(new URL(d + '/', root)).filter(f => /\.(css|js)$/.test(f)).map(f => `${d}/${f}`)).concat(fs.readdirSync(root).filter(f => f.endsWith('.html')));
for (const f of FILES) {
  for (const [rule] of read(f).matchAll(/[^{}]*\{[^{}]*\}/g)) {
    const filled = /background(-color)?\s*:\s*var\(--accent\)/.test(rule), lightText = /(?<![-\w])color\s*:\s*(var\(--on-accent|#fff\b|#ffffff\b|white\b)/i.test(rule);
    if (filled && lightText) line(false, `${f}: light text on the plain accent, use var(--accent-fill): ${rule.trim().split('{')[0].trim().slice(0, 80)}`);
  }
}
const plain = ratio(themes.light['--accent'], themes.light['--on-accent']);
console.log(`\nFor reference, white on the plain accent ${themes.light['--accent']} is ${plain.toFixed(2)}:1, which is why filled surfaces do not use it.`);
if (bad) { console.error(`\n${bad} under ${MIN}:1 or not allowed.`); process.exit(1); }
console.log(`All ${PAIRS.length * 2} pairs are at least ${MIN}:1.`);
