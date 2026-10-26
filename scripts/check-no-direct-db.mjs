// Guard: the browser must never talk to schema `tab` or the receipts bucket directly again.
// Everything goes through /api/tab (js/api.js). Run:  node scripts/check-no-direct-db.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.claude', '.superpowers', 'docs', 'scripts', 'lib', 'api', 'vendor']); // vendor = third-party libraries copied in unchanged (js/vendor)
const FORBIDDEN = [
  [/\bdb\s*\.\s*from\s*\(/, 'db.from( - direct table access'],
  [/\bdb\s*\n?\s*\.\s*from\s*\(/, 'db.from( - direct table access'],
  [/\.rpc\s*\(/, '.rpc( - direct RPC'],
  [/postgres_changes/, 'postgres_changes - tables are not in the realtime publication'],
  [/getPublicUrl\s*\(/, 'getPublicUrl - the receipts bucket is private'],
  [/storage\s*\.\s*from\s*\([^)]*\)\s*\.\s*(upload|download|list|remove|createSigned)\b/, 'direct storage call (only uploadToSignedUrl is allowed)'],
  [/service_role|SERVICE_KEY\s*=\s*['"]ey/i, 'service key in browser code'],
];

const problems = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name)); continue; }
    if (!/\.(html|js)$/.test(e.name)) continue;
    const file = path.join(dir, e.name);
    const rel = path.relative(root, file).replace(/\\/g, '/');
    const text = fs.readFileSync(file, 'utf8');
    for (const [re, why] of FORBIDDEN) if (re.test(text)) problems.push(`${rel}: ${why}`);
  }
}
walk(root);

// Secrets must never be committed: scan everything tracked-looking for key shapes.
const SECRET_SHAPES = [/sk-ant-[A-Za-z0-9_-]{20,}/, /sbp_[a-f0-9]{30,}/, /vcp_[A-Za-z0-9]{30,}/, /eyJ[A-Za-z0-9_-]{30,}\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}/];
function walkAll(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!['node_modules', '.git', '.vercel'].includes(e.name)) walkAll(path.join(dir, e.name)); continue; }
    if (/\.(png|jpg|ico|zip)$/.test(e.name) || e.name.startsWith('.env')) continue;
    const file = path.join(dir, e.name);
    const text = fs.readFileSync(file, 'utf8');
    for (const re of SECRET_SHAPES) if (re.test(text)) problems.push(`${path.relative(root, file)}: looks like a committed secret (${re})`);
  }
}
walkAll(root);

if (problems.length) {
  console.error('FAIL\n' + problems.map(p => '  ' + p).join('\n'));
  process.exit(1);
}
console.log('ok - no direct database/storage access or committed secrets in browser code');
