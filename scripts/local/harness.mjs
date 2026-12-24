// LOCAL TESTS ONLY - start the real dev server on the in-memory database and call the API over HTTP.
//   const t = await start();  await t.api(token, 'op', args) -> { status, data, error };  await t.sql('select ...');  await t.stop();
import { startServer } from '../dev-server.mjs';

export async function start({ seed = false } = {}) {
  const s = await startServer({ port: 0, local: true, seed });
  return {
    base: s.base, backend: s.backend, sql: s.backend.sql,
    async api(token, op, args = {}, headers = {}) {
      const r = await fetch(s.base + '/api/tab', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: JSON.stringify({ op, ...args }) });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, data: j.data, error: j.error };
    },
    // Upload bytes to a slot returned by an op ({ path, token }).
    upload: (slot, body = Buffer.from('jpeg'), type = 'image/jpeg') => fetch(`${s.base}/storage/v1/object/upload/sign/receipts/${slot.path}?token=${slot.token}`, { method: 'PUT', headers: { 'Content-Type': type }, body }),
    stop: () => s.stop(),
  };
}
