// ============================================================
// TAB - receipts bucket helpers (private bucket, signed URLs).
// ============================================================
import { sb, ApiError } from './core.js';

export const BUCKET = 'receipts';
const SIGN_TTL_S = 60 * 60 * 4; // 4 hours
const PATH_RE = /\/object\/(?:public|sign|authenticated)\/receipts\/([^?#]+)/;

// Accept a bare path or a (legacy public / signed) URL; return the bucket path or null.
export function toPath(v) {
  if (typeof v !== 'string' || !v) return null;
  let p = v;
  const m = PATH_RE.exec(v);
  if (m) { try { p = decodeURIComponent(m[1]); } catch { return null; } }
  else if (/^https?:\/\//i.test(v)) return null;
  p = p.replace(/^\/+/, '');
  if (p.includes('..') || p.length > 300) return null;
  return p;
}

// Keep only paths inside the allowed prefix (a bill id or expenses/<group id>/).
export function cleanPaths(list, prefix) {
  const out = [];
  for (const v of (Array.isArray(list) ? list : [])) {
    const p = toPath(v);
    if (p && p.startsWith(prefix)) out.push(p);
  }
  return out;
}

export async function sign(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return [];
  const { data, error } = await sb().storage.from(BUCKET).createSignedUrls(list, SIGN_TTL_S);
  if (error) { console.error('[tab] sign error', error.message); return list.map(() => null); }
  const byPath = new Map((data || []).map(d => [d.path, d.signedUrl]));
  return list.map(p => byPath.get(p) || null);
}

export async function signOne(stored) {
  const p = toPath(stored);
  if (!p) return null;
  return (await sign([p]))[0];
}

export async function signedUpload(path) {
  const { data, error } = await sb().storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error) { console.error('[tab] signed upload error', error.message); throw new ApiError(500, 'storage_error', 'Could not prepare upload'); }
  return { path: data.path || path, token: data.token };
}

export async function removeFolder(prefix) {
  try {
    const dir = prefix.replace(/\/$/, '');
    const { data } = await sb().storage.from(BUCKET).list(dir, { limit: 200 });
    const names = (data || []).filter(o => o.name).map(o => `${dir}/${o.name}`);
    if (names.length) await sb().storage.from(BUCKET).remove(names);
  } catch (e) { console.error('[tab] storage cleanup failed', e?.message); }
}
