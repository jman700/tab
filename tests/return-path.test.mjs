// Where the sign-in page may send someone afterwards (Auth.safePath in js/auth.js): only a path on this site.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const ctx = vm.createContext({ URL, window: { location: { origin: 'https://tab.example', pathname: '/', search: '' } }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
vm.runInContext(read('js/auth.js') + ';globalThis.Auth = Auth;', ctx);
const { safePath } = ctx.Auth;

test('return address: paths on this site are kept as they are', () => {
  for (const ok of ['/guide', '/r/AbC123_-xyz', '/bill/11111111-1111-4111-8111-111111111111', '/places?city=abc&status=want', '/place/1#dishes', '/'])
    assert.equal(safePath(ok), ok);
});

test('return address: anything that is not a path starting with one slash is refused', () => {
  const bad = ['', null, undefined, 42, {}, 'guide', 'r/abc', 'https://evil.example/r/abc', 'http://tab.example/guide', '//evil.example', '///evil.example', '/\\evil.example', '\\/evil.example', '\\\\evil.example',
    'javascript:alert(1)', ' /guide', '/guide\n', '/\t/evil.example', '/gui\\de', 'data:text/html,hi', '/%2F%2Fevil.example/../..//evil.example\\', '/' + 'a'.repeat(600)];
  for (const b of bad) assert.equal(safePath(b), null, JSON.stringify(b));
});

test('sign-in page and shared list use the check', () => {
  const index = read('index.html'), shared = read('shared.html');
  assert.match(index, /Auth\.safePath\(/);
  assert.doesNotMatch(index, /location\.(replace|assign)\((?!ok|to\b|Auth\.safePath)[^)]*next/i, 'never go to a raw next value');
  assert.doesNotMatch(shared, /location\.href = '\/\?[^']*(name|phone)/i, 'no name or phone in the address');
});
