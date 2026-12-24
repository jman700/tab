// The paid AI is counted in the database before each call. A stand-in answers here; nothing is ever sent to Anthropic.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { start } from '../scripts/local/harness.mjs';

let t, ai, calls = 0, scan, expense;
const today = "(now() at time zone 'America/New_York')::date";
test.before(async () => {
  t = await start();
  ai = http.createServer((req, res) => {
    calls++; req.resume();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: '{"description":"Gas","amount":60,"items":[]}' }] }));
  });
  await new Promise(r => ai.listen(0, r));
  Object.assign(process.env, { ANTHROPIC_BASE_URL: 'http://localhost:' + ai.address().port, ANTHROPIC_API_KEY: 'test' });
  scan = (await import('../api/parse-receipt.js')).default; expense = (await import('../api/parse-expense.js')).default;
});
test.after(async () => { ai.closeAllConnections(); ai.close(); await t.stop(); });

let ip = 0;
async function call(kind, token, body = kind === 'receipt' ? { image: 'eA==' } : { text: 'gas 60' }) {
  let code = 200, out;
  const res = { setHeader() {}, status(c) { code = c; return this; }, json(o) { out = o; return this; }, end() { return this; } };
  await (kind === 'receipt' ? scan : expense)({ method: 'POST', headers: { origin: 'http://localhost:3000', authorization: 'Bearer ' + token, 'x-forwarded-for': '10.0.0.' + ++ip }, body }, res);
  return { code, error: out?.error };
}
const used = async who => (await t.sql(`select n from tab.ai_usage where who = $1 and day = ${today}`, [who]))[0]?.n ?? 0;

for (const [kind, mine, all] of [['receipt', 40, 300], ['expense', 100, 1000]]) test(`${kind}: ${mine} per account and ${all} for everyone each day`, async () => {
  await t.sql('delete from tab.ai_usage'); calls = 0;
  const a = await t.login('5550108001'), b = await t.login('5550108002');
  assert.equal((await call(kind, a)).code, 200);
  assert.equal((await call(kind, a, {})).code, 400);
  assert.equal(await used('5550108001'), 1, 'a request that never reaches the AI is not counted');
  // Two at once with one left: only one goes through.
  await t.sql('update tab.ai_usage set n = $1', [mine - 1]);
  assert.deepEqual((await Promise.all([call(kind, a), call(kind, a)])).map(r => r.code).sort(), [200, 429]);
  assert.match((await call(kind, a)).error, new RegExp(`${mine}.*tomorrow`));
  assert.equal((await call(kind, b)).code, 200, 'someone else still can');
  assert.equal(await used('5550108001'), mine);

  await t.sql(`update tab.ai_usage set n = $1 where who = '*'`, [all]);
  const r = await call(kind, b);
  assert.equal(r.code, 429); assert.match(r.error, /^Tab has reached its limit/); assert.equal(await used('5550108002'), 1);
  assert.equal(calls, 3);
  // A new day starts at zero, and old counts are dropped.
  await t.sql('update tab.ai_usage set day = day - 8');
  assert.equal((await call(kind, a)).code, 200);
  assert.equal((await t.sql(`select 1 from tab.ai_usage where day < ${today}`)).length, 0);
});

test('when the count cannot be read, nothing is sent to the AI', async () => {
  const a = await t.login('5550108003'); calls = 0;
  await t.sql('alter table tab.ai_usage rename to ai_usage_gone');
  const log = console.error; console.error = () => {};
  try { for (const kind of ['receipt', 'expense']) assert.equal((await call(kind, a)).code, 503); }
  finally { console.error = log; await t.sql('alter table tab.ai_usage_gone rename to ai_usage'); }
  assert.equal(calls, 0);
});
