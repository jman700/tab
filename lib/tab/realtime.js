// ============================================================
// TAB - Realtime Broadcast pings. The payload carries only which
// tables changed; clients refetch through the API (which authorizes).
// ============================================================
export async function notify(topic, tables) {
  const url = process.env.TAB_SUPABASE_URL;
  const key = process.env.TAB_SUPABASE_SERVICE_KEY;
  if (!url || !key) return;
  try {
    await fetch(`${url}/realtime/v1/api/broadcast`, {
      method:  'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ messages: [{ topic, event: 'changed', payload: { t: tables }, private: false }] }),
      signal:  AbortSignal.timeout(2000),
    });
  } catch (e) { console.error('[tab] broadcast failed', e?.message); }
}
export const notifyBill  = (id, tables) => notify(`bill-${id}`, tables);
export const notifyGroup = (id, tables) => notify(`group-${id}`, tables);
