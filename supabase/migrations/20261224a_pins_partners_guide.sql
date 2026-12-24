-- PIN sign-in, partner linking and the restaurant guide.
-- Every table is service-role only (RLS on, no policies, no browser grants): the browser goes through /api/tab.

-- ── Sign-in secrets (kept apart from tab.users so "select *" there can never leak a hash) ──
create table if not exists tab.user_secrets (
  phone            text primary key references tab.users (phone) on delete cascade,
  pin_hash         text,
  pin_set_at       timestamptz,
  questions        jsonb not null default '[]'::jsonb,   -- [{ "q": key, "hash": scrypt }]
  session_version  integer not null default 1,           -- bump = every signed-in device is signed out
  pin_fails        integer not null default 0,
  pin_locked_until timestamptz,
  qa_fails         integer not null default 0,
  qa_locked_until  timestamptz,
  reset_code_hash  text,                                 -- one-time code issued by an admin
  reset_expires_at timestamptz,
  updated_at       timestamptz not null default now()
);

-- Counts one attempt atomically BEFORE the secret is checked, so parallel guesses cannot slip past the limit.
-- 5 tries, then 15 minutes; 10 then 1 hour; from 15 on, 24 hours after every 5.
create or replace function tab.secret_attempt(p_phone text, p_kind text)
returns table (allowed boolean, locked_until timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare s tab.user_secrets%rowtype; n integer; l timestamptz;
begin
  if p_kind not in ('pin', 'qa') then raise exception 'bad kind'; end if;
  select * into s from tab.user_secrets u where u.phone = p_phone for update;
  if not found then return query select false, null::timestamptz; return; end if;
  l := case when p_kind = 'pin' then s.pin_locked_until else s.qa_locked_until end;
  if l is not null and l > now() then return query select false, l; return; end if;
  n := (case when p_kind = 'pin' then s.pin_fails else s.qa_fails end) + 1;
  l := case when n % 5 <> 0 then null
            when n = 5  then now() + interval '15 minutes'
            when n = 10 then now() + interval '1 hour'
            else now() + interval '24 hours' end;
  if p_kind = 'pin' then
    update tab.user_secrets u set pin_fails = n, pin_locked_until = l, updated_at = now() where u.phone = p_phone;
  else
    update tab.user_secrets u set qa_fails = n, qa_locked_until = l, updated_at = now() where u.phone = p_phone;
  end if;
  return query select true, l;
end $$;
revoke execute on function tab.secret_attempt(text, text) from public, anon, authenticated;
grant execute on function tab.secret_attempt(text, text) to service_role;

-- ── Partners ──
create table if not exists tab.partner_links (
  id              uuid primary key default gen_random_uuid(),
  requester_phone text not null references tab.users (phone) on delete cascade,
  partner_phone   text not null references tab.users (phone) on delete cascade,
  status          text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at      timestamptz not null default now(),
  accepted_at     timestamptz,
  check (requester_phone <> partner_phone)
);
create unique index if not exists partner_links_pair on tab.partner_links (least(requester_phone, partner_phone), greatest(requester_phone, partner_phone));
create unique index if not exists partner_links_one_requester on tab.partner_links (requester_phone) where status = 'accepted';
create unique index if not exists partner_links_one_partner on tab.partner_links (partner_phone) where status = 'accepted';

-- ── Guide ──
create table if not exists tab.cities (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  region     text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists cities_name_region on tab.cities (lower(name), lower(region));

create table if not exists tab.user_cities (
  phone    text not null references tab.users (phone) on delete cascade,
  city_id  uuid not null references tab.cities (id) on delete cascade,
  position integer not null default 0,
  primary key (phone, city_id)
);

create table if not exists tab.restaurants (
  id           uuid primary key default gen_random_uuid(),
  city_id      uuid not null references tab.cities (id),
  name         text not null,
  cuisine      text not null default '',
  neighborhood text not null default '',
  price_level  integer check (price_level between 1 and 4),
  address      text,
  phone        text,
  website      text,
  michelin     text check (michelin in ('three', 'two', 'one', 'green', 'bib', 'recommended')),
  blurb        text,
  source_url   text,
  checked_on   date,
  created_by   text references tab.users (phone) on delete set null,
  is_seed      boolean not null default false,           -- seed = everyone sees it; otherwise creator + partner only
  closed       boolean not null default false,
  created_at   timestamptz not null default now()
);
create unique index if not exists restaurants_seed_name on tab.restaurants (city_id, lower(name)) where is_seed;
create index if not exists restaurants_city on tab.restaurants (city_id);

create table if not exists tab.wants (
  phone         text not null references tab.users (phone) on delete cascade,
  restaurant_id uuid not null references tab.restaurants (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (phone, restaurant_id)
);

create table if not exists tab.visits (
  id            uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references tab.restaurants (id) on delete cascade,
  created_by    text not null references tab.users (phone) on delete cascade,
  visited_on    date not null,
  currency      text not null default 'USD',
  subtotal      numeric, tax numeric, tip numeric, total numeric,
  receipt_paths text[] not null default '{}',
  bill_id       uuid references tab.bills (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists visits_restaurant on tab.visits (restaurant_id, visited_on desc);
create index if not exists visits_creator on tab.visits (created_by);
create index if not exists visits_bill on tab.visits (bill_id);

create table if not exists tab.visit_people (
  visit_id uuid not null references tab.visits (id) on delete cascade,
  phone    text not null references tab.users (phone) on delete cascade,
  primary key (visit_id, phone)
);
create index if not exists visit_people_phone on tab.visit_people (phone);

create table if not exists tab.dishes (
  id       uuid primary key default gen_random_uuid(),
  visit_id uuid not null references tab.visits (id) on delete cascade,
  name     text not null,
  price    numeric,
  quantity integer not null default 1,
  position integer not null default 0
);
create index if not exists dishes_visit on tab.dishes (visit_id);

-- dish_id null = the restaurant as a whole, on that visit.
create table if not exists tab.ratings (
  id           uuid primary key default gen_random_uuid(),
  visit_id     uuid not null references tab.visits (id) on delete cascade,
  dish_id      uuid references tab.dishes (id) on delete cascade,
  phone        text not null references tab.users (phone) on delete cascade,
  score        integer check (score between 1 and 10),
  note         text,
  note_private boolean not null default false,           -- partner still sees it; it never leaves in a share
  again        boolean,
  entered_by   text not null,
  updated_at   timestamptz not null default now(),
  unique nulls not distinct (visit_id, dish_id, phone)
);
create index if not exists ratings_dish on tab.ratings (dish_id);
create index if not exists ratings_phone on tab.ratings (phone);

create table if not exists tab.guide_photos (
  id            uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references tab.restaurants (id) on delete cascade,
  visit_id      uuid references tab.visits (id) on delete cascade,
  dish_id       uuid references tab.dishes (id) on delete cascade,
  path          text not null unique,
  created_by    text not null references tab.users (phone) on delete cascade,
  created_at    timestamptz not null default now()
);
create index if not exists guide_photos_restaurant on tab.guide_photos (restaurant_id);
create index if not exists guide_photos_visit on tab.guide_photos (visit_id);

create table if not exists tab.guide_shares (
  id          uuid primary key default gen_random_uuid(),
  token       text not null unique,
  owner_phone text not null references tab.users (phone) on delete cascade,
  city_id     uuid references tab.cities (id) on delete cascade,
  title       text not null,
  options     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);
create index if not exists guide_shares_owner on tab.guide_shares (owner_phone);

do $$
declare t text;
begin
  foreach t in array array['user_secrets','partner_links','cities','user_cities','restaurants','wants','visits','visit_people','dishes','ratings','guide_photos','guide_shares'] loop
    execute format('alter table tab.%I enable row level security', t);
    execute format('revoke all on tab.%I from anon, authenticated', t);
    execute format('grant all on tab.%I to service_role', t);
  end loop;
end $$;
