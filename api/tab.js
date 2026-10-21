// ============================================================
// TAB - data API. All reads/writes of schema `tab` and the receipts
// bucket go through here (service role, authorization in lib/tab).
// POST /api/tab   Authorization: Bearer <session token>
//   body: { op: "bill_load", ...args }
// ============================================================
import { ApiError } from '../lib/tab/core.js';
import { handleOp } from '../lib/tab/router.js';

export const config = {
  api: { bodyParser: { sizeLimit: '1mb' } },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: { code: 'method_not_allowed', message: 'POST only' } });
  }
  try {
    const data = await handleOp(req);
    return res.status(200).json({ data: data === undefined ? null : data });
  } catch (err) {
    if (err instanceof ApiError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    console.error('[tab] unhandled', err);
    return res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong' } });
  }
}
