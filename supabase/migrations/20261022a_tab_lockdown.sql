-- ============================================================
-- 20261022a_tab_lockdown.sql        (audit 2026-10-21: F-01, F-11 receipts, F-23 realtime)
--
-- Locks the "tab" bill-splitter out of the browser roles. After this migration the ONLY way to read or
-- write schema `tab` or the `receipts` bucket is the service role, i.e. the app's own server code
-- (api/tab.js -> lib/tab/*, env TAB_SUPABASE_SERVICE_KEY).
--
-- !! APPLY ONLY AFTER the new tab code (branch security/c1-lockdown) is DEPLOYED and verified on
-- !! tab-gray.vercel.app. The OLD app talks to these tables with the anon key and WILL STOP WORKING.
--
-- What it does
--   1. drops every `public_all` (USING true) policy on tab.*, keeps RLS enabled (=> deny by default)
--   2. revokes ALL table privileges and schema USAGE on tab from anon + authenticated, and removes
--      them from the schema's default privileges (so future tables are not born open)
--      (tab.users.is_admin can therefore no longer be changed by any client)
--   3. removes every tab.* table from the supabase_realtime publication (realtime is now Broadcast pings
--      sent by the server, which carry no row data)
--   4. receipts bucket: private, 10 MB limit, jpeg/png/webp only; drops the anon insert/select policies
--   5. self-checks: aborts (and rolls back) if anything above did not take
--
-- Rollback (emergency only - this re-opens the data to the internet):
--   grant usage on schema tab to anon, authenticated;
--   grant all on all tables in schema tab to anon, authenticated;
--   do $$ declare t text; begin for t in select tablename from pg_tables where schemaname='tab' loop
--     execute format('create policy public_all on tab.%I for all using (true) with check (true)', t); end loop; end $$;
--   update storage.buckets set public = true, file_size_limit = null, allowed_mime_types = null where id = 'receipts';
--   create policy tab_receipts_anon_insert on storage.objects for insert to anon with check (bucket_id = 'receipts');
--   create policy tab_receipts_anon_select on storage.objects for select to anon using (bucket_id = 'receipts');
--   (realtime publication entries are not needed by the new client; re-add only if you roll the app back too)
-- ============================================================

-- 1 + 2. tables -------------------------------------------------------------
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'tab' loop
    execute format('drop policy if exists public_all on tab.%I', t);
    execute format('alter table tab.%I enable row level security', t);
    execute format('revoke all on tab.%I from anon, authenticated', t);
  end loop;
end $$;

revoke all on all sequences in schema tab from anon, authenticated;
revoke usage on schema tab from anon, authenticated;
alter default privileges in schema tab revoke all on tables from anon, authenticated;
alter default privileges in schema tab revoke all on sequences from anon, authenticated;

-- the app's server (service role) keeps full access
grant usage on schema tab to service_role;
grant all on all tables in schema tab to service_role;

-- 3. realtime ---------------------------------------------------------------
do $$
declare r record;
begin
  for r in select schemaname, tablename from pg_publication_tables
           where pubname = 'supabase_realtime' and schemaname = 'tab' loop
    execute format('alter publication supabase_realtime drop table %I.%I', r.schemaname, r.tablename);
  end loop;
end $$;

-- 4. receipts bucket --------------------------------------------------------
drop policy if exists tab_receipts_anon_insert on storage.objects;
drop policy if exists tab_receipts_anon_select on storage.objects;

update storage.buckets
   set public = false,
       file_size_limit = 10485760,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'receipts';

-- 5. self-checks (abort + roll back if the lockdown did not take) -------------
do $$
declare n int;
begin
  select count(*) into n from pg_policies where schemaname = 'tab';
  if n <> 0 then raise exception 'tab lockdown: % policies still on schema tab', n; end if;

  select count(*) into n from information_schema.role_table_grants
   where table_schema = 'tab' and grantee in ('anon', 'authenticated', 'PUBLIC');
  if n <> 0 then raise exception 'tab lockdown: % browser-role table grants remain', n; end if;

  if has_schema_privilege('anon', 'tab', 'USAGE') or has_schema_privilege('authenticated', 'tab', 'USAGE') then
    raise exception 'tab lockdown: browser roles still have USAGE on schema tab';
  end if;

  select count(*) into n from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'tab';
  if n <> 0 then raise exception 'tab lockdown: % tab tables still in realtime publication', n; end if;

  select count(*) into n from pg_policies
   where schemaname = 'storage' and tablename = 'objects'
     and (coalesce(qual, '') like '%bucket_id = ''receipts''%' or coalesce(with_check, '') like '%bucket_id = ''receipts''%');
  if n <> 0 then raise exception 'tab lockdown: % storage policies still grant access to the receipts bucket', n; end if;

  if exists (select 1 from storage.buckets where id = 'receipts' and public) then
    raise exception 'tab lockdown: receipts bucket is still public';
  end if;

  if not has_table_privilege('service_role', 'tab.users', 'SELECT') then
    raise exception 'tab lockdown: service_role lost access to tab.users';
  end if;
end $$;
