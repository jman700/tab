-- Where places are on the map, for "Near me" and the map page. Both columns empty = no pin and no distance.
-- Filled for the shared list only, by hand, with the SQL that `node scripts/geocode.mjs --sql` prints.
-- No new tables, functions or views; the tables stay service-role only. Safe to run again.

alter table tab.restaurants          add column if not exists lat double precision, add column if not exists lng double precision;
alter table tab.restaurant_locations add column if not exists lat double precision, add column if not exists lng double precision;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'restaurants_coordinates' and conrelid = 'tab.restaurants'::regclass) then
    alter table tab.restaurants add constraint restaurants_coordinates
      check ((lat is null) = (lng is null) and (lat is null or (lat between -90 and 90 and lng between -180 and 180)));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'restaurant_locations_coordinates' and conrelid = 'tab.restaurant_locations'::regclass) then
    alter table tab.restaurant_locations add constraint restaurant_locations_coordinates
      check ((lat is null) = (lng is null) and (lat is null or (lat between -90 and 90 and lng between -180 and 180)));
  end if;
end $$;
