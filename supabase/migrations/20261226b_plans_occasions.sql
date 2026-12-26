-- Occasion on a visit, a planned night on Want to try, and one veto per person per night. Safe to run again.
-- Apply BEFORE the code that uses it is deployed: saving a visit writes tab.visits.occasion.
-- Service-role only, like the rest of the guide. New columns are covered by the grants their tables already have.

-- The same list as OCCASIONS in lib/tab/guide/save.js and in js/guide.js.
alter table tab.visits add column if not exists occasion text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'visits_occasion' and conrelid = 'tab.visits'::regclass) then
    alter table tab.visits add constraint visits_occasion
      check (occasion in ('date_night', 'friends', 'family', 'birthday', 'anniversary', 'celebration', 'work', 'casual'));
  end if;
end $$;

-- A planned night. Local wall-clock time at the restaurant, so no time zone. planned_location is 'first' (the restaurant's own
-- address) or the id of one of its other locations; an id that is gone simply means nobody said which one.
alter table tab.wants add column if not exists planned_on date;
alter table tab.wants add column if not exists planned_time text;
alter table tab.wants add column if not exists planned_location text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'wants_plan' and conrelid = 'tab.wants'::regclass) then
    alter table tab.wants add constraint wants_plan check (
      (planned_time is null or planned_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
      and (planned_location is null or planned_location = 'first' or planned_location ~ '^[0-9a-f-]{36}$')
      and (planned_on is not null or (planned_time is null and planned_location is null)));
  end if;
end $$;

-- One veto per person per night (the primary key). night = the evening on their phone; it turns at 4 in the morning.
create table if not exists tab.tonight_vetoes (
  phone         text not null references tab.users (phone) on delete cascade,
  night         date not null,
  restaurant_id uuid not null references tab.restaurants (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (phone, night)
);
create index if not exists tonight_vetoes_restaurant on tab.tonight_vetoes (restaurant_id);
alter table tab.tonight_vetoes enable row level security;
revoke all on tab.tonight_vetoes from public, anon, authenticated;
grant all on tab.tonight_vetoes to service_role;
