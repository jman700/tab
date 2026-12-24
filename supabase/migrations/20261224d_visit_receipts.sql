-- Adds and removes receipts on a visit in one statement, so two people saving at once never drop each other's.
-- Additive: no table changes. Called by the server only (service_role).
create or replace function tab.visit_receipts(p_visit uuid, p_add text[], p_remove text[])
returns void
language sql security invoker set search_path = '' as $$
  update tab.visits v
  set receipt_paths = array(
        select p from unnest(v.receipt_paths || p_add) with ordinality as u (p, n)
        where p <> all (p_remove)
        group by p order by min(n)),
      updated_at = now()
  where v.id = p_visit;
$$;
revoke execute on function tab.visit_receipts(uuid, text[], text[]) from public, anon, authenticated;
grant execute on function tab.visit_receipts(uuid, text[], text[]) to service_role;
