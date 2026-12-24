import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../scripts/local/harness.mjs';

test('local backend: API, storage and attempt limits work', async () => {
  const t = await start({ seed: true });
  try {
    const peek = await t.api(null, 'bill_peek', { id: '11111111-1111-4111-8111-111111111111' });
    assert.equal(peek.status, 200); assert.equal(peek.data.guests.length, 3);
    assert.equal((await t.api(null, 'bills_mine')).status, 401);
    await t.sql(`insert into tab.user_secrets (phone) values ('5550100001')`);
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push((await t.backend.client.rpc('secret_attempt', { p_phone: '5550100001', p_kind: 'pin' })).data[0].allowed);
    assert.deepEqual(seen, [true, true, true, true, true, false]);
    const slot = (await t.backend.client.storage.from().createSignedUploadUrl('x/1.jpg')).data;
    assert.equal((await t.upload(slot)).status, 200);
    const url = (await t.backend.client.storage.from().createSignedUrls(['x/1.jpg'])).data[0].signedUrl;
    assert.equal(await (await fetch(url)).text(), 'jpeg');
  } finally { await t.stop(); }
});
