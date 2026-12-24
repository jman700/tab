// ============================================================
// TAB — Receipt OCR Serverless Function
// POST /api/parse-receipt
// Body: { image: base64string, mediaType: "image/jpeg" }
// Returns: { restaurant, items: [{name, price, quantity, note}], taxes: [{label, amount}], tax, tax_included, date }
// ============================================================

import Anthropic from '@anthropic-ai/sdk';
import { loadCtx } from '../lib/tab/ctx.js';
import { takeAiCall } from '../lib/tab/ai-limit.js';

// Raise Vercel's default 4.5 MB body limit — base64 phone photos can hit 6–8 MB
export const config = {
  api: {
    bodyParser: {
      sizeLimit: '12mb',
    },
  },
};

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

// Origins allowed to call this endpoint (protects the Anthropic API key from
// being used as an open OCR proxy).
const ALLOWED_ORIGINS = [
  'https://tab-gray.vercel.app',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
];
function resolveOrigin(req) {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (/^https:\/\/tab-[a-z0-9-]+\.vercel\.app$/.test(origin)) return origin; // preview deploys
  return null;
}

// Best-effort per-IP rate limit (per warm serverless instance).
const rateBuckets = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip) || [];
  const recent = bucket.filter(t => now - t < 60_000);
  if (recent.length >= 10) return true;
  recent.push(now);
  rateBuckets.set(ip, recent);
  return false;
}

const SYSTEM_PROMPT = `You are a receipt parser. Extract all food and drink items from receipt images.

You handle BOTH photos of paper receipts AND screenshots of digital/delivery receipts
(DoorDash, Uber Eats, Grubhub, Postmates, Seamless, Deliveroo, Just Eat, Rappi, iFood,
Instacart, Amazon, or an emailed order confirmation).

Return ONLY a valid JSON object — no markdown, no code fences, no explanation. Use this exact structure:
{
  "restaurant": "restaurant or merchant name if visible, otherwise null",
  "source":     "doordash",
  "currency":   "MXN",
  "items": [
    {
      "name":     "item name as printed",
      "quantity": 1,
      "price":    12.50,
      "note":     "modifier or description, or null"
    }
  ],
  "taxes": [
    { "label": "Tax", "amount": 3.50 },
    { "label": "Delivery Fee", "amount": 2.99 }
  ],
  "tax_included": false,
  "tip":          7.50,
  "discount":     5.00,
  "date":         "2024-03-15"
}

Rules:
- "currency" is the ISO 4217 code (e.g. USD, MXN, EUR, GBP, JPY, CAD, AUD, BRL). Detect from currency symbols, words like "pesos", "euros", "yenes", price formatting, or country context. Default to "USD" if genuinely unclear.
- "source" identifies where the receipt came from: "doordash", "ubereats", "grubhub", "postmates", "deliveroo", "justeat", "rappi", "ifood", "instacart", "amazon", "email", or "paper" for a photographed paper receipt. Use "paper" if unsure.
- "price" is the price per unit (not total for the line)
- "quantity" is the number of units ordered
- "note" captures item modifiers/options printed under an item (e.g. "no onions, extra cheese", "Large"). Combine multiple modifiers into one string. Use null if none.
- "tax_included" is true only if the receipt says or clearly shows that tax is already baked into item prices. If the photo cuts off before the totals, use false.
- The photo may show only part of a long receipt. Report only what you can see: no items means an empty "items" array, no totals means empty "taxes" and 0 for tip and discount.
- "date" is the date printed on the receipt in YYYY-MM-DD format, or null if not visible or not a date you're confident about

TAXES AND FEES:
- "taxes" is an array of every separate tax AND fee line: Tax, IVA, VAT, Service Fee, Delivery Fee, Small Order Fee, Priority Fee, Regulatory Response Fee, Bag Fee, Checkout Fee, Booking Fee, etc.
- Each entry has a "label" exactly as printed on the receipt and an "amount".
- These are shared costs split across everyone, so capture them all. If none, use an empty array [].
- If tax_included is true, still include separate FEE lines (delivery/service fees are charged on top even when tax is included); only omit the tax line itself.
- Use separate entries for distinct lines (food tax + alcohol tax = two entries).

TIP (important for digital receipts):
- "tip" is the tip/gratuity amount ALREADY CHARGED on this receipt, as a number. Delivery receipts almost always include a tip the customer already chose, and auto-gratuity appears on many paper restaurant receipts too.
- Set "tip" to 0 if there is no tip line, or if the tip line reads $0.00 / "No tip".
- Never include the tip as an item and never include it in "taxes".

DISCOUNTS:
- "discount" is the total of any promotion, coupon, credit, or comp applied to the order (e.g. "Promotion -$5.00", "DashPass savings", "Buy 1 Get 1", "Manager comp"), as a POSITIVE number. Use 0 if none.
- Do not subtract the discount from item prices — report items at their listed price and the discount separately.

GENERAL:
- Do NOT include items with $0 price (complimentary items, service charges listed as $0)
- If you cannot confidently read a price, make your best estimate
- Keep item names as close to the receipt as possible`;

export default async function handler(req, res) {
  const allowedOrigin = resolveOrigin(req);
  res.setHeader('Access-Control-Allow-Origin',  allowedOrigin || ALLOWED_ORIGINS[0]);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Vary', 'Origin');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')   return res.status(405).json({ error: 'Method not allowed' });
  if (!allowedOrigin)          return res.status(403).json({ error: 'Forbidden' });
  // Only people signed in to the app may spend Anthropic credit (session token from /api/tab).
  // Checked against the database: a token from before a PIN change, or one for a single bill, does not count.
  let phone = null;
  try { const ctx = await loadCtx(req); if (!ctx.billScope) phone = ctx.phone; } catch (e) { console.error('[tab] scan sign-in check failed', e.message); }
  if (!phone) return res.status(401).json({ error: 'Sign in required' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: 'Too many scans. Try again in a minute.' });

  const { image, mediaType } = req.body || {};
  if (!image || typeof image !== 'string') return res.status(400).json({ error: 'No image provided' });
  // 12MB body cap already applies; also refuse absurd payloads before hitting the API
  if (image.length > 11_000_000) return res.status(413).json({ error: 'That photo is too large. Try a smaller one.' });

  const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'];
  const type = validTypes.includes(mediaType) ? mediaType : 'image/jpeg';

  // HEIC/HEIF not supported by Claude Vision — treat as JPEG
  const claudeType = (type === 'image/heic' || type === 'image/heif') ? 'image/jpeg' : type;

  const over = await takeAiCall(phone, 'receipt');
  if (over) return res.status(over.status).json({ error: over.error });

  try {
    const response = await client.messages.create({
      model:      'claude-sonnet-4-6',
      max_tokens: 8192, // about 200 lines; a long receipt used to be cut off at 1024
      system: [
        {
          type: 'text',
          text: SYSTEM_PROMPT,
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [
        {
          role: 'user',
          content: [
            {
              type:   'image',
              source: { type: 'base64', media_type: claudeType, data: image },
            },
            {
              type: 'text',
              text: 'Parse this receipt.',
            },
          ],
        },
      ],
    });

    if (response.stop_reason === 'max_tokens') {
      console.error('Receipt too long for one answer');
      return res.status(422).json({ code: 'too_long', error: 'This receipt is too long for one photo. Take two or three photos, each showing part of it.' });
    }

    const text  = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const clean = text.replace(/```(?:json)?/g, '').trim();

    let parsed;
    try {
      parsed = JSON.parse(clean);
    } catch {
      // Claude sometimes wraps JSON or adds trailing text — try to extract it
      const match = clean.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          // Also strip trailing commas before } or ] which Claude occasionally adds
          const fixed = match[0].replace(/,(\s*[}\]])/g, '$1');
          parsed = JSON.parse(fixed);
        } catch {
          console.error('JSON parse failed after extraction attempt:', clean.slice(0, 500));
          return res.status(422).json({ error: 'The receipt could not be read. Try a clearer photo or add items by hand.' });
        }
      } else {
        console.error('No JSON object found in Claude response:', clean.slice(0, 500));
        return res.status(422).json({ error: 'The receipt could not be read. Try a clearer photo or add items by hand.' });
      }
    }

    const validCurrencies = ['USD','EUR','GBP','JPY','CAD','AUD','MXN','BRL','INR','CNY','KRW','SGD','HKD','CHF','NOK','SEK','NZD','ZAR','AED','THB','MYR','PHP','IDR','COP','CLP','PEN','ARS'];
    const detectedCurrency = String(parsed.currency || 'USD').toUpperCase().trim();

    const taxes = (Array.isArray(parsed.taxes) ? parsed.taxes : [])
      .map(t => ({ label: String(t.label || 'Tax').trim(), amount: Math.max(0, parseFloat(t.amount) || 0) }))
      .filter(t => t.amount > 0);

    // Keep scalar `tax` for backward compat — sum of all tax lines
    const taxTotal = taxes.reduce((s, t) => s + t.amount, 0);

    const VALID_SOURCES = ['doordash','ubereats','grubhub','postmates','deliveroo','justeat','rappi','ifood','instacart','amazon','email','paper'];
    const src = String(parsed.source || 'paper').toLowerCase().trim();

    const sanitized = {
      restaurant:   parsed.restaurant || null,
      source:       VALID_SOURCES.includes(src) ? src : 'paper',
      currency:     validCurrencies.includes(detectedCurrency) ? detectedCurrency : 'USD',
      taxes,
      tax:          taxTotal,
      tax_included: Boolean(parsed.tax_included),
      // Tip already charged on the receipt — the app must NOT add another tip on top
      tip:          Math.max(0, Math.round((parseFloat(parsed.tip) || 0) * 100) / 100),
      discount:     Math.max(0, Math.round((parseFloat(parsed.discount) || 0) * 100) / 100),
      date: (parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date)))
        ? String(parsed.date)
        : null,
      items: (Array.isArray(parsed.items) ? parsed.items : [])
        .map(item => ({
          name:     String(item.name     || 'Unknown Item').trim(),
          quantity: Math.max(1, parseInt(item.quantity) || 1),
          price:    Math.max(0, parseFloat(item.price)  || 0),
          note:     item.note ? String(item.note).trim() : null,
        }))
        .filter(item => item.price > 0),
    };

    return res.status(200).json(sanitized);

  } catch (err) {
    console.error('Claude API error:', err);
    return res.status(500).json({ error: 'The receipt could not be read. Try again or add items by hand.' });
  }
}
