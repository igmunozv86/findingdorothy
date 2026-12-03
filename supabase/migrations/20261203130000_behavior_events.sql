-- Minimal, zero-PII product behavior events.
-- Page views stay on cookieless Cloudflare Web Analytics so Postgres is not flooded.
-- Stores only high-signal product actions with zero IP, zero cookies, and zero user_id.
-- Apply after 20261203120000_catalog_and_occupancy.sql.

create table if not exists public.behavior_events (
  id bigserial primary key,
  event_type text not null check (event_type in ('venue_click', 'forecast_view', 'city_search')),
  city_slug text,
  venue_id text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_behavior_events_type_created
  on public.behavior_events (event_type, created_at desc);

create index if not exists idx_behavior_events_city_created
  on public.behavior_events (city_slug, created_at desc);

-- Private analytics table: RLS enabled with NO public select/insert policies.
-- Only the Cloudflare Worker (via SUPABASE_SERVICE_ROLE_KEY) can insert rows.
alter table public.behavior_events enable row level security;
