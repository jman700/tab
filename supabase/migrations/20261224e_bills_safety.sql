-- Bills: all-or-nothing saves, claims that respect closing, deleted ids that stay dead, daily limits on the paid AI.
-- Additive only: no existing column, row or privilege changes, so it is safe while the previous version of the app runs.
-- Needs 20261224c (tip_fixed_amount). Everything here is service-role only: the browser goes through /api.

-- ── Ids of deleted bills: an old link must never open someone's new bill ──
create table if not exists tab.deleted_bills (
  id         uuid primary key,
  deleted_at timestamptz not null default now()
);
alter table tab.deleted_bills enable row level security;
revoke all on tab.deleted_bills from public, anon, authenticated;
grant all on tab.deleted_bills to service_role;

-- A trigger, so a bill deleted by any version of the app (or by hand) is remembered.
create or replace function tab.remember_deleted_bill() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into tab.deleted_bills (id) values (old.id) on conflict do nothing;
  return null;
end $$;
revoke execute on function tab.remember_deleted_bill() from public, anon, authenticated;
grant execute on function tab.remember_deleted_bill() to service_role;
drop trigger if exists bills_remember_deleted on tab.bills;
create trigger bills_remember_deleted after delete on tab.bills for each row execute function tab.remember_deleted_bill();

-- ── Locking ──
-- Locks the bill row, and its group against finalizing, until the caller's transaction ends. Closing and finalizing are plain
-- updates of those rows, so they wait for a change that already started, and a change that starts later sees them.
create or replace function tab.bill_lock(p_bill uuid) returns text
language plpgsql security invoker set search_path = '' as $$
declare b_status text; b_group uuid; g_closed timestamptz;
begin
  select status, group_id into b_status, b_group from tab.bills where id = p_bill for update;
  if not found then return 'bill_not_found'; end if;
  if b_status = 'closed' then return 'bill_closed'; end if;
  if b_group is not null then
    select closed_at into g_closed from tab.groups where id = b_group for share;
    if g_closed is not null then return 'group_closed'; end if;
  end if;
  return 'ok';
end $$;
revoke execute on function tab.bill_lock(uuid) from public, anon, authenticated;
grant execute on function tab.bill_lock(uuid) to service_role;

-- ── Claims ──
create or replace function tab.claim_add(p_bill uuid, p_item uuid, p_unit integer, p_phone text)
returns table (result text, claim jsonb)
language plpgsql security invoker set search_path = '' as $$
declare st text; qty integer;
begin
  st := tab.bill_lock(p_bill);
  if st <> 'ok' then return query select st, null::jsonb; return; end if;
  select i.quantity into qty from tab.items i where i.id = p_item and i.bill_id = p_bill;
  if not found then return query select 'no_item'::text, null::jsonb; return; end if;
  if p_unit < 0 or p_unit >= qty then return query select 'bad_unit'::text, null::jsonb; return; end if;
  perform 1 from tab.guests g where g.bill_id = p_bill and g.phone = p_phone;
  if not found then return query select 'no_guest'::text, null::jsonb; return; end if;
  insert into tab.claims (bill_id, item_id, unit_index, guest_phone) values (p_bill, p_item, p_unit, p_phone) on conflict do nothing;
  return query select 'ok'::text, to_jsonb(c) from tab.claims c where c.item_id = p_item and c.unit_index = p_unit and c.guest_phone = p_phone;
end $$;
revoke execute on function tab.claim_add(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function tab.claim_add(uuid, uuid, integer, text) to service_role;

create or replace function tab.claim_remove(p_bill uuid, p_claim uuid) returns table (result text)
language plpgsql security invoker set search_path = '' as $$
declare st text;
begin
  st := tab.bill_lock(p_bill);
  if st = 'ok' then delete from tab.claims c where c.id = p_claim and c.bill_id = p_bill; end if;
  return query select st;
end $$;
revoke execute on function tab.claim_remove(uuid, uuid) from public, anon, authenticated;
grant execute on function tab.claim_remove(uuid, uuid) to service_role;

-- Taking a person off a bill takes their claims along.
create or replace function tab.guest_remove(p_bill uuid, p_guest uuid) returns table (result text)
language plpgsql security invoker set search_path = '' as $$
declare st text; who text;
begin
  st := tab.bill_lock(p_bill);
  if st = 'ok' then
    delete from tab.guests g where g.id = p_guest and g.bill_id = p_bill returning g.phone into who;
    delete from tab.claims c where c.bill_id = p_bill and c.guest_phone = who;
    update tab.guests g set covered_by_phone = null where g.bill_id = p_bill and g.covered_by_phone = who;
  end if;
  return query select st;
end $$;
revoke execute on function tab.guest_remove(uuid, uuid) from public, anon, authenticated;
grant execute on function tab.guest_remove(uuid, uuid) to service_role;

-- A guest who joined from the link becomes part of an account. false = left as it is, because it could move money:
-- the bill is closed or settled, that guest paid or covers someone, or the account is already on the bill and only
-- picked that name (p_own = this device added the guest itself). Payers are never touched, so nobody is listed twice.
create or replace function tab.guest_merge(p_bill uuid, p_from text, p_to text, p_name text, p_own boolean)
returns table (merged boolean)
language plpgsql security invoker set search_path = '' as $$
declare b tab.bills%rowtype; g tab.guests%rowtype; mine tab.guests%rowtype;
begin
  if tab.bill_lock(p_bill) <> 'ok' then return query select false; return; end if;
  select * into b from tab.bills x where x.id = p_bill;
  select * into g from tab.guests x where x.bill_id = p_bill and x.phone = p_from;
  select * into mine from tab.guests x where x.bill_id = p_bill and x.phone = p_to;
  if g.id is null or (mine.id is not null and not p_own)
    or b.paid_by_phone = p_from or coalesce(b.payers, '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('phone', p_from))
    or exists (select 1 from tab.guests x where x.bill_id = p_bill and x.covered_by_phone = p_from)
  then return query select false; return; end if;

  if mine.id is null then
    update tab.guests x set phone = p_to, name = p_name where x.id = g.id;
  else
    delete from tab.claims c where c.bill_id = p_bill and c.guest_phone = p_from
      and exists (select 1 from tab.claims d where d.item_id = c.item_id and d.unit_index = c.unit_index and d.guest_phone = p_to);
    update tab.guests x set has_paid = coalesce(mine.has_paid and g.has_paid, false) where x.id = mine.id;
    delete from tab.guests x where x.id = g.id;
  end if;
  update tab.claims c set guest_phone = p_to where c.bill_id = p_bill and c.guest_phone = p_from;
  update tab.guests x set covered_by_phone = null where x.bill_id = p_bill and x.phone = p_to and x.covered_by_phone = p_to;
  return query select true;
end $$;
revoke execute on function tab.guest_merge(uuid, text, text, text, boolean) from public, anon, authenticated;
grant execute on function tab.guest_merge(uuid, text, text, text, boolean) to service_role;

-- ── Saving a bill ──
-- Fingerprint of everything the edit page can change. It differs as soon as someone else changed any of it.
create or replace function tab.bill_rev(p_bill uuid) returns table (rev text)
language sql stable security invoker set search_path = '' as $$
  select md5(jsonb_build_array(b.name, b.currency, b.tip_percentage, b.tip_split_type, b.tip_fixed_amount, b.tip_usd_amount, b.tax_amount,
    b.tax_items, b.tax_included, b.discount_amount, b.receipt_urls,
    (select jsonb_agg(jsonb_build_array(i.id, i.name, i.price, i.quantity, i.note, i.position, i.discount) order by i.id)
       from tab.items i where i.bill_id = b.id))::text)
  from tab.bills b where b.id = p_bill
$$;
revoke execute on function tab.bill_rev(uuid) from public, anon, authenticated;
grant execute on function tab.bill_rev(uuid) to service_role;

-- p_items: [{ id, name, price, quantity, note, position, discount }]. An id that is in use on another bill gets a new one.
create or replace function tab.bill_items_add(p_bill uuid, p_items jsonb) returns void
language sql security invoker set search_path = '' as $$
  insert into tab.items (id, bill_id, name, price, quantity, note, position, discount)
  select case when x.id is null or exists (select 1 from tab.items o where o.id = x.id) then gen_random_uuid() else x.id end,
         p_bill, x.name, x.price, x.quantity, x.note, x.position, x.discount
  from jsonb_to_recordset(p_items) as x(id uuid, name text, price numeric, quantity integer, note text, position integer, discount numeric)
  where not exists (select 1 from tab.items o where o.id = x.id and o.bill_id = p_bill)
$$;
revoke execute on function tab.bill_items_add(uuid, jsonb) from public, anon, authenticated;
grant execute on function tab.bill_items_add(uuid, jsonb) to service_role;

create or replace function tab.bill_create(p_bill jsonb, p_items jsonb, p_fingerprint text) returns table (result text)
language plpgsql security invoker set search_path = '' as $$
declare r tab.bills%rowtype; made uuid;
begin
  r := jsonb_populate_record(null::tab.bills, p_bill);
  insert into tab.bills (id, name, currency, tip_percentage, tip_split_type, tip_fixed_amount, tip_usd_amount, subtotal, tax_amount, tax_items,
      tax_included, discount_amount, grand_total, receipt_urls, created_by_phone, created_by_name, status, group_id, group_participants)
    values (r.id, r.name, r.currency, r.tip_percentage, r.tip_split_type, r.tip_fixed_amount, r.tip_usd_amount, r.subtotal, r.tax_amount, r.tax_items,
      r.tax_included, r.discount_amount, r.grand_total, r.receipt_urls, r.created_by_phone, r.created_by_name, 'active', r.group_id, r.group_participants)
    on conflict (id) do nothing returning id into made;
  if made is null then return query select 'conflict'::text; return; end if;
  -- Checked after the insert: the insert waits for a delete of the same id that is still running.
  if exists (select 1 from tab.deleted_bills d where d.id = r.id) then
    raise exception 'bill_deleted' using errcode = 'TB410';
  end if;
  insert into tab.guests (bill_id, name, phone, device_fingerprint) values (r.id, r.created_by_name, r.created_by_phone, p_fingerprint);
  perform tab.bill_items_add(r.id, p_items);
  return query select 'ok'::text;
end $$;
revoke execute on function tab.bill_create(jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function tab.bill_create(jsonb, jsonb, text) to service_role;

-- Refuses ('changed') when the bill is not what the edit page loaded, and ('claimed') when it would delete a claim the page never saw.
-- A stored photo the page never saw is kept. dropped = files to delete.
create or replace function tab.bill_edit(p_id uuid, p_bill jsonb, p_items jsonb, p_rev text, p_seen_claims uuid[], p_seen_receipts text[])
returns table (result text, detail text, dropped text[])
language plpgsql security invoker set search_path = '' as $$
declare st text; what text; b tab.bills%rowtype; r tab.bills%rowtype; gone text[]; unseen text[];
begin
  st := tab.bill_lock(p_id);
  if st = 'ok' and (select v.rev from tab.bill_rev(p_id) v) is distinct from p_rev then st := 'changed'; end if;
  if st = 'ok' then
    select i.name into what from tab.claims c join tab.items i on i.id = c.item_id
      where c.bill_id = p_id and c.id <> all (p_seen_claims)
        and not exists (select 1 from jsonb_to_recordset(p_items) as x(id uuid, quantity integer) where x.id = i.id and c.unit_index < x.quantity)
      limit 1;
    if found then st := 'claimed'; end if;
  end if;
  if st <> 'ok' then return query select st, what, null::text[]; return; end if;

  select * into b from tab.bills x where x.id = p_id;
  r := jsonb_populate_record(b, p_bill);
  select coalesce(array_agg(p) filter (where p = any (p_seen_receipts)), '{}'), coalesce(array_agg(p) filter (where p <> all (p_seen_receipts)), '{}')
    into gone, unseen from unnest(b.receipt_urls) p where p <> all (r.receipt_urls);
  update tab.bills x set name = r.name, currency = r.currency, tip_percentage = r.tip_percentage, tip_split_type = r.tip_split_type,
      tip_fixed_amount = r.tip_fixed_amount, tip_usd_amount = r.tip_usd_amount, subtotal = r.subtotal, tax_amount = r.tax_amount,
      tax_items = r.tax_items, tax_included = r.tax_included, discount_amount = r.discount_amount, grand_total = r.grand_total,
      receipt_urls = r.receipt_urls || unseen, status = 'active'
    where x.id = p_id;
  delete from tab.items i where i.bill_id = p_id and not exists (select 1 from jsonb_to_recordset(p_items) as x(id uuid) where x.id = i.id);
  update tab.items i set name = x.name, price = x.price, quantity = x.quantity, note = x.note, position = x.position, discount = x.discount
    from jsonb_to_recordset(p_items) as x(id uuid, name text, price numeric, quantity integer, note text, position integer, discount numeric)
    where i.id = x.id and i.bill_id = p_id;
  delete from tab.claims c using tab.items i where i.id = c.item_id and i.bill_id = p_id and c.unit_index >= i.quantity; -- units that are gone
  perform tab.bill_items_add(p_id, p_items);
  return query select 'ok'::text, null::text, gone;
end $$;
revoke execute on function tab.bill_edit(uuid, jsonb, jsonb, text, uuid[], text[]) from public, anon, authenticated;
grant execute on function tab.bill_edit(uuid, jsonb, jsonb, text, uuid[], text[]) to service_role;

-- ── Daily limits on the paid AI ──
create table if not exists tab.ai_usage (
  day  date not null,
  kind text not null check (kind in ('receipt', 'expense')),
  who  text not null,              -- phone, or '*' for the whole app
  n    integer not null default 0,
  primary key (day, kind, who)
);
alter table tab.ai_usage enable row level security;
revoke all on tab.ai_usage from public, anon, authenticated;
grant all on tab.ai_usage to service_role;

-- Counts one call BEFORE it is made. A refused call is not counted. Days are US Eastern; counts are kept for a week.
create or replace function tab.ai_take(p_phone text, p_kind text, p_account_max integer, p_app_max integer)
returns table (result text)
language plpgsql security invoker set search_path = '' as $$
declare today date := (now() at time zone 'America/New_York')::date; app integer; account integer;
begin
  insert into tab.ai_usage (day, kind, who) values (today, p_kind, '*') on conflict do nothing;
  select u.n into app from tab.ai_usage u where u.day = today and u.kind = p_kind and u.who = '*' for update; -- one at a time from here
  insert into tab.ai_usage (day, kind, who) values (today, p_kind, p_phone) on conflict do nothing;
  select u.n into account from tab.ai_usage u where u.day = today and u.kind = p_kind and u.who = p_phone;
  if account >= p_account_max then return query select 'account'::text; return; end if;
  if app >= p_app_max then return query select 'app'::text; return; end if;
  update tab.ai_usage u set n = u.n + 1 where u.day = today and u.kind = p_kind and u.who in ('*', p_phone);
  delete from tab.ai_usage u where u.day < today - 7;
  return query select 'ok'::text;
end $$;
revoke execute on function tab.ai_take(text, text, integer, integer) from public, anon, authenticated;
grant execute on function tab.ai_take(text, text, integer, integer) to service_role;
