import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';

const SAMPLE_CITY = {
  slug: 'san-francisco',
  name: 'San Francisco',
  country: 'USA',
  region: 'North America',
  gayborhood: 'The Castro',
  lat: 37.7749,
  lon: -122.4194,
  tz: 'America/Los_Angeles',
  status: 'live',
  airports: ['SFO', 'OAK', 'SJC'],
  last_updated: '2026-12-01',
};

const SAMPLE_VENUE = {
  id: 'san-francisco-beaux',
  city_slug: 'san-francisco',
  name: 'Beaux',
  category: 'club',
  neighborhood: 'The Castro',
  address: '2344 Market St, San Francisco, CA',
  lat: 37.7634,
  lon: -122.4342,
  hours: { fri: ['15:00', '02:00'], sat: ['12:00', '02:00'], sun: ['12:00', '02:00'] },
  hours_verified: true,
  review_features: ['Packed weekend dance floor', 'Drag brunch on Sundays'],
  instagram: 'beauxsf',
  events_url: null,
  live_counter_url: null,
  sources: [{ tier: 3, url: 'https://beauxsf.com/', retrieved_at: '2026-12-01' }],
  status: 'operating',
};

const SAMPLE_EVENT = {
  id: 'san-francisco:2026-06-27:san-francisco-pride',
  city_slug: 'san-francisco',
  name: 'San Francisco Pride',
  type: 'pride',
  start_date: '2026-06-27',
  end_date: '2026-06-28',
  source_url: 'https://sfpride.org/',
};

function withMockFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.fetch = original;
  });
}

function makeEnv(extra = {}) {
  return {
    SUPABASE_URL: 'https://example.supabase.co/rest/v1',
    SUPABASE_ANON_KEY: 'sb_publishable_testkey',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_testkey',
    GOOGLE_CLIENT_ID: '',
    ASSETS: {
      fetch: async () => new Response('<html>static asset</html>', { status: 200 }),
    },
    ...extra,
  };
}

test('non-API routes fall through to ASSETS binding', async () => {
  const res = await worker.fetch(new Request('https://findingdorothy.app/'), makeEnv(), {});
  assert.equal(res.status, 200);
  assert.match(await res.text(), /static asset/);
});

test('GET /api/config returns only public config and never leaks service role key', async () => {
  const res = await worker.fetch(new Request('https://findingdorothy.app/api/config'), makeEnv(), {});
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.supabaseUrl, 'https://example.supabase.co');
  assert.equal(body.supabaseAnonKey, 'sb_publishable_testkey');
  assert.equal(body.apiMode, true);
  assert.equal('SUPABASE_SERVICE_ROLE_KEY' in body, false);
  assert.equal(JSON.stringify(body).includes('sb_secret'), false);
});

test('GET /api/health reports connected when Supabase responds', async () => {
  await withMockFetch(async (url, init) => {
    assert.match(String(url), /^https:\/\/example\.supabase\.co\/rest\/v1\/cities\?/);
    assert.equal(init.headers.apikey, 'sb_publishable_testkey');
    assert.equal('Authorization' in init.headers, false);
    return new Response(JSON.stringify([{ slug: 'san-francisco' }]), { status: 200 });
  }, async () => {
    const res = await worker.fetch(new Request('https://findingdorothy.app/api/health'), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.db, 'connected');
    assert.equal(body.sample_city, 'san-francisco');
  });
});

test('GET /api/cities returns live cities with IATA codes and counts', async () => {
  await withMockFetch(async (url) => {
    const u = String(url);
    if (u.includes('/cities?')) return new Response(JSON.stringify([SAMPLE_CITY]), { status: 200 });
    if (u.includes('/venues?')) return new Response(JSON.stringify([SAMPLE_VENUE]), { status: 200 });
    if (u.includes('/events?')) return new Response(JSON.stringify([SAMPLE_EVENT]), { status: 200 });
    if (u.includes('/latest_live_occupancy')) return new Response(JSON.stringify([]), { status: 200 });
    return new Response('[]', { status: 200 });
  }, async () => {
    const res = await worker.fetch(new Request('https://findingdorothy.app/api/cities'), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.count, 1);
    assert.equal(body.defaultCity, 'san-francisco');
    assert.equal(body.cities[0].airport, 'SFO');
    assert.deepEqual(body.cities[0].airports, ['SFO', 'OAK', 'SJC']);
    assert.equal(body.cities[0].venue_count, 1);
    assert.equal(body.cities[0].events.length, 1);
  });
});

test('GET /api/cities/:slug computes 24-hour curve and open arrays via packages/forecast', async () => {
  await withMockFetch(async (url) => {
    const u = String(url);
    if (u.includes('open-meteo.com')) return new Response('unavailable', { status: 503 });
    if (u.includes('/cities?')) return new Response(JSON.stringify([SAMPLE_CITY]), { status: 200 });
    if (u.includes('/venues?')) return new Response(JSON.stringify([SAMPLE_VENUE]), { status: 200 });
    if (u.includes('/events?')) return new Response(JSON.stringify([SAMPLE_EVENT]), { status: 200 });
    if (u.includes('/latest_live_occupancy')) return new Response(JSON.stringify([]), { status: 200 });
    return new Response('[]', { status: 200 });
  }, async () => {
    const res = await worker.fetch(new Request('https://findingdorothy.app/api/cities/san-francisco'), makeEnv(), {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'san-francisco');
    assert.equal(body.tz, 'America/Los_Angeles');
    assert.equal(body.venues.length, 1);
    assert.equal(body.venues[0].curve.length, 24);
    assert.equal(body.venues[0].open.length, 24);
    assert.equal(body.venues[0].week.length, 7);
    assert.equal(body.venues[0].verified, true);
  });
});

test('GET /api/cities/:slug returns 404 for unknown city', async () => {
  await withMockFetch(async () => new Response('[]', { status: 200 }), async () => {
    const res = await worker.fetch(new Request('https://findingdorothy.app/api/cities/atlantis'), makeEnv(), {});
    assert.equal(res.status, 404);
  });
});

test('GET /api/venues validates category filter', async () => {
  const bad = await worker.fetch(new Request('https://findingdorothy.app/api/venues?category=invalid'), makeEnv(), {});
  assert.equal(bad.status, 400);

  await withMockFetch(async (url) => {
    assert.match(String(url), /category=eq\.club/);
    return new Response(JSON.stringify([SAMPLE_VENUE]), { status: 200 });
  }, async () => {
    const ok = await worker.fetch(new Request('https://findingdorothy.app/api/venues?city=san-francisco&category=club'), makeEnv(), {});
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.count, 1);
  });
});

test('POST /api/checkins validates input and writes anonymous occupancy row with service role', async () => {
  const bad = await worker.fetch(
    new Request('https://findingdorothy.app/api/checkins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: 'san-francisco-beaux', level: 'crazy' }),
    }),
    makeEnv(),
    {}
  );
  assert.equal(bad.status, 400);

  let posted = null;
  await withMockFetch(async (url, init) => {
    assert.match(String(url), /\/rest\/v1\/occupancy$/);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.apikey, 'sb_secret_testkey');
    posted = JSON.parse(init.body);
    return new Response('', { status: 201 });
  }, async () => {
    const ok = await worker.fetch(
      new Request('https://findingdorothy.app/api/checkins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: 'san-francisco-beaux', level: 'packed' }),
      }),
      makeEnv(),
      {}
    );
    assert.equal(ok.status, 201);
    assert.equal(posted.venue_id, 'san-francisco-beaux');
    assert.equal(posted.kind, 'checkin');
    assert.equal(posted.reported_busyness, 'packed');
  });
});

test('POST /api/track accepts allowlisted zero-PII events and rejects unknown types', async () => {
  const bad = await worker.fetch(
    new Request('https://findingdorothy.app/api/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: 'page_view', city_slug: 'san-francisco' }),
    }),
    makeEnv(),
    {}
  );
  assert.equal(bad.status, 400);

  let posted = null;
  await withMockFetch(async (url, init) => {
    assert.match(String(url), /\/rest\/v1\/behavior_events$/);
    assert.equal(init.method, 'POST');
    posted = JSON.parse(init.body);
    return new Response('', { status: 201 });
  }, async () => {
    const ok = await worker.fetch(
      new Request('https://findingdorothy.app/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_type: 'forecast_view',
          city_slug: 'san-francisco',
          meta: { group: 'brunch', when: 'weekend', pii: 'dropped' },
        }),
      }),
      makeEnv(),
      {}
    );
    assert.equal(ok.status, 202);
    assert.equal(posted.event_type, 'forecast_view');
    assert.equal(posted.city_slug, 'san-francisco');
    assert.deepEqual(posted.meta, { group: 'brunch', when: 'weekend' });
  });
});
