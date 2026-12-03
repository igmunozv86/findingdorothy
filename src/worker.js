// Cloudflare Worker API + static asset router for FindingDorothy.
// Routes /api/* to Supabase PostgREST + pure packages/forecast scoring;
// all other routes fall through to Cloudflare Static Assets (apps/web).

import cellsJson from '../data/forecast/cells.json' with { type: 'json' };
import weightsJson from '../data/forecast/weights.json' with { type: 'json' };
import { parseCells } from '../packages/forecast/assemble.js';
import { parseWeights } from '../packages/forecast/signals.js';
import { normalizeLiveReading, snapshotCity, summarizeCity } from '../packages/forecast/snapshot.js';
import { fetchWeather } from '../packages/forecast/weather.js';
import { FLAGS, STORED_CATEGORIES } from '../packages/cities/taxonomy.js';

const FORECAST_CELLS = parseCells(cellsJson);
const FORECAST_WEIGHTS = parseWeights(weightsJson);
const VALID_CHECKIN_LEVELS = new Set(['dead', 'ok', 'packed']);
const VALID_TRACK_EVENTS = new Set(['venue_click', 'forecast_view', 'city_search']);
const SLUG_RE = /^[a-z0-9-]+$/;

function normalizeSupabaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');
}

function supabaseHeaders(key, extra = {}) {
  const clean = String(key || '').trim();
  const headers = {
    apikey: clean,
    Accept: 'application/json',
    ...extra,
  };
  if (clean && !clean.startsWith('sb_')) {
    headers.Authorization = `Bearer ${clean}`;
  }
  return headers;
}

async function sbFetch(env, path, { method = 'GET', body, prefer, useServiceRole = false } = {}) {
  const base = normalizeSupabaseUrl(env.SUPABASE_URL);
  const key = useServiceRole ? env.SUPABASE_SERVICE_ROLE_KEY : (env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY);
  if (!base || !key) {
    const err = new Error('Supabase credentials not configured on Worker');
    err.status = 503;
    throw err;
  }
  const extra = {};
  if (body !== undefined) extra['Content-Type'] = 'application/json';
  if (prefer) extra.Prefer = prefer;

  const response = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: supabaseHeaders(key, extra),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const err = new Error(`Supabase ${method} ${path} failed (${response.status}): ${detail.slice(0, 240)}`);
    err.status = response.status === 400 || response.status === 409 ? 400 : 502;
    throw err;
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function jsonResponse(payload, { status = 200, cacheControl = 'no-store' } = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function buildLiveMap(rows, nowMs) {
  const map = new Map();
  for (const row of rows || []) {
    const fresh = normalizeLiveReading(row, nowMs);
    if (fresh) map.set(fresh.venueId, fresh);
  }
  return map;
}

async function fetchWeatherSafe(cityRow) {
  if (!Number.isFinite(cityRow.lat) || !Number.isFinite(cityRow.lon) || !cityRow.tz) return null;
  try {
    return await Promise.race([
      fetchWeather(cityRow.lat, cityRow.lon, cityRow.tz),
      new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
  } catch {
    return null;
  }
}

async function handleHealth(env) {
  const configured = Boolean(normalizeSupabaseUrl(env.SUPABASE_URL) && (env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE_KEY));
  if (!configured) {
    return jsonResponse({ ok: true, db: 'unconfigured', timestamp: new Date().toISOString() });
  }
  try {
    const rows = await sbFetch(env, 'cities?select=slug&limit=1');
    return jsonResponse({
      ok: true,
      db: 'connected',
      sample_city: rows?.[0]?.slug || null,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      db: 'error',
      error: err.message,
      timestamp: new Date().toISOString(),
    }, { status: 503 });
  }
}

function handleConfig(env) {
  const supabaseUrl = normalizeSupabaseUrl(env.SUPABASE_URL);
  const supabaseAnonKey = String(env.SUPABASE_ANON_KEY || '').trim();
  const googleClientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  return jsonResponse({
    supabaseUrl,
    supabaseAnonKey,
    googleClientId,
    apiMode: Boolean(supabaseUrl && supabaseAnonKey),
  }, { cacheControl: 'public, max-age=60, s-maxage=300' });
}

async function handleCities(env, url) {
  const includeVenues = url.searchParams.get('include') === 'venues';
  const [cities, venues, events, liveRows] = await Promise.all([
    sbFetch(env, 'cities?select=*&status=eq.live&order=slug.asc'),
    sbFetch(env, 'venues?select=*&status=eq.operating'),
    sbFetch(env, 'events?select=*&order=start_date.asc'),
    sbFetch(env, 'latest_live_occupancy?select=*').catch(() => []),
  ]);

  const nowDate = new Date();
  const liveMap = buildLiveMap(liveRows, nowDate.getTime());
  const venuesByCity = new Map();
  for (const venue of venues || []) {
    if (!venuesByCity.has(venue.city_slug)) venuesByCity.set(venue.city_slug, []);
    venuesByCity.get(venue.city_slug).push(venue);
  }
  const eventsByCity = new Map();
  for (const event of events || []) {
    if (!eventsByCity.has(event.city_slug)) eventsByCity.set(event.city_slug, []);
    eventsByCity.get(event.city_slug).push(event);
  }

  const list = (cities || []).map((city) => {
    const cityVenues = venuesByCity.get(city.slug) || [];
    const cityEvents = eventsByCity.get(city.slug) || [];
    const opts = { nowDate, liveMap, cells: FORECAST_CELLS, weights: FORECAST_WEIGHTS };
    return includeVenues
      ? snapshotCity(city, cityVenues, cityEvents, opts)
      : summarizeCity(city, cityVenues, cityEvents, opts);
  });

  list.sort((a, b) => b.score - a.score || b.best - a.best);
  const defaultCity = list.some((c) => c.id === 'san-francisco') ? 'san-francisco' : (list[0]?.id || null);

  return jsonResponse(
    { defaultCity, count: list.length, cities: list },
    { cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' }
  );
}

async function handleCityBySlug(env, slug) {
  if (!SLUG_RE.test(slug)) {
    return jsonResponse({ error: 'Invalid city slug' }, { status: 400 });
  }
  const [cityRows, venueRows, eventRows, liveRows] = await Promise.all([
    sbFetch(env, `cities?select=*&slug=eq.${encodeURIComponent(slug)}&limit=1`),
    sbFetch(env, `venues?select=*&city_slug=eq.${encodeURIComponent(slug)}&status=eq.operating&order=name.asc`),
    sbFetch(env, `events?select=*&city_slug=eq.${encodeURIComponent(slug)}&order=start_date.asc`),
    sbFetch(env, 'latest_live_occupancy?select=*').catch(() => []),
  ]);

  const cityRow = cityRows?.[0];
  if (!cityRow) {
    return jsonResponse({ error: 'City not found' }, { status: 404 });
  }

  const nowDate = new Date();
  const liveMap = buildLiveMap(liveRows, nowDate.getTime());
  const weather = await fetchWeatherSafe(cityRow);
  const payload = snapshotCity(cityRow, venueRows || [], eventRows || [], {
    nowDate,
    weather,
    liveMap,
    cells: FORECAST_CELLS,
    weights: FORECAST_WEIGHTS,
  });

  return jsonResponse(payload, {
    cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  });
}

async function handleVenues(env, url) {
  const city = url.searchParams.get('city');
  const category = url.searchParams.get('category');
  const filters = ['select=*', 'status=eq.operating', 'order=city_slug.asc,name.asc'];

  if (city) {
    if (!SLUG_RE.test(city)) return jsonResponse({ error: 'Invalid city filter' }, { status: 400 });
    filters.push(`city_slug=eq.${encodeURIComponent(city)}`);
  }
  if (category) {
    if (!STORED_CATEGORIES.includes(category)) {
      return jsonResponse({ error: `Invalid category. Must be one of: ${STORED_CATEGORIES.join(', ')}` }, { status: 400 });
    }
    filters.push(`category=eq.${encodeURIComponent(category)}`);
  }

  const venues = await sbFetch(env, `venues?${filters.join('&')}`);
  return jsonResponse(
    { count: (venues || []).length, venues: venues || [] },
    { cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' }
  );
}

async function handleEvents(env, url) {
  const city = url.searchParams.get('city');
  const eventFilters = ['select=*', 'order=start_date.asc,name.asc'];
  if (city) {
    if (!SLUG_RE.test(city)) return jsonResponse({ error: 'Invalid city filter' }, { status: 400 });
    eventFilters.push(`city_slug=eq.${encodeURIComponent(city)}`);
  }

  const [eventRows, cityRows] = await Promise.all([
    sbFetch(env, `events?${eventFilters.join('&')}`),
    sbFetch(env, 'cities?select=slug,name,country,region,tz'),
  ]);

  const cityMap = new Map((cityRows || []).map((c) => [c.slug, c]));
  const events = (eventRows || []).map((ev) => {
    const c = cityMap.get(ev.city_slug);
    return {
      id: ev.id,
      city_id: ev.city_slug,
      city: c ? c.name : ev.city_slug,
      country: c ? c.country : '',
      region: c ? c.region : '',
      flag: c ? (FLAGS[c.country] || '') : '',
      name: ev.name,
      type: ev.type,
      start: ev.start_date,
      end: ev.end_date,
      source: ev.source_url,
    };
  });

  return jsonResponse(
    { count: events.length, events },
    { cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=1800' }
  );
}

async function handleCheckin(env, request) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    return jsonResponse({ error: 'Check-in storage not configured' }, { status: 503 });
  }
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 1024) {
    return jsonResponse({ error: 'Payload too large' }, { status: 413 });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const venueId = typeof body?.venue_id === 'string' ? body.venue_id.trim() : '';
  const level = typeof body?.level === 'string' ? body.level.trim().toLowerCase() : '';
  if (!venueId || !SLUG_RE.test(venueId) || venueId.length > 120) {
    return jsonResponse({ error: 'Invalid venue_id' }, { status: 400 });
  }
  if (!VALID_CHECKIN_LEVELS.has(level)) {
    return jsonResponse({ error: 'level must be dead, ok, or packed' }, { status: 400 });
  }

  const observedAt = new Date().toISOString();
  await sbFetch(env, 'occupancy', {
    method: 'POST',
    useServiceRole: true,
    prefer: 'return=minimal',
    body: {
      venue_id: venueId,
      kind: 'checkin',
      count: null,
      reported_busyness: level,
      source_url: null,
      observed_at: observedAt,
    },
  });

  return jsonResponse({ ok: true, venue_id: venueId, level, observed_at: observedAt }, { status: 201 });
}

async function handleTrack(env, request) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    return jsonResponse({ ok: false, error: 'Analytics storage not configured' }, { status: 503 });
  }
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 512) {
    return jsonResponse({ error: 'Payload too large' }, { status: 413 });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const eventType = typeof body?.event_type === 'string' ? body.event_type.trim() : '';
  if (!VALID_TRACK_EVENTS.has(eventType)) {
    return jsonResponse({ error: 'event_type must be venue_click, forecast_view, or city_search' }, { status: 400 });
  }
  const citySlug = typeof body?.city_slug === 'string' && SLUG_RE.test(body.city_slug.trim())
    ? body.city_slug.trim().slice(0, 80)
    : null;
  const venueId = typeof body?.venue_id === 'string' && SLUG_RE.test(body.venue_id.trim())
    ? body.venue_id.trim().slice(0, 120)
    : null;

  const safeMeta = {};
  if (body?.meta && typeof body.meta === 'object' && !Array.isArray(body.meta)) {
    for (const key of ['group', 'when']) {
      const val = body.meta[key];
      if (typeof val === 'string' && val.length <= 32) safeMeta[key] = val;
    }
  }

  await sbFetch(env, 'behavior_events', {
    method: 'POST',
    useServiceRole: true,
    prefer: 'return=minimal',
    body: {
      event_type: eventType,
      city_slug: citySlug,
      venue_id: venueId,
      meta: safeMeta,
    },
  });

  return jsonResponse({ ok: true }, { status: 202 });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not found', { status: 404 });
    }

    try {
      const path = url.pathname.replace(/\/+$/, '');
      if (request.method === 'GET' && path === '/api/health') {
        return await handleHealth(env);
      }
      if (request.method === 'GET' && path === '/api/config') {
        return handleConfig(env);
      }
      if (request.method === 'GET' && path === '/api/cities') {
        return await handleCities(env, url);
      }
      if (request.method === 'GET' && path.startsWith('/api/cities/')) {
        const slug = decodeURIComponent(path.slice('/api/cities/'.length));
        if (slug && !slug.includes('/')) {
          return await handleCityBySlug(env, slug);
        }
      }
      if (request.method === 'GET' && path === '/api/venues') {
        return await handleVenues(env, url);
      }
      if (request.method === 'GET' && path === '/api/events') {
        return await handleEvents(env, url);
      }
      if (request.method === 'POST' && path === '/api/checkins') {
        return await handleCheckin(env, request);
      }
      if (request.method === 'POST' && path === '/api/track') {
        return await handleTrack(env, request);
      }

      return jsonResponse({ error: 'Not found' }, { status: 404 });
    } catch (err) {
      const status = Number.isInteger(err.status) ? err.status : 500;
      console.error(JSON.stringify({ route: url.pathname, status, error: err.message }));
      return jsonResponse({ error: status >= 500 ? 'Upstream data unavailable' : err.message }, { status });
    }
  },
};
