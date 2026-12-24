-- A tip entered as an amount ("200 pesos") keeps that amount when the bill is edited later.
-- In the bill's own currency; 0 = the tip is a percentage (tip_percentage), which is every existing bill.
-- tab.bills keeps its current access: row level security on, service_role only.
alter table tab.bills add column if not exists tip_fixed_amount numeric not null default 0
  check (tip_fixed_amount >= 0);
