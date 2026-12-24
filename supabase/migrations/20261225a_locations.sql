-- Restaurants with several locations.
-- The first location stays on tab.restaurants (neighborhood, address, phone); every further one is a row here.
-- Service-role only (RLS on, no policies, no browser grants), like the rest of the guide. Safe to run again.

create table if not exists tab.restaurant_locations (
  id            uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references tab.restaurants (id) on delete cascade,
  name          text not null,                            -- the area, as people call it: 'Lake Nona'
  address       text,
  phone         text,
  source_url    text,
  checked_on    date,
  created_by    text references tab.users (phone) on delete set null,
  is_seed       boolean not null default false,           -- seed = everyone sees it; otherwise creator + partner only
  closed        boolean not null default false,
  created_at    timestamptz not null default now(),
  unique (id, restaurant_id)                              -- target of the visits foreign key
);
create unique index if not exists restaurant_locations_seed_name on tab.restaurant_locations (restaurant_id, lower(name)) where is_seed;
create index if not exists restaurant_locations_restaurant on tab.restaurant_locations (restaurant_id);
create index if not exists restaurant_locations_creator on tab.restaurant_locations (created_by);

alter table tab.restaurant_locations enable row level security;
revoke all on tab.restaurant_locations from public, anon, authenticated;
grant all on tab.restaurant_locations to service_role;

-- Where a visit was: at_first = the restaurant's own address, location_id = one of the others, neither = nobody said.
alter table tab.visits add column if not exists location_id uuid;
alter table tab.visits add column if not exists at_first boolean not null default false;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'visits_location' and conrelid = 'tab.visits'::regclass) then
    -- A visit can only point at a location of its own restaurant. Removing a location keeps the visit.
    alter table tab.visits add constraint visits_location foreign key (location_id, restaurant_id)
      references tab.restaurant_locations (id, restaurant_id) on delete set null (location_id);
    alter table tab.visits add constraint visits_one_location check (location_id is null or not at_first);
  end if;
end $$;
create index if not exists visits_location_id on tab.visits (location_id) where location_id is not null;
