-- Bills: a guest can say "I paid", the owner can split what nobody claimed, and editing a claimed item asks for a new "Confirm".
-- Additive only: one nullable column, two new functions, and bill_edit with the same signature and the same answers.
-- Safe while the previous version of the app runs. Needs 20261224e (bill_lock, bill_rev, bill_items_add).
-- Everything here is service-role only: the browser goes through /api.

-- ── "I paid" ──
-- When the guest said they paid. Only the owner sets has_paid; taking has_paid back clears this too (lib/tab/ops/bills.js).
alter table tab.guests add column if not exists says_paid_at timestamptz;

-- ── Split what's left with everyone ──
-- Every unit nobody has claimed is claimed by every guest on the bill, in one step. added = the new claims (for Undo).
-- Changed items need a new "Confirm" from everyone.
create or replace function tab.claims_split_rest(p_bill uuid) returns table (result text, added jsonb)
language plpgsql security invoker set search_path = '' as $$
declare st text; made jsonb;
begin
  st := tab.bill_lock(p_bill);
  if st <> 'ok' then return query select st, null::jsonb; return; end if;
  with open_units as (
    select i.id as item_id, u as unit_index
      from tab.items i cross join lateral generate_series(0, coalesce(i.quantity, 1) - 1) u
     where i.bill_id = p_bill
       and not exists (select 1 from tab.claims c where c.item_id = i.id and c.unit_index = u)
  ), ins as (
    insert into tab.claims (bill_id, item_id, unit_index, guest_phone)
    select p_bill, o.item_id, o.unit_index, g.phone from open_units o cross join tab.guests g where g.bill_id = p_bill
    on conflict do nothing
    returning id, bill_id, item_id, unit_index, guest_phone
  )
  select coalesce(jsonb_agg(to_jsonb(ins)), '[]'::jsonb) into made from ins;
  if jsonb_array_length(made) > 0 then
    update tab.guests g set has_confirmed = false where g.bill_id = p_bill and g.has_confirmed;
  end if;
  return query select 'ok'::text, made;
end $$;
revoke execute on function tab.claims_split_rest(uuid) from public, anon, authenticated;
grant execute on function tab.claims_split_rest(uuid) to service_role;

-- Takes back a list of claims on one bill (Undo of the split). Whoever loses a claim is asked to confirm again.
create or replace function tab.claims_remove_many(p_bill uuid, p_claims uuid[]) returns table (result text, removed integer)
language plpgsql security invoker set search_path = '' as $$
declare st text; who text[]; n integer;
begin
  st := tab.bill_lock(p_bill);
  if st <> 'ok' then return query select st, 0; return; end if;
  with del as (delete from tab.claims c where c.bill_id = p_bill and c.id = any (p_claims) returning c.guest_phone)
  select coalesce(array_agg(distinct d.guest_phone), '{}'), count(*)::integer into who, n from del d;
  update tab.guests g set has_confirmed = false where g.bill_id = p_bill and g.has_confirmed and g.phone = any (who);
  return query select 'ok'::text, n;
end $$;
revoke execute on function tab.claims_remove_many(uuid, uuid[]) from public, anon, authenticated;
grant execute on function tab.claims_remove_many(uuid, uuid[]) to service_role;

-- ── Saving an edited bill ──
-- As in 20261224e, plus: whoever had claimed an item that is removed, or whose price, quantity or discount changes,
-- is asked to confirm again (a new name or note is not a different order).
create or replace function tab.bill_edit(p_id uuid, p_bill jsonb, p_items jsonb, p_rev text, p_seen_claims uuid[], p_seen_receipts text[])
returns table (result text, detail text, dropped text[])
language plpgsql security invoker set search_path = '' as $$
declare st text; what text; b tab.bills%rowtype; r tab.bills%rowtype; gone text[]; unseen text[]; touched text[];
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

  select coalesce(array_agg(distinct c.guest_phone), '{}') into touched from tab.claims c join tab.items i on i.id = c.item_id
    where c.bill_id = p_id
      and not exists (select 1 from jsonb_to_recordset(p_items) as x(id uuid, price numeric, quantity integer, discount numeric)
        where x.id = i.id and x.price = i.price and x.quantity = coalesce(i.quantity, 1) and coalesce(x.discount, 0) = coalesce(i.discount, 0));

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
  update tab.guests g set has_confirmed = false where g.bill_id = p_id and g.has_confirmed and g.phone = any (touched);
  return query select 'ok'::text, null::text, gone;
end $$;
revoke execute on function tab.bill_edit(uuid, jsonb, jsonb, text, uuid[], text[]) from public, anon, authenticated;
grant execute on function tab.bill_edit(uuid, jsonb, jsonb, text, uuid[], text[]) to service_role;
