// ============================================================
// TAB — Supabase client (browser)
// The anon/publishable key is PUBLIC by design. Since the C1 lockdown it can
// do nothing with schema tab: all data goes through /api/tab (js/api.js).
// This client is used only for (1) Realtime Broadcast pings and
// (2) uploading a receipt photo to a server-issued signed upload URL.
// ============================================================

const SUPABASE_URL      = 'https://xittuxwilxmzzawjdivd.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_AxzdizEiC3FOPYdzS3lPWA_H1aH9hSV';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
