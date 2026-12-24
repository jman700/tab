// LOCAL TESTS ONLY - an in-memory Postgres (PGlite) behind the small part of the supabase-js API that lib/tab uses.
// Nothing here ever talks to the live project. No embedded selects: "a, b" column lists only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite, types } from '@electric-sql/pglite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const q = id => { if (!/^[a-z_][a-z0-9_]*$/i.test(id)) throw new Error('unsupported identifier: ' + id); return `"${id}"`; };
const colList = c => (!c || c.trim() === '*') ? '*' : c.split(',').map(s => q(s.trim())).join(', ');

class Query {
  constructor(be, table) { Object.assign(this, { be, table, where: [], params: [], ord: [], op: 'select', cols: '*', ret: false, one: null }); }
  p(v) { this.params.push(v); return '$' + this.params.length; }
  select(cols = '*', opts = {}) { this.cols = cols; this.count = !!opts.count; this.head = !!opts.head; if (this.op === 'select') this.ret = true; else this.ret = true; return this; }
  insert(rows) { this.op = 'insert'; this.rows = [].concat(rows); return this; }
  upsert(rows, { onConflict, ignoreDuplicates } = {}) { this.op = 'insert'; this.rows = [].concat(rows); this.conflict = onConflict; this.ignore = ignoreDuplicates; return this; }
  update(patch) { this.op = 'update'; this.patch = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  cmp(c, o, v) { this.where.push(`${q(c)} ${o} ${this.p(v)}`); return this; }
  eq(c, v) { return this.cmp(c, '=', v); }  neq(c, v) { return this.cmp(c, '<>', v); }
  gt(c, v) { return this.cmp(c, '>', v); }  gte(c, v) { return this.cmp(c, '>=', v); }
  lt(c, v) { return this.cmp(c, '<', v); }  lte(c, v) { return this.cmp(c, '<=', v); }
  like(c, v) { return this.cmp(c, 'like', v); }  ilike(c, v) { return this.cmp(c, 'ilike', v); }
  is(c, v) { this.where.push(`${q(c)} is ${v === null ? 'null' : v ? 'true' : 'false'}`); return this; }
  in(c, vs) { this.where.push(vs.length ? `${q(c)} in (${vs.map(v => this.p(v)).join(', ')})` : 'false'); return this; }
  not(c, o, v) { if (o === 'is') this.where.push(`${q(c)} is not null`); else if (o === 'in') this.where.push(`${q(c)} not in (${String(v).replace(/^\(|\)$/g, '').split(',').map(x => this.p(x.replace(/^"|"$/g, ''))).join(', ')})`); else this.where.push(`not (${q(c)} ${({ eq: '=', like: 'like', ilike: 'ilike' })[o]} ${this.p(v)})`); return this; }
  or(expr) { this.where.push('(' + expr.split(',').map(e => { const [c, o, ...v] = e.split('.'); const val = v.join('.'); if (o === 'is') return `${q(c)} is ${val === 'null' ? 'null' : val}`; return `${q(c)} ${({ eq: '=', neq: '<>', ilike: 'ilike', like: 'like', gte: '>=', lte: '<=' })[o]} ${this.p(val.replace(/\*/g, '%'))}`; }).join(' or ') + ')'); return this; }
  order(c, { ascending = true, nullsFirst } = {}) { this.ord.push(`${q(c)} ${ascending ? 'asc' : 'desc'}${nullsFirst === undefined ? '' : nullsFirst ? ' nulls first' : ' nulls last'}`); return this; }
  limit(n) { this.lim = Number(n); return this; }
  range(a, b) { this.off = a; this.lim = b - a + 1; return this; }
  single() { this.one = 'single'; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  async run() {
    const t = 'tab.' + q(this.table), types_ = await this.be.columns(this.table);
    const enc = (c, v) => { if (!(c in types_)) throw Object.assign(new Error(`column ${c} of ${this.table} does not exist`), { code: 'PGRST204' }); return v !== null && v !== undefined && types_[c] === 'jsonb' ? JSON.stringify(v) : v ?? null; };
    const wh = () => this.where.length ? ' where ' + this.where.join(' and ') : '';
    const rt = this.ret ? ` returning ${colList(this.cols)}` : '';
    let sql, count = null;
    if (this.op === 'select') {
      if (this.count) count = Number((await this.be.pg.query(`select count(*)::int n from ${t}${wh()}`, this.params)).rows[0].n);
      sql = `select ${colList(this.cols)} from ${t}${wh()}${this.ord.length ? ' order by ' + this.ord.join(', ') : ''}${this.lim != null ? ' limit ' + Math.min(this.lim, 1000) : ' limit 1000'}${this.off ? ' offset ' + this.off : ''}`;
      if (this.head) return { data: null, count, error: null };
    } else if (this.op === 'insert') {
      if (!this.rows.length) return { data: [], error: null };
      const cols = [...new Set(this.rows.flatMap(r => Object.keys(r)))];
      const vals = this.rows.map(r => '(' + cols.map(c => r[c] === undefined ? 'default' : this.p(enc(c, r[c]))).join(', ') + ')').join(', ');
      sql = `insert into ${t} (${cols.map(q).join(', ')}) values ${vals}`;
      if (this.conflict) { const k = this.conflict.split(',').map(s => s.trim()); const rest = cols.filter(c => !k.includes(c)); sql += ` on conflict (${k.map(q).join(', ')}) do ${this.ignore || !rest.length ? 'nothing' : 'update set ' + rest.map(c => `${q(c)} = excluded.${q(c)}`).join(', ')}`; }
      sql += rt;
    } else if (this.op === 'update') {
      const set = Object.entries(this.patch).filter(([, v]) => v !== undefined).map(([c, v]) => `${q(c)} = ${this.p(enc(c, v))}`).join(', ');
      if (!this.where.length) throw new Error('UPDATE requires a WHERE clause');
      sql = `update ${t} set ${set}${wh()}${rt}`;
    } else {
      if (!this.where.length) throw new Error('DELETE requires a WHERE clause');
      sql = `delete from ${t}${wh()}${rt}`;
    }
    const rows = (await this.be.pg.query(sql, this.params)).rows;
    if (this.one) {
      if (rows.length > 1 || (this.one === 'single' && !rows.length)) return { data: null, error: { code: 'PGRST116', message: `expected one row, got ${rows.length}` } };
      return { data: rows[0] ?? null, error: null };
    }
    return { data: this.ret ? rows : null, count, error: null };
  }
  then(res, rej) { return this.run().catch(e => ({ data: null, error: { code: e.code || 'XX000', message: e.message } })).then(res, rej); }
}

// base = http origin of the dev server; it serves the signed file and upload URLs.
export async function createBackend({ base = 'http://localhost:3100' } = {}) {
  const pg = new PGlite({ parsers: { [types.NUMERIC]: Number, [types.INT8]: Number, [types.DATE]: s => s, [types.TIMESTAMPTZ]: s => new Date(s.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).toISOString() } });
  await pg.exec(fs.readFileSync(path.join(here, 'base-schema.sql'), 'utf8'));
  for (const f of fs.readdirSync(path.join(root, 'supabase/migrations')).sort()) if (f >= '20261224') await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8'));
  const cache = {}, files = new Map(), uploads = new Map();
  const be = {
    pg, files,
    async columns(t) { return cache[t] ??= Object.fromEntries((await pg.query(`select column_name c, udt_name u from information_schema.columns where table_schema='tab' and table_name=$1`, [t])).rows.map(r => [r.c, r.u])); },
    sql: async (s, p) => (await pg.query(s, p)).rows,
    // Dev server hooks: the browser PUTs to a signed upload URL and GETs signed files.
    putUpload(p, token, body, type) { if (uploads.get(token) !== p) return false; files.set(p, { body, type }); return true; },
  };
  const bucket = {
    async createSignedUrls(list) { return { data: list.map(p => ({ path: p, signedUrl: files.has(p) ? `${base}/storage/v1/object/sign/receipts/${encodeURI(p)}?token=local` : null, error: files.has(p) ? null : 'not found' })), error: null }; },
    async createSignedUploadUrl(p) { const token = crypto.randomUUID(); uploads.set(token, p); return { data: { path: p, token, signedUrl: `${base}/storage/v1/object/upload/sign/receipts/${p}?token=${token}` }, error: null }; },
    async list(dir) { return { data: [...files.keys()].filter(k => k.startsWith(dir + '/') && !k.slice(dir.length + 1).includes('/')).map(k => ({ name: k.slice(dir.length + 1) })), error: null }; },
    async copy(from, to) {
      if (!files.has(from)) return { data: null, error: { message: 'Object not found', statusCode: '404' } };
      if (files.has(to)) return { data: null, error: { message: 'The resource already exists', statusCode: '409' } };
      files.set(to, files.get(from)); return { data: { path: to }, error: null };
    },
    async remove(paths) { paths.forEach(p => files.delete(p)); return { data: [], error: null }; },
  };
  be.client = {
    from: t => new Query(be, t),
    async rpc(fn, args = {}) {
      try { const k = Object.keys(args); return { data: (await pg.query(`select * from tab.${q(fn)}(${k.map((n, i) => `${q(n)} => $${i + 1}`).join(', ')})`, k.map(n => args[n]))).rows, error: null }; }
      catch (e) { return { data: null, error: { code: e.code, message: e.message } }; }
    },
    storage: { from: () => bucket },
  };
  return be;
}
