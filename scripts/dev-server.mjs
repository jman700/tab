// Local dev server: static files + vercel.json rewrites + /api/* handlers.
//   node scripts/dev-server.mjs [port]           reads .env.local (gitignored)
//   node scripts/dev-server.mjs [port] --local   in-memory test database with sample data; touches nothing live
// Not deployed - Vercel serves the site in production.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  // .env.local -> process.env (no overriding of real env)
  try {
    for (const line of fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
    }
  } catch { /* no .env.local */ }
}

const rewrites = () => (JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')).rewrites || []).map(r => ({
  re: new RegExp('^' + r.source.replace(/:[a-z]+/gi, '[^/]+') + '$'),
  dest: r.destination,
}));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };

function wrap(res) {
  res.status = code => { res.statusCode = code; return res; };
  res.json = obj => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); return res; };
  return res;
}
const readBody = async req => { const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks); };

// Stand-ins for Supabase storage + realtime, and a browser config that points here instead of the live project.
async function localRoute(req, res, url, backend, base) {
  const store = /^\/storage\/v1\/object\/(upload\/)?sign\/receipts\/(.+)$/.exec(url.pathname);
  if (store) {
    const key = decodeURIComponent(store[2]);
    if (!store[1]) {
      const f = backend.files.get(key);
      if (!f) { res.status(404).json({ error: 'not found' }); return true; }
      res.setHeader('Content-Type', f.type); res.end(f.body); return true;
    }
    let body = await readBody(req), type = req.headers['content-type'] || 'application/octet-stream';
    if (type.startsWith('multipart/')) { // supabase-js sends Blobs as form data
      const fd = await new Response(body, { headers: { 'content-type': type } }).formData();
      for (const v of fd.values()) if (typeof v !== 'string') { body = Buffer.from(await v.arrayBuffer()); type = v.type || 'image/jpeg'; }
    }
    if (backend.putUpload(key, url.searchParams.get('token'), body, type)) res.json({ Key: 'receipts/' + key });
    else res.status(400).json({ error: 'bad upload token' });
    return true;
  }
  // Sign in as a sample person without a PIN: /dev/login?as=5550100001&to=/guide
  if (url.pathname === '/dev/login') {
    const phone = String(url.searchParams.get('as')).replace(/\D/g, ''), to = url.searchParams.get('to');
    const [u] = await backend.sql('select name from tab.users where phone = $1', [phone]);
    if (!u) { res.status(404).json({ error: 'no such sample person' }); return true; }
    const { mintToken } = await import('../lib/tab/core.js');
    res.setHeader('Content-Type', TYPES['.html']);
    res.end(`<script>localStorage.setItem('tab_user', ${JSON.stringify(JSON.stringify({ name: u.name, phone, fingerprint: 'dev-' + phone }))});localStorage.setItem('tab_token', ${JSON.stringify(mintToken(phone, 1))});${to?.startsWith('/') ? `location.replace(${JSON.stringify(to)})` : ''}</script>Signed in as ${u.name}`);
    return true;
  }
  if (url.pathname.startsWith('/realtime/')) { req.resume(); res.status(202).json({}); return true; }
  if (url.pathname === '/js/config.js') {
    res.setHeader('Content-Type', TYPES['.js']); res.setHeader('Cache-Control', 'no-store');
    res.end(fs.readFileSync(path.join(root, 'js/config.js'), 'utf8').replace(/https:\/\/[a-z]+\.supabase\.co/, base));
    return true;
  }
  // Scan endpoints answer with a saved sample (scripts/local/fixtures/parse-receipt.json, ...), never the paid AI.
  const fx = /^\/api\/(parse-[a-z]+)$/.exec(url.pathname);
  if (fx) {
    req.resume();
    const file = path.join(root, 'scripts/local/fixtures', fx[1] + '.json');
    if (fs.existsSync(file)) res.json(JSON.parse(fs.readFileSync(file, 'utf8'))); else res.status(503).json({ error: 'no fixture' });
    return true;
  }
  return false;
}

export async function startServer({ port = 3000, local = false, seed = true } = {}) {
  if (!local) loadEnv();
  let backend = null, base = '';
  const server = http.createServer(async (req, res) => {
    wrap(res);
    const url = new URL(req.url, 'http://localhost');
    try { if (local && await localRoute(req, res, url, backend, base)) return; } catch (e) { console.error(e); return res.status(500).json({ error: String(e) }); }
    if (url.pathname === '/sw.js') url.pathname = '/api/sw';
    if (url.pathname.startsWith('/api/')) {
      const file = path.join(root, 'api', url.pathname.slice(5).replace(/[^a-z0-9-]/gi, '') + '.js');
      if (!fs.existsSync(file)) return res.status(404).json({ error: 'no such function' });
      const raw = (await readBody(req)).toString('utf8');
      try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
      req.query = Object.fromEntries(url.searchParams);
      try {
        const mod = await import(pathToFileURL(file).href + '?t=' + fs.statSync(file).mtimeMs);
        return await mod.default(req, res);
      } catch (e) { console.error(e); return res.status(500).json({ error: String(e) }); }
    }
    let p = url.pathname;
    for (const r of rewrites()) if (r.re.test(p)) { p = r.dest; break; }
    if (p === '/') p = '/index.html';
    const file = path.join(root, p);
    if (!file.startsWith(root) || file.includes(`${path.sep}.env`) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.statusCode = 404; return res.end('Not found');
    }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, ok); });
  base = `http://localhost:${server.address().port}`;
  if (local) {
    // Overwrites any real values in this process, so --local can never reach the live project.
    Object.assign(process.env, { TAB_SUPABASE_URL: base, TAB_SUPABASE_SERVICE_KEY: 'local', TAB_SESSION_SECRET: 'local-only-secret-local-only-secret-1234', TAB_ADMIN_KEY: 'local-admin-key' });
    backend = await (await import('./local/backend.mjs')).createBackend({ base });
    (await import('../lib/tab/core.js')).useClient(backend.client);
    if (seed) await (await import('./local/seed.mjs')).seed(backend);
  }
  return { base, backend, stop: async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await backend?.pg.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const local = process.argv.includes('--local');
  const port = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) || process.env.PORT || 3000);
  const s = await startServer({ port, local });
  console.log(`tab dev server on ${s.base}${local ? ' (in-memory sample data)' : ''}`);
}
