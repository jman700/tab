import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const load = () => new Function(fs.readFileSync(new URL('../js/share-pdf.js', import.meta.url), 'utf8') + '\nreturn SharePdf;')();
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 10, 13, 0, 0xff, 0xd9]);

test('the PDF file is put together correctly', () => {
  const page = { jpeg: JPEG, w: 2040, h: 2640, text: [{ s: "Café d'Été (ñ) \\ Đà", x: 40, y: 100, size: 20 }] };
  const bytes = load().write([page, page, { ...page, text: [] }], 'Dónde comer (Orlando)');
  const s = Buffer.from(bytes).toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4\n') && s.endsWith('%%EOF\n'));
  const start = Number(/startxref\n(\d+)\n/.exec(s)[1]);
  assert.equal(s.slice(start, start + 5), 'xref\n');
  const rows = s.slice(start).split('\n').slice(2).filter(l => / [nf] $/.test(l));
  const count = Number(/^xref\n0 (\d+)\n/.exec(s.slice(start))[1]);
  assert.equal(rows.length, count); assert.equal(count, 1 + 4 + 3 * 3);
  assert.ok(rows.every(r => r.length === 19), 'xref rows are 20 bytes with the line end');
  rows.slice(1).forEach((r, i) => { const o = Number(r.slice(0, 10)); assert.ok(s.slice(o).startsWith(`${i + 1} 0 obj\n`), `object ${i + 1} is where xref says`); });
  assert.match(s, new RegExp(`/Size ${count} /Root 1 0 R`));
  for (const m of s.matchAll(/\/Length (\d+) >>\nstream\n/g)) assert.equal(s.slice(m.index + m[0].length + Number(m[1]), m.index + m[0].length + Number(m[1]) + 11), '\nendstream\n');
  assert.equal((s.match(/\/Type \/Page /g) || []).length, 3); assert.match(s, /\/Count 3 /);
  assert.equal((s.match(/\/MediaBox \[0 0 612 792\] \/CropBox \[0 0 612 792\]/g) || []).length, 3);
  assert.ok(s.includes('436166E9206427C974E920'), 'accents and apostrophes survive in the hidden text');
});
