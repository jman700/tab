// LOCAL ONLY - look at a page in a hidden headless Chrome at phone width. Never opens a window or touches the real browser.
//   node scripts/local/shot.mjs <out.png> <url> [--as 5550100001] [--dark] [--w 390] [--h 844] [--full] [--wait 800] [--geo 28.55,-81.36 | --geo deny] [--calm] [--js "expression"]...
// Several --js steps run in order (await allowed, 400 ms apart). Prints console errors, failed requests, third-party hosts and each step's result.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2), opt = { js: [], w: 390, h: 844, wait: 900 }, pos = [];
for (let i = 0; i < argv.length; i++) {
  const k = argv[i].replace(/^--/, '');
  if (!argv[i].startsWith('--')) pos.push(argv[i]); else if (k === 'js') opt.js.push(argv[++i]); else if (k === 'dark' || k === 'full' || k === 'calm') opt[k] = true; else opt[k] = argv[++i];
}
const [out, url] = pos;
if (!out || !url) { console.error('usage: shot.mjs <out.png> <url> [options]'); process.exit(2); }
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(fs.existsSync);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-shot-'));
const chrome = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--hide-scrollbars', '--disable-gpu', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let code = 0;
try {
  const ws0 = await new Promise((ok, no) => { let s = ''; chrome.stderr.on('data', d => { s += d; const m = /ws:\/\/127[^\s]+/.exec(s); if (m) ok(m[0]); }); setTimeout(() => no(new Error('chrome did not start')), 15000); });
  const page = (await (await fetch(`http://127.0.0.1:${new URL(ws0).port}/json`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const waiting = new Map(), origin = new URL(url).origin;
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); return; }
    const p = m.params;
    if (m.method === 'Runtime.exceptionThrown') console.log('ERROR', p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && p.type === 'error') console.log('console.error', p.args.map(a => a.value ?? a.description).join(' '));
    if (m.method === 'Network.responseReceived' && p.response.status >= 400) console.log('HTTP', p.response.status, p.response.url);
    if (m.method === 'Network.requestWillBeSent' && /^https?:/.test(p.request.url) && new URL(p.request.url).origin !== origin) console.log('THIRD PARTY', p.request.url);
  };
  const cdp = (method, params = {}) => new Promise(r => { const id = ++n; waiting.set(id, m => r(m.result ?? m.error)); ws.send(JSON.stringify({ id, method, params })); });
  await cdp('Runtime.enable'); await cdp('Network.enable'); await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: +opt.w, height: +opt.h, deviceScaleFactor: 2, mobile: +opt.w < 700 });
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: opt.dark ? 'dark' : 'light' }, ...(opt.calm ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [])] });
  if (opt.geo) {
    await cdp('Browser.setPermission', { permission: { name: 'geolocation' }, setting: opt.geo === 'deny' ? 'denied' : 'granted', origin });
    if (opt.geo !== 'deny') { const [latitude, longitude] = opt.geo.split(',').map(Number); await cdp('Emulation.setGeolocationOverride', { latitude, longitude, accuracy: 20 }); }
  }
  if (opt.as) { await cdp('Page.navigate', { url: `${origin}/dev/login?as=${opt.as}` }); await sleep(500); }
  await cdp('Page.navigate', { url }); await sleep(+opt.wait);
  for (const js of opt.js) {
    const r = await cdp('Runtime.evaluate', { expression: `(async () => { return (${js}); })()`, awaitPromise: true, returnByValue: true });
    console.log('js>', r.exceptionDetails ? 'THREW ' + r.exceptionDetails.exception?.description : JSON.stringify(r.result?.value)); await sleep(400);
  }
  const wide = await cdp('Runtime.evaluate', { expression: 'document.documentElement.scrollWidth - innerWidth', returnByValue: true });
  if (wide.result?.value > 0) console.log('WARNING page scrolls sideways by', wide.result.value, 'px');
  let clip;
  if (opt.full) { const m = await cdp('Page.getLayoutMetrics'); clip = { x: 0, y: 0, width: +opt.w, height: Math.min(m.cssContentSize.height, 6000), scale: .6 }; }
  const shot = await cdp('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64')); console.log('saved', out);
  await cdp('Browser.close');
} catch (e) { console.error(e); code = 1; } finally {
  chrome.kill(); await sleep(400); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still closing */ }
  process.exit(code);
}
