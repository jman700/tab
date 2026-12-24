// ============================================================
// TAB — Natural-language expense parser
// POST /api/parse-expense
// Body: { text: "Maria paid $60 for gas, split with me and Leo", members: ["Antonio","Maria","Leo"], me: "Antonio" }
// Returns: { description, amount, currency, paid_by_name, participant_names, category, expense_date }
// ============================================================

import Anthropic from '@anthropic-ai/sdk';
import { loadCtx } from '../lib/tab/ctx.js';
import { takeAiCall } from '../lib/tab/ai-limit.js';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const ALLOWED_ORIGINS = [
  'https://tab-gray.vercel.app',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
];
function resolveOrigin(req) {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (/^https:\/\/tab-[a-z0-9-]+\.vercel\.app$/.test(origin)) return origin;
  return null;
}

const rateBuckets = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (rateBuckets.get(ip) || []).filter(t => now - t < 60_000);
  if (recent.length >= 20) return true;
  recent.push(now);
  rateBuckets.set(ip, recent);
  return false;
}

export function systemPrompt(members, me) {
  const typing = members.includes(me) ? `the person typing, ${JSON.stringify(me)}` : 'the person typing';
  return `You parse casual descriptions of shared expenses into JSON. Group members: ${JSON.stringify(members)}. "me"/"I" refers to ${typing}. Return ONLY JSON:
{"description":"Gas","amount":60,"currency":"USD","paid_by_name":"Maria","participant_names":["Maria","Antonio","Leo"],"category":"transport","expense_date":null}
Rules: paid_by_name and participant_names MUST be exact names from the member list (best match). participant_names = who splits the cost, ALWAYS including the payer unless the text explicitly excludes them. If everyone splits or unspecified, use all members. category is one of food/groceries/transport/lodging/entertainment/other or null. expense_date only if a specific date is mentioned (YYYY-MM-DD). currency from symbols/context, default USD.`;
}

export default async function handler(req, res) {
  const allowedOrigin = resolveOrigin(req);
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin || ALLOWED_ORIGINS[0]);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Vary', 'Origin');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')   return res.status(405).json({ error: 'Method not allowed' });
  if (!allowedOrigin)          return res.status(403).json({ error: 'Forbidden' });
  // Only a current account session may spend Anthropic credit: not one from before a PIN change, not a bill link.
  let phone = null;
  try { const ctx = await loadCtx(req); if (!ctx.billScope) phone = ctx.phone; } catch { /* not configured -> refuse */ }
  if (!phone) return res.status(401).json({ error: 'Sign in required' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) return res.status(429).json({ error: 'Too many tries. Wait a minute and try again.' });

  try {
    const { text, members, me } = req.body || {};
    if (!text || typeof text !== 'string' || text.length > 500) {
      return res.status(400).json({ error: 'Describe the expense in a sentence' });
    }
    const memberList = Array.isArray(members) ? members.slice(0, 30).map(m => String(m).slice(0, 120)) : [];

    const over = await takeAiCall(phone, 'expense');
    if (over) return res.status(over.status).json({ error: over.error });

    const response = await client.messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 2000, // it thinks first, and that counts toward the limit
      output_config: { effort: 'low' },
      system: systemPrompt(memberList, String(me ?? '').slice(0, 120)),
      messages: [{ role: 'user', content: text }],
    });

    const raw = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const match = raw.replace(/```(?:json)?/g, '').match(/\{[\s\S]*\}/);
    if (!match) return res.status(422).json({ error: "Couldn't understand that. Try saying it another way." });

    const parsed = JSON.parse(match[0].replace(/,(\s*[}\]])/g, '$1'));
    const amount = Math.round((parseFloat(parsed.amount) || 0) * 100) / 100;
    if (amount <= 0) return res.status(422).json({ error: "Couldn't find an amount. Include one, like $60." });

    return res.status(200).json({
      description:       String(parsed.description || 'Expense').slice(0, 100),
      amount,
      currency:          /^[A-Z]{3}$/.test(String(parsed.currency || '')) ? parsed.currency : 'USD',
      paid_by_name:      parsed.paid_by_name ? String(parsed.paid_by_name) : null,
      participant_names: Array.isArray(parsed.participant_names) ? parsed.participant_names.map(String) : [],
      category:          ['food','groceries','transport','lodging','entertainment','other'].includes(parsed.category) ? parsed.category : null,
      expense_date:      /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.expense_date || '')) ? parsed.expense_date : null,
    });
  } catch (err) {
    console.error('parse-expense error:', err);
    return res.status(500).json({ error: "Couldn't read that. Fill in the form instead." });
  }
}
