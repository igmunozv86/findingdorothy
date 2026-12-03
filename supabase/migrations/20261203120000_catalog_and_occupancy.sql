-- FindingDorothy catalog, external venue signals, pride events, and occupancy.
-- Single-database schema for Supabase (Free Tier).
-- Apply after 20261007040000_account.sql and 20261008130000_signals.sql.
-- Note: user-authored private reviews remain in public.reviews; external cited
-- review evidence lives in public.venue_signals to avoid any collision.

-- 1. Cities (one row per data/cities/<slug>.json)
create table if not exists public.cities (
  slug text primary key,
  name text not null,
  country text not null,
  region text not null check (
    region in ('North America', 'Europe', 'Latin America', 'Asia-Pacific', 'Middle East', 'Africa')
  ),
  gayborhood text,
  lat double precision not null,
  lon double precision not null,
  tz text not null,
  status text not null check (status in ('seeded', 'live')),
  airports text[] not null default '{}',
  last_updated date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Venues (canonical TEXT id matching data/cities/<slug>.json, e.g. sao-paulo-hotel-chilli)
create table if not exists public.venues (
  id text primary key,
  city_slug text not null references public.cities (slug) on delete cascade,
  name text not null,
  category text not null check (category in ('brunch', 'bar', 'club', 'sauna', 'cruise', 'sex')),
  neighborhood text not null,
  address text not null,
  lat double precision,
  lon double precision,
  hours jsonb not null,
  hours_verified boolean not null default false,
  review_features jsonb not null default '[]'::jsonb,
  instagram text,
  events_url text check (events_url is null or events_url ~ '^https?://'),
  live_counter_url text check (live_counter_url is null or live_counter_url ~ '^https?://'),
  sources jsonb not null default '[]'::jsonb,
  google_place_id text,
  status text not null default 'operating' check (status in ('operating', 'closed', 'rebranded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint venues_coords_pair check ((lat is null) = (lon is null))
);

create index if not exists idx_venues_city_slug on public.venues (city_slug);
create index if not exists idx_venues_city_category on public.venues (city_slug, category);
create index if not exists idx_venues_status on public.venues (status);

-- 3. External review-extracted signals (cited, dated, recency-weighted; never unverified)
create table if not exists public.venue_signals (
  id uuid primary key default gen_random_uuid(),
  venue_id text not null references public.venues (id) on delete cascade,
  source_url text not null check (source_url ~ '^https?://'),
  source_tier smallint not null check (source_tier between 0 and 3),
  source_type text not null,
  retrieved_at timestamptz not null,
  aspect text not null check (aspect in ('cleanliness', 'safety', 'crowd', 'facilities', 'staff', 'value')),
  sentiment real not null check (sentiment between -1 and 1),
  evidence_date date,
  quote text,
  recency_weight real not null default 1.0 check (recency_weight >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_venue_signals_venue_date
  on public.venue_signals (venue_id, evidence_date desc nulls last);

-- 4. Pride & dated events (organizer-verified only)
create table if not exists public.events (
  id text primary key,
  city_slug text not null references public.cities (slug) on delete cascade,
  name text not null,
  type text not null check (type in ('pride')),
  start_date date not null,
  end_date date not null,
  source_url text not null check (source_url ~ '^https?://'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint events_date_order check (end_date >= start_date)
);

create index if not exists idx_events_city_dates
  on public.events (city_slug, start_date, end_date);

-- 5. Occupancy readings (venue live counters + anonymous 3-tap check-ins; zero PII)
create table if not exists public.occupancy (
  id uuid primary key default gen_random_uuid(),
  venue_id text not null references public.venues (id) on delete cascade,
  kind text not null check (kind in ('live_counter', 'checkin')),
  count integer check (count is null or count >= 0),
  reported_busyness text check (
    reported_busyness is null or reported_busyness in ('dead', 'ok', 'packed')
  ),
  source_url text check (source_url is null or source_url ~ '^https?://'),
  observed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint occupancy_kind_payload check (
    (kind = 'live_counter' and count is not null and source_url is not null)
    or (kind = 'checkin' and reported_busyness is not null)
  )
);

create index if not exists idx_occupancy_venue_observed
  on public.occupancy (venue_id, observed_at desc);

create index if not exists idx_occupancy_kind_observed
  on public.occupancy (kind, observed_at desc);

-- Latest live counter per venue (Worker still enforces 15-minute freshness window)
create or replace view public.latest_live_occupancy
with (security_invoker = true) as
select distinct on (venue_id)
  venue_id,
  count,
  source_url,
  observed_at
from public.occupancy
where kind = 'live_counter'
order by venue_id, observed_at desc;

-- Row-Level Security: catalog is public read-only; all writes require service_role
alter table public.cities enable row level security;
alter table public.venues enable row level security;
alter table public.venue_signals enable row level security;
alter table public.events enable row level security;
alter table public.occupancy enable row level security;

drop policy if exists cities_public_read on public.cities;
create policy cities_public_read on public.cities
  for select using (true);

drop policy if exists venues_public_read on public.venues;
create policy venues_public_read on public.venues
  for select using (true);

drop policy if exists venue_signals_public_read on public.venue_signals;
create policy venue_signals_public_read on public.venue_signals
  for select using (true);

drop policy if exists events_public_read on public.events;
create policy events_public_read on public.events
  for select using (true);

drop policy if exists occupancy_public_read on public.occupancy;
create policy occupancy_public_read on public.occupancy
  for select using (true);

grant select on public.latest_live_occupancy to anon, authenticated;
