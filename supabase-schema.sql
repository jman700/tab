-- ============================================================
-- TAB — Supabase Schema
-- Run this in your Supabase SQL editor.
--
-- !! SECURITY (2026-10-22): the `public_all` policies, anon grants and anon storage
-- !! policies below are the OLD, wide-open design. After running this file on a new
-- !! project, ALSO run supabase/migrations/20261022a_tab_lockdown.sql. The app now reads
-- !! and writes only through /api/tab (service role); see docs/security-model.md.
--
-- Uses a dedicated "tab" schema so this app can share a
-- Supabase project with other tools without table name conflicts.
--
-- Live on project xittuxwilxmzzawjdivd ("JSE", shared) as of
-- 2026-07-19 — migrated off the free-tier fcscdimjhycxgstnzucd
-- project, which kept auto-suspending from inactivity.
--
-- NOTE: this file had drifted from the live schema before the
-- migration (group_members/expense_splits lost their `id` column
-- in favor of composite PKs; groups.invite_token became TEXT/hex
-- instead of UUID; expenses.split_method's CHECK was missing
-- shares/adjustment/claim). The migration rebuilt from live
-- introspection, not this file — treat this file as reference
-- documentation, not the literal source of truth for a fresh install.
-- ============================================================

-- ── Schema ──────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS tab;

-- Grant API access to the schema
GRANT USAGE ON SCHEMA tab TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA tab
  GRANT ALL ON TABLES TO anon, authenticated, service_role;

-- ── Bills ───────────────────────────────────────────────────
CREATE TABLE tab.bills (
  id               UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  name             TEXT NOT NULL,
  restaurant       TEXT,
  created_by_phone TEXT NOT NULL,
  created_by_name  TEXT NOT NULL,
  status           TEXT DEFAULT 'setup' CHECK (status IN ('setup', 'active', 'closed')),
  tip_percentage   NUMERIC DEFAULT 0,
  tip_split_type   TEXT DEFAULT 'proportional' CHECK (tip_split_type IN ('proportional', 'equal')),
  subtotal         NUMERIC DEFAULT 0,
  tax_amount       NUMERIC DEFAULT 0,
  tax_included     BOOLEAN DEFAULT false,
  grand_total      NUMERIC DEFAULT 0,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  closed_at        TIMESTAMPTZ
);

-- ── Items ───────────────────────────────────────────────────
CREATE TABLE tab.items (
  id       UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bill_id  UUID REFERENCES tab.bills(id) ON DELETE CASCADE NOT NULL,
  name     TEXT NOT NULL,
  price    NUMERIC NOT NULL,
  quantity INTEGER DEFAULT 1,
  note     TEXT,
  position INTEGER DEFAULT 0
);

-- ── Guests ──────────────────────────────────────────────────
CREATE TABLE tab.guests (
  id                 UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bill_id            UUID REFERENCES tab.bills(id) ON DELETE CASCADE NOT NULL,
  name               TEXT NOT NULL,
  phone              TEXT NOT NULL,
  device_fingerprint TEXT,
  has_confirmed      BOOLEAN DEFAULT FALSE,
  has_paid           BOOLEAN DEFAULT FALSE,
  joined_at          TIMESTAMPTZ DEFAULT NOW(),
  headcount          INTEGER NOT NULL DEFAULT 1,
  UNIQUE(bill_id, phone)
);

-- ── Claims ──────────────────────────────────────────────────
-- One row per person per unit slot. Multiple rows per unit_index = a split.
-- UNIQUE(item_id, unit_index, guest_phone) prevents a person from claiming
-- the same unit twice while allowing multiple people to share a unit.
CREATE TABLE tab.claims (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bill_id     UUID REFERENCES tab.bills(id) ON DELETE CASCADE NOT NULL,
  item_id     UUID REFERENCES tab.items(id) ON DELETE CASCADE NOT NULL,
  unit_index  INTEGER NOT NULL,
  guest_phone TEXT NOT NULL,
  UNIQUE(item_id, unit_index, guest_phone)
);

-- ── Indexes ─────────────────────────────────────────────────
CREATE INDEX ON tab.bills(created_by_phone);
CREATE INDEX ON tab.bills(status);
CREATE INDEX ON tab.items(bill_id);
CREATE INDEX ON tab.guests(bill_id);
CREATE INDEX ON tab.guests(phone);
CREATE INDEX ON tab.claims(bill_id);
CREATE INDEX ON tab.claims(item_id);
CREATE INDEX ON tab.claims(guest_phone);
CREATE INDEX ON tab.claims(item_id, unit_index);

-- ── Row Level Security ───────────────────────────────────────
-- Permissive for MVP — security enforced at app layer via phone identity.
-- Swap for Supabase Auth + phone OTP in a future iteration.
ALTER TABLE tab.bills  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.items  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.guests ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY "public_all" ON tab.bills  FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.items  FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.guests FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.claims FOR ALL USING (true) WITH CHECK (true);

-- ── Users ───────────────────────────────────────────────────
-- Persistent profile table keyed by phone number.
CREATE TABLE tab.users (
  phone        TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  venmo_handle TEXT,
  is_admin     BOOLEAN DEFAULT FALSE,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE tab.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY "public_all" ON tab.users FOR ALL USING (true) WITH CHECK (true);

-- To make yourself admin, run this after your first login:
--   UPDATE tab.users SET is_admin = TRUE WHERE phone = 'YOUR_PHONE_DIGITS_ONLY';

-- ── Migrations ───────────────────────────────────────────────
-- Run these if you already created the tables above (new columns added later):
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS currency      TEXT    DEFAULT 'USD';
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS receipt_urls  TEXT[]  DEFAULT '{}';
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS paid_by_phone TEXT;
ALTER TABLE tab.guests ADD COLUMN IF NOT EXISTS headcount INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tab.bills  ADD COLUMN IF NOT EXISTS payers    JSONB   DEFAULT '[]';

-- ── Groups ───────────────────────────────────────────────────
-- Run this block once to add group support.
CREATE TABLE IF NOT EXISTS tab.groups (
  id           UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  name         TEXT        NOT NULL,
  created_by   TEXT        NOT NULL,
  invite_token UUID        DEFAULT gen_random_uuid() UNIQUE NOT NULL,
  closed_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tab.group_members (
  id           UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  group_id     UUID        REFERENCES tab.groups(id) ON DELETE CASCADE NOT NULL,
  phone        TEXT        NOT NULL,
  display_name TEXT        NOT NULL,
  joined_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(group_id, phone)
);

CREATE TABLE IF NOT EXISTS tab.expenses (
  id           UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  group_id     UUID        REFERENCES tab.groups(id) ON DELETE CASCADE NOT NULL,
  description  TEXT        NOT NULL,
  amount       NUMERIC     NOT NULL,
  currency     TEXT        DEFAULT 'USD',
  paid_by      TEXT        NOT NULL,
  split_method TEXT        DEFAULT 'equal',
  note         TEXT,
  expense_date DATE,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tab.expense_splits (
  id         UUID    DEFAULT gen_random_uuid() PRIMARY KEY,
  expense_id UUID    REFERENCES tab.expenses(id) ON DELETE CASCADE NOT NULL,
  phone      TEXT    NOT NULL,
  amount     NUMERIC NOT NULL
);

CREATE TABLE IF NOT EXISTS tab.settlements (
  id         UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
  group_id   UUID        REFERENCES tab.groups(id) ON DELETE CASCADE NOT NULL,
  paid_by    TEXT        NOT NULL,
  paid_to    TEXT        NOT NULL,
  amount     NUMERIC     NOT NULL,
  currency   TEXT        DEFAULT 'USD',
  method     TEXT,
  note       TEXT,
  settled_at TIMESTAMPTZ DEFAULT NOW()
);

-- Link bills to groups
ALTER TABLE tab.bills ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES tab.groups(id) ON DELETE SET NULL;

-- RLS for groups tables
ALTER TABLE tab.groups         ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.group_members  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.expenses       ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.expense_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE tab.settlements    ENABLE ROW LEVEL SECURITY;

-- Drop first in case they already exist with wrong definition
DROP POLICY IF EXISTS "public_all" ON tab.groups;
DROP POLICY IF EXISTS "public_all" ON tab.group_members;
DROP POLICY IF EXISTS "public_all" ON tab.expenses;
DROP POLICY IF EXISTS "public_all" ON tab.expense_splits;
DROP POLICY IF EXISTS "public_all" ON tab.settlements;

CREATE POLICY "public_all" ON tab.groups         FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.group_members  FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.expenses       FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.expense_splits FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "public_all" ON tab.settlements    FOR ALL USING (true) WITH CHECK (true);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_groups_created_by        ON tab.groups(created_by);
CREATE INDEX IF NOT EXISTS idx_group_members_group_id   ON tab.group_members(group_id);
CREATE INDEX IF NOT EXISTS idx_group_members_phone      ON tab.group_members(phone);
CREATE INDEX IF NOT EXISTS idx_expenses_group_id        ON tab.expenses(group_id);
CREATE INDEX IF NOT EXISTS idx_expense_splits_expense   ON tab.expense_splits(expense_id);
CREATE INDEX IF NOT EXISTS idx_settlements_group_id     ON tab.settlements(group_id);
CREATE INDEX IF NOT EXISTS idx_bills_group_id           ON tab.bills(group_id);

-- expense_date column (if expenses table existed before this migration)
ALTER TABLE tab.expenses ADD COLUMN IF NOT EXISTS expense_date DATE;

-- expense category (run 2026-07-07 via Management API)
ALTER TABLE tab.expenses ADD COLUMN IF NOT EXISTS category TEXT;

-- ── Discounts & multi-tax (migration) ────────────────────────
ALTER TABLE tab.bills  ADD COLUMN IF NOT EXISTS discount_amount    NUMERIC DEFAULT 0;
ALTER TABLE tab.bills  ADD COLUMN IF NOT EXISTS tax_items          JSONB   DEFAULT '[]';
ALTER TABLE tab.items  ADD COLUMN IF NOT EXISTS discount           NUMERIC DEFAULT 0;

-- ── Group participants & tip currency (migration) ─────────────
ALTER TABLE tab.bills  ADD COLUMN IF NOT EXISTS group_participants TEXT[]  DEFAULT '{}';
ALTER TABLE tab.bills  ADD COLUMN IF NOT EXISTS tip_usd_amount     NUMERIC DEFAULT 0;
ALTER TABLE tab.guests ADD COLUMN IF NOT EXISTS covered_by_phone   TEXT;
ALTER TABLE tab.users  ADD COLUMN IF NOT EXISTS payment_methods    JSONB DEFAULT '[]';

-- ── Guest "I paid" (supabase/migrations/20261226a_guest_says_paid.sql, not applied to live yet as of 2026-12-26) ──
-- That file also adds tab.claims_split_rest / tab.claims_remove_many and replaces tab.bill_edit.
ALTER TABLE tab.guests ADD COLUMN IF NOT EXISTS says_paid_at       TIMESTAMPTZ;

-- Storage bucket setup:
-- 1. Create a bucket named "receipts" and set it to Public (allows public reads).
-- 2. Run these policies so the anon key can upload from the browser:
INSERT INTO storage.buckets (id, name, public) VALUES ('receipts', 'receipts', true)
  ON CONFLICT (id) DO UPDATE SET public = true;

CREATE POLICY "receipts_anon_insert" ON storage.objects
  FOR INSERT TO anon
  WITH CHECK (bucket_id = 'receipts');

CREATE POLICY "receipts_anon_select" ON storage.objects
  FOR SELECT TO anon
  USING (bucket_id = 'receipts');

-- ── Expense receipt photo (run 2026-08-15) ───────────────────
ALTER TABLE tab.expenses ADD COLUMN IF NOT EXISTS receipt_url TEXT;

-- ── Activity log (run 2026-08-15) ────────────────────────────
CREATE TABLE IF NOT EXISTS tab.activity (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  bill_id     UUID REFERENCES tab.bills(id) ON DELETE CASCADE,
  group_id    UUID REFERENCES tab.groups(id) ON DELETE CASCADE,
  actor_phone TEXT NOT NULL,
  actor_name  TEXT NOT NULL,
  verb        TEXT NOT NULL,
  detail      JSONB DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_activity_bill  ON tab.activity(bill_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_group ON tab.activity(group_id, created_at DESC);
ALTER TABLE tab.activity ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_all ON tab.activity FOR ALL USING (true) WITH CHECK (true);
GRANT ALL ON tab.activity TO anon, authenticated, service_role;

-- ── Realtime ─────────────────────────────────────────────────
-- Tables in Supabase's realtime publication so live updates work.
-- (expenses/settlements/group_members added 2026-07-19; items/groups 2026-08-15)
ALTER PUBLICATION supabase_realtime ADD TABLE tab.claims;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.guests;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.bills;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.items;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.expenses;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.settlements;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.group_members;
ALTER PUBLICATION supabase_realtime ADD TABLE tab.groups;
