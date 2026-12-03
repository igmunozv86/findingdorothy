---
name: collect-sources
description: Governs FindingDorothy source ingestion, API order, rate limits, manual-only platforms, ToS-gated tiebreaker fetches, and the Hotel Chilli live-occupancy poller. Use when building, running, or modifying collectors in services/ingestion/ or reviewing source provenance rules.
---

# Collect sources

## Provenance and signal contract

- No number without a source. No source without a date (`retrieved_at`). Drop any record without `source_url`.
- Never invent a fact. An empty response logs `no recent data` and leaves existing venue data untouched.
- Allowed signal aspects (`infra/schema.sql`): `cleanliness`, `safety`, `crowd`, `facilities`, `staff`, `value`. `sentiment` is `-1` to `1`. Hours, price, and star ratings are not signals until they map to an aspect without guessing. Every signal carries its citation (`source_url` and `retrieved_at`).
- Search São Paulo and any Brazil city in both English and Portuguese, recording `query_language`.
- Code wins on city-file fields (`packages/cities/validate.js`): `instagram` is a string handle or `null` (not the `{handle, url}` object in `services/ingestion/sources.md`); hours use `00:00`–`23:59` (`00:00` as end means midnight; `24:00` is invalid); open-only hours are `["HH:MM"]` with `hours_verified: false`.

## Rate limit and transport rules

- Send one request at a time. Never parallelize Overpass.
- Wait 1 second between calls.
- Send a `User-Agent` (for example `FindingDorothy/phase0`).
- Cache repeated Overpass and Nominatim queries in memory by query text.
- Stop the run immediately on HTTP 429.

## Collector run order

Official APIs run before any tiebreaker page fetch:

1. **OpenStreetMap / Overpass** — `GET` Nominatim for the city bounding box (never hardcoded), then `POST` Overpass. No auth.
2. **Wikidata** — `wbsearchentities` then `wbgetentities` only after a Q-id is returned (never guessed). No auth.
3. **Yelp Fusion** — `YELP_API_KEY`, discovery filter `gaybars`, business details/reviews only after search returns an id.
4. **Foursquare Places** — `FOURSQUARE_API_KEY` + `X-Places-Api-Version: 2025-06-17`; tips only after search returns `fsq_place_id`.
5. **Google Places API (New)** — `GOOGLE_PLACES_API_KEY` with field mask. **Do not scrape Google Maps for Popular Times**; the Places API does not return it.
6. **Eventbrite** — `EVENTBRITE_TOKEN`. Public city search (`GET /v3/events/search/`) was shut down on 2019-12-12; do not call it. Without a partner feed, log `no recent data`.
7. **Reddit** — app-only OAuth (`REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `User-Agent: FindingDorothy/phase0`). Do not scrape `www.reddit.com`.
8. **Songkick** — `SONGKICK_API_KEY`, location search then metro calendar only after a `metro_area_id` is returned (never guessed).
9. **Ticketmaster Discovery** — `TICKETMASTER_API_KEY`, omit `countryCode`.
10. **Bandsintown** — `BANDSINTOWN_API_KEY`, artist events only. There is no city-calendar endpoint; do not invent or scrape one.
11. **GayCities, Travel Gay, and Misterb&b** — tiebreakers only, gated by `SOURCES_TOS_CHECK=1` (see below).

## ToS-gated tiebreakers (`SOURCES_TOS_CHECK=1`)

- GayCities, Travel Gay, and Misterb&b have no public API. They exist only as tiebreakers for "is this a gay venue?" when mainstream sources disagree.
- **Never fetch pages from GayCities, Travel Gay, or Misterb&b unless `SOURCES_TOS_CHECK=1`** after ToS review and permission.
- Even when enabled, keep the 1-second delay and 429 stop, require `source_url` and `retrieved_at` on every claim, and do not guess unconfirmed guide paths (only confirmed paths like Misterb&b's São Paulo guide).

## Manual-only sources and forums

- **Manual only (no automated requests, no login, no scraping):** Resident Advisor, Scruff, Grindr, TripAdvisor, Instagram, and Facebook.
  - For Instagram and Facebook, never log in and never scrape; only publicly visible info on a venue's own page may be read manually. Venue websites are read normally.
  - Store an Instagram handle only when the venue's own site or the city's official tourism page names it. Never store a guessed handle.
- **Forums (`NO_UNIVERSAL_API`):** do not crawl guessed forum lists. Reddit posts go through the Reddit OAuth API.

## Hotel Chilli live counter (`services/ingestion/poll-chilli.mjs`)

- Venue id is `sao-paulo-hotel-chilli` (do **not** write `sp-hotel-chilli`). `live_counter` on the venue is `https://hotelchilli.com.br/`.
- The live count is not in cached HTML. The page calls `GET https://hotelchilli.com.br/wp-admin/admin-ajax.php?action=atualizar_contador_chilli` (allowed by `robots.txt`). HTML `.chilli-card-counter` is a cached fallback used only when the JSON call fails without HTTP 429.
- **Gate:** the 5-minute loop starts only when `CHILLI_POLL=1` (do not enable until someone has reviewed the hotel's terms). `--dry-run` sends one request without looping or storing.
- One request at a time, then wait 5 minutes. HTTP 429 stops the loop and clears the venue's latest reading in `data/live-occupancy.json`.
- Writes latest reading per venue to `data/live-occupancy.json` and appends every reading to `data/live-occupancy.jsonl`. The headcount is never converted into sentiment.
