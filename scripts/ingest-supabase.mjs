#!/usr/bin/env node
// Idempotent ingestion from data/cities/*.json into Supabase (single database).
// Authoring format stays data/cities/<slug>.json; this script validates every file
// through packages/cities/load.js (which calls validateCity) before any write.
//
// Usage:
//   node scripts/ingest-supabase.mjs --dry-run
//   node scripts/ingest-supabase.mjs --dry-run --city san-francisco
//   node scripts/ingest-supabase.mjs
//   node scripts/ingest-supabase.mjs --city san-francisco
//
// Env (read from process.env or .env.local):
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

import { existsSync, readFileSync } from 'node:fs';
import { loadCities } from '../packages/cities/load.js';
import { AIRPORT_CODES } from '../packages/cities/airports.js';

const ROOT = new URL('../', import.meta.url);
const CITIES_DIR = new URL('../data/cities/', import.meta.url);
const LIVE_PATH = new URL('../data/live-occupancy.json', import.meta.url);

function loadDotEnv(fileUrl) {
  if (!existsSync(fileUrl)) return;
  const text = readFileSync(fileUrl, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

function parseArgs(argv) {
  const opts = { dryRun: false, city: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--city' && argv[i + 1]) {
      opts.city = String(argv[i + 1]).trim();
      i += 1;
    } else if (arg.startsWith('--city=')) {
      opts.city = arg.slice('--city='.length).trim();
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/ingest-supabase.mjs [--dry-run] [--city <slug>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'event';
}

function eventId(citySlug, event) {
  return `${citySlug}:${event.start}:${slugify(event.name)}`;
}

function mapCityRow(city, nowIso) {
  return {
    slug: city.id,
    name: city.name,
    country: city.country,
    region: city.region,
    gayborhood: city.gayborhood ?? null,
    lat: city.lat,
    lon: city.lon,
    tz: city.tz,
    status: city.status,
    airports: AIRPORT_CODES[city.id] || [],
    last_updated: city.last_updated,
    updated_at: nowIso,
  };
}

function mapVenueRow(citySlug, venue, nowIso) {
  // Deliberately omit google_place_id so re-ingesting city JSON never wipes DB-only Places IDs.
  return {
    id: venue.id,
    city_slug: citySlug,
    name: venue.name,
    category: venue.category,
    neighborhood: venue.neighborhood,
    address: venue.address,
    lat: venue.lat,
    lon: venue.lon,
    hours: venue.hours,
    hours_verified: venue.hours_verified === true,
    review_features: venue.review_features,
    instagram: venue.instagram ?? null,
    events_url: venue.events_url ?? null,
    live_counter_url: venue.live_counter ?? null,
    sources: venue.sources,
    status: 'operating',
    updated_at: nowIso,
  };
}

function mapEventRow(citySlug, event, nowIso) {
  return {
    id: eventId(citySlug, event),
    city_slug: citySlug,
    name: event.name,
    type: event.type,
    start_date: event.start,
    end_date: event.end,
    source_url: event.source,
    updated_at: nowIso,
  };
}

function readLiveOccupancy() {
  if (!existsSync(LIVE_PATH)) return null;
  try {
    const row = JSON.parse(readFileSync(LIVE_PATH, 'utf8'));
    if (
      row
      && row.kind === 'live-occupancy'
      && typeof row.venue_id === 'string'
      && row.venue_id
      && typeof row.source_url === 'string'
      && /^https?:\/\//.test(row.source_url)
      && Number.isInteger(row.count)
      && row.count >= 0
      && Number.isFinite(Date.parse(row.retrieved_at))
    ) {
      return {
        venue_id: row.venue_id,
        kind: 'live_counter',
        count: row.count,
        reported_busyness: null,
        source_url: row.source_url,
        observed_at: row.retrieved_at,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

class SupabaseRest {
  constructor(url, serviceRoleKey) {
    this.base = url.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');
    this.key = serviceRoleKey.trim();
  }

  async request(path, { method = 'GET', body, prefer } = {}) {
    const headers = {
      apikey: this.key,
      Accept: 'application/json',
    };
    // Legacy service_role keys are JWTs (eyJ...); newer sb_secret_ keys authenticate via apikey alone.
    if (!this.key.startsWith('sb_')) {
      headers.Authorization = `Bearer ${this.key}`;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;

    const response = await fetch(`${this.base}/rest/v1/${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Supabase ${method} ${path} failed (${response.status}): ${detail.slice(0, 400)}`);
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async upsert(table, rows, onConflict) {
    for (const batch of chunk(rows, 100)) {
      await this.request(`${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
        method: 'POST',
        body: batch,
        prefer: 'resolution=merge-duplicates,return=minimal',
      });
    }
  }
}

async function main() {
  loadDotEnv(new URL('.env.local', ROOT));
  loadDotEnv(new URL('.env', ROOT));

  const opts = parseArgs(process.argv.slice(2));
  const allCities = loadCities(CITIES_DIR);
  const cities = opts.city
    ? allCities.filter((city) => city.id === opts.city)
    : allCities;

  if (!cities.length) {
    throw new Error(opts.city ? `City slug not found: ${opts.city}` : 'No city files found');
  }

  const nowIso = new Date().toISOString();
  const cityRows = cities.map((city) => mapCityRow(city, nowIso));
  const venueRows = [];
  const eventRows = [];
  const venueIdsByCity = new Map();
  const eventIdsByCity = new Map();

  for (const city of cities) {
    const vIds = new Set();
    for (const venue of city.venues) {
      venueRows.push(mapVenueRow(city.id, venue, nowIso));
      vIds.add(venue.id);
    }
    venueIdsByCity.set(city.id, vIds);

    const eIds = new Set();
    for (const event of city.events) {
      const row = mapEventRow(city.id, event, nowIso);
      if (eIds.has(row.id)) {
        throw new Error(`Duplicate event id ${row.id} in ${city.id}`);
      }
      eventRows.push(row);
      eIds.add(row.id);
    }
    eventIdsByCity.set(city.id, eIds);
  }

  const liveRow = readLiveOccupancy();
  const liveApplies = liveRow && venueRows.some((v) => v.id === liveRow.venue_id);

  if (opts.dryRun) {
    const missingAirports = cityRows.filter((c) => !c.airports.length).map((c) => c.slug);
    console.log(`[dry-run] validated ${cityRows.length} cities, ${venueRows.length} venues, ${eventRows.length} events`);
    if (liveApplies) {
      console.log(`[dry-run] live occupancy reading ready: ${liveRow.venue_id} (${liveRow.count} at ${liveRow.observed_at})`);
    }
    if (missingAirports.length) {
      console.log(`[dry-run] warning: cities without IATA codes: ${missingAirports.join(', ')}`);
    } else {
      console.log('[dry-run] all cities have IATA airport codes');
    }
    console.log('[dry-run] no database writes performed');
    return;
  }

  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (set in .env.local or environment).');
    process.exit(1);
  }

  const db = new SupabaseRest(url, serviceKey);

  // 1. Upsert cities
  await db.upsert('cities', cityRows, 'slug');

  // 2. Upsert operating venues
  await db.upsert('venues', venueRows, 'id');

  // 3. Soft-close any venue previously operating in these cities that was removed from JSON
  let closedCount = 0;
  for (const city of cities) {
    const currentIds = venueIdsByCity.get(city.id);
    const existing = await db.request(
      `venues?select=id&city_slug=eq.${encodeURIComponent(city.id)}&status=eq.operating`
    );
    const removed = (existing || []).map((r) => r.id).filter((id) => !currentIds.has(id));
    if (removed.length) {
      const inList = removed.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(',');
      await db.request(`venues?id=in.(${encodeURIComponent(inList)})`, {
        method: 'PATCH',
        body: { status: 'closed', updated_at: nowIso },
        prefer: 'return=minimal',
      });
      closedCount += removed.length;
    }
  }

  // 4. Upsert events and remove stale events for these cities
  if (eventRows.length) {
    await db.upsert('events', eventRows, 'id');
  }
  let removedEvents = 0;
  for (const city of cities) {
    const currentEventIds = eventIdsByCity.get(city.id);
    const existingEvents = await db.request(
      `events?select=id&city_slug=eq.${encodeURIComponent(city.id)}`
    );
    const stale = (existingEvents || []).map((r) => r.id).filter((id) => !currentEventIds.has(id));
    if (stale.length) {
      const inList = stale.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(',');
      await db.request(`events?id=in.(${encodeURIComponent(inList)})`, {
        method: 'DELETE',
        prefer: 'return=minimal',
      });
      removedEvents += stale.length;
    }
  }

  // 5. Optionally seed latest live-occupancy reading if not already recorded at that timestamp
  let liveInserted = 0;
  if (liveApplies) {
    const existingLive = await db.request(
      `occupancy?select=id&venue_id=eq.${encodeURIComponent(liveRow.venue_id)}&kind=eq.live_counter&observed_at=eq.${encodeURIComponent(liveRow.observed_at)}&limit=1`
    );
    if (!existingLive || !existingLive.length) {
      await db.request('occupancy', {
        method: 'POST',
        body: liveRow,
        prefer: 'return=minimal',
      });
      liveInserted = 1;
    }
  }

  console.log(
    `[ingest] ok: ${cityRows.length} cities, ${venueRows.length} venues upserted (${closedCount} soft-closed), ${eventRows.length} events upserted (${removedEvents} stale removed), ${liveInserted} live counter row inserted`
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
