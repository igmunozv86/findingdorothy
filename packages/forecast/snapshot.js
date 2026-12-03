// Pure city & venue forecast snapshot builder shared by the Cloudflare Worker API.
// Produces the exact payload contract expected by the web client:
// tz, 24-value curve, 24-bool open, weekend peak, 7-day week array, and fresh live counter.
// No filesystem I/O; no LLM in the scoring path.

import { zonedNow } from './open.js';
import { assembleForecast, dayScore } from './assemble.js';
import { freshOccupancy } from './live.js';
import { FLAGS, groupForCategory } from '../cities/taxonomy.js';
import { AIRPORT_CODES } from '../cities/airports.js';

const WEEK = [1, 2, 3, 4, 5, 6, 0];
const NIGHT_HOURS = [18, 19, 20, 21, 22, 23, 0, 1, 2];
const BRUNCH_HOURS = [10, 11, 12, 13, 14, 15, 16];

function tempLabel(tempC) {
  if (!Number.isFinite(tempC)) return '';
  const c = Math.round(tempC);
  const f = Math.round((tempC * 9) / 5 + 32);
  return `${c}°C / ${f}°F`;
}

function calendarOffset(timeZone, days, nowDate) {
  const key = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowDate);
  const [year, month, day] = key.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days, 12));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(utc);
}

export function weekendLabel(weekday, timeZone, nowDate = new Date()) {
  let friday = 5 - weekday;
  if (weekday === 6) friday = -1;
  if (weekday === 0) friday = 5;
  return `${calendarOffset(timeZone, friday, nowDate)} – ${calendarOffset(timeZone, friday + 1, nowDate)}`;
}

function forecastAt({ venue, city, dow, hour, baseNow, weather, liveCount, cells, weights }) {
  return assembleForecast(venue, {
    weekday: dow,
    hour,
    minute: 0,
    minutes: hour * 60,
    dateLabel: baseNow.dateLabel,
    timeLabel: baseNow.timeLabel,
  }, {
    weather: weather || null,
    liveCount: liveCount || null,
    eventsFile: null,
    eventTonight: false,
    cells,
    weights,
  });
}

function windowPeak({ venue, city, dow, hours, fallbackHour, baseNow, weather, liveCount, cells, weights }) {
  let best = null;
  for (const hour of hours) {
    const forecast = forecastAt({ venue, city, dow, hour, baseNow, weather, liveCount, cells, weights });
    if (!forecast.status.open) continue;
    if (!best || forecast.percent >= best.percent) best = { percent: forecast.percent, hour };
  }
  return best || { percent: 0, hour: fallbackHour };
}

export function normalizeLiveReading(row, nowMs) {
  if (!row) return null;
  return freshOccupancy({
    kind: 'live-occupancy',
    venue_id: row.venue_id,
    count: row.count,
    source_url: row.source_url,
    retrieved_at: row.observed_at || row.retrieved_at,
  }, nowMs);
}

export function snapshotVenue(venue, city, { nowDate = new Date(), weather = null, liveMap = new Map(), cells, weights }) {
  const baseNow = zonedNow(nowDate, city.tz);
  const group = groupForCategory(venue.category);
  const liveCounterUrl = venue.live_counter_url ?? venue.live_counter ?? null;
  const reading = liveCounterUrl ? liveMap.get(venue.id) || null : null;

  const curve = [];
  const open = [];
  let confidence = 'low';
  for (let hour = 0; hour < 24; hour += 1) {
    const forecast = forecastAt({
      venue,
      city,
      dow: baseNow.weekday,
      hour,
      baseNow,
      weather,
      liveCount: reading,
      cells,
      weights,
    });
    curve.push(forecast.percent);
    open.push(Boolean(forecast.status.open));
    if (hour === baseNow.hour) confidence = forecast.confidence;
  }

  let peak = open.findIndex(Boolean);
  if (peak < 0) peak = curve.indexOf(Math.max(...curve));
  for (let hour = 0; hour < 24; hour += 1) {
    if (open[hour] && curve[hour] >= curve[peak]) peak = hour;
  }

  let weekend;
  if (venue.category === 'brunch') {
    const sat = windowPeak({ venue, city, dow: 6, hours: BRUNCH_HOURS, fallbackHour: 12, baseNow, weather, liveCount: reading, cells, weights });
    const sun = windowPeak({ venue, city, dow: 0, hours: BRUNCH_HOURS, fallbackHour: 12, baseNow, weather, liveCount: reading, cells, weights });
    weekend = sat.percent >= sun.percent ? { ...sat, day: 'Sat' } : { ...sun, day: 'Sun' };
  } else {
    const fri = windowPeak({ venue, city, dow: 5, hours: NIGHT_HOURS, fallbackHour: 21, baseNow, weather, liveCount: reading, cells, weights });
    const sat = windowPeak({ venue, city, dow: 6, hours: NIGHT_HOURS, fallbackHour: 21, baseNow, weather, liveCount: reading, cells, weights });
    weekend = fri.percent >= sat.percent ? { ...fri, day: 'Fri' } : { ...sat, day: 'Sat' };
  }

  return {
    id: venue.id,
    name: venue.name,
    cat: group.name,
    category: venue.category,
    area: venue.neighborhood || '',
    vibes: [group.id],
    conf: confidence,
    unsure: venue.hours == null || venue.hours === 'no recent data',
    verified: Boolean(venue.hours_verified),
    peak,
    curve,
    open,
    weekend,
    week: WEEK.map((dow) => dayScore(venue, dow, cells)),
    live: reading ? { count: reading.count, at: reading.retrievedAt } : null,
    addr: venue.address || '',
    features: Array.isArray(venue.review_features) ? venue.review_features : [],
    event: null,
    eventUrl: venue.events_url || null,
    hours: venue.hours == null ? 'no recent data' : venue.hours,
    sourcesCount: Array.isArray(venue.sources) ? venue.sources.length : 0,
    lat: typeof venue.lat === 'number' ? venue.lat : null,
    lon: typeof venue.lon === 'number' ? venue.lon : null,
    instagram: venue.instagram ?? null,
  };
}

export function snapshotCity(cityRow, venueRows, eventRows, { nowDate = new Date(), weather = null, liveMap = new Map(), cells, weights }) {
  const slug = cityRow.slug || cityRow.id;
  const now = zonedNow(nowDate, cityRow.tz);
  const airports = Array.isArray(cityRow.airports) && cityRow.airports.length
    ? cityRow.airports
    : (AIRPORT_CODES[slug] || []);
  const venues = venueRows.map((venue) => snapshotVenue(venue, cityRow, { nowDate, weather, liveMap, cells, weights }));
  const openNow = venues.filter((venue) => venue.open[now.hour]);
  const best = openNow.reduce((max, venue) => Math.max(max, venue.curve[now.hour]), 0);
  const score = openNow.reduce((sum, venue) => sum + venue.curve[now.hour], 0);
  const verified = venueRows.filter((venue) => venue.hours_verified === true).length;

  return {
    id: slug,
    slug,
    name: cityRow.name,
    country: cityRow.country,
    region: cityRow.region,
    airport: airports[0] || '',
    airports,
    gayborhood: cityRow.gayborhood || '',
    lat: cityRow.lat,
    lon: cityRow.lon,
    tz: cityRow.tz,
    flag: FLAGS[cityRow.country] || '',
    weekday: now.weekday,
    hour: now.hour,
    weekend: weekendLabel(now.weekday, cityRow.tz, nowDate),
    best,
    score,
    venue_count: venues.length,
    open_now: openNow.length,
    verified_pct: venues.length ? Math.round((verified / venues.length) * 1000) / 10 : 0,
    weather: {
      temp: weather ? tempLabel(weather.tempC) : '',
      rain: Boolean(weather?.rainLikely),
      raining: Boolean(weather?.raining),
      snowing: Boolean(weather?.snowing),
    },
    events: (eventRows || []).map((event) => ({
      id: event.id,
      name: event.name,
      type: event.type,
      start: event.start_date || event.start,
      end: event.end_date || event.end,
      source: event.source_url || event.source,
    })),
    venues,
  };
}

export function summarizeCity(cityRow, venueRows, eventRows, { nowDate = new Date(), liveMap = new Map(), cells, weights }) {
  const full = snapshotCity(cityRow, venueRows, eventRows, { nowDate, weather: null, liveMap, cells, weights });
  const { venues, ...summary } = full;
  return summary;
}
