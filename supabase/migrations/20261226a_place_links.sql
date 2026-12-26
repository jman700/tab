-- Links on the restaurant page: where to reserve, the menu, and Instagram.
-- A booking page belongs to one address, so further locations have their own.
-- Only columns on service-role-only tables: no new grants. Safe to run again.

alter table tab.restaurants add column if not exists booking_url text check (booking_url ~ '^https://');
alter table tab.restaurants add column if not exists menu_url text check (menu_url ~ '^https://');
alter table tab.restaurants add column if not exists instagram text check (instagram ~ '^[a-z0-9._]{1,30}$'); -- the bare handle, no @
alter table tab.restaurant_locations add column if not exists booking_url text check (booking_url ~ '^https://');
