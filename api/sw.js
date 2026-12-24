// ============================================================
// TAB - GET /sw.js (rewritten here by vercel.json). Fills lib/sw-template.js with a hash of every page, script, style and
// font in this deployment, so nobody has to remember to bump a version. The CDN keeps the answer until the next deploy.
// ============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['/js/config.js.example', '/waiting-1.html']);

export function build() {
  const list = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).filter(x => x.isFile()).map(x => `${dir}/${x.name}`);
  const names = [...list('').filter(f => /\.html$/.test(f)), ...['/js', '/js/vendor', '/css', '/fonts'].flatMap(list).filter(f => /\.(js|css|woff2)$/.test(f))].filter(f => !SKIP.has(f)).sort();
  const files = Object.fromEntries(names.map(f => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex').slice(0, 12)]));
  const routes = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')).rewrites
    .filter(r => r.destination.endsWith('.html')).map(r => ['^' + r.source.replace(/:[a-z]+/gi, '[^/]+') + '/?$', r.destination]);
  return fs.readFileSync(path.join(root, 'lib/sw-template.js'), 'utf8')
    .replace('const FILES = {};', () => `const FILES = ${JSON.stringify(files)};`)
    .replace('const ROUTES = [];', () => `const ROUTES = ${JSON.stringify(routes)};`);
}

export default function handler(req, res) {
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('Vercel-CDN-Cache-Control', 'max-age=31536000');
  res.statusCode = 200;
  res.end(build());
}
