-- Restaurant guide: two statements that must be atomic because two people can save at the same time.
-- Additive: no table changes. Called by the server only (service_role).

-- Adds and removes receipts on a visit, so nobody drops the other's. A receipt copied from the same bill by both
-- people has the same file name in each person's folder: the first one stays.
create or replace function tab.visit_receipts(p_visit uuid, p_add text[], p_remove text[])
returns void
language sql security invoker set search_path = '' as $$
  update tab.visits v
  set receipt_paths = array(
        select (array_agg(p order by n))[1] from unnest(v.receipt_paths || p_add) with ordinality as u (p, n)
        where p <> all (p_remove)
        group by regexp_replace(p, '^.*/', '') order by min(n)),
      updated_at = now()
  where v.id = p_visit;
$$;
revoke execute on function tab.visit_receipts(uuid, text[], text[]) from public, anon, authenticated;
grant execute on function tab.visit_receipts(uuid, text[], text[]) to service_role;

-- Creates a visit with the people who were there. For a bill that the caller (or these same people) already saved,
-- returns that visit instead. p_visit holds the columns of tab.visits; p_visit.created_by is the caller.
create or replace function tab.visit_create(p_visit jsonb, p_people text[])
returns table (out_id uuid, out_created boolean)
language plpgsql security invoker set search_path = '' as $$
declare r tab.visits%rowtype; found_id uuid;
begin
  r := jsonb_populate_record(null::tab.visits, p_visit);
  if r.bill_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('tab.visit:' || r.bill_id, 0));
    select x.id into found_id
    from tab.visits x, lateral (select array(select vp.phone from tab.visit_people vp where vp.visit_id = x.id) as phones) w
    where x.bill_id = r.bill_id
      and (r.created_by = any (w.phones) or p_people <@ w.phones or (x.created_by = r.created_by and p_people && w.phones))
    order by x.created_at, x.id limit 1;
    if found_id is not null then return query select found_id, false; return; end if;
  end if;
  insert into tab.visits (restaurant_id, created_by, visited_on, currency, subtotal, tax, tip, total, bill_id)
  values (r.restaurant_id, r.created_by, r.visited_on, coalesce(r.currency, 'USD'), r.subtotal, r.tax, r.tip, r.total, r.bill_id)
  returning id into found_id;
  insert into tab.visit_people (visit_id, phone) select found_id, p from unnest(p_people) p;
  return query select found_id, true;
end $$;
revoke execute on function tab.visit_create(jsonb, text[]) from public, anon, authenticated;
grant execute on function tab.visit_create(jsonb, text[]) to service_role;
