---
name: research-city
description: Researches one FindingDorothy city into staging JSON. Use when verifying gay bars, clubs, saunas, bathhouses, cruise bars, or sex clubs, writing data/staging/cities or data/staging/reports, checking venue hours, pride dates, or a city research report. Drops anything that cannot be confirmed in two source tiers.
---

# Research one city

Verify. A thin file beats a fabricated one. Drop any venue whose name and street address are not confirmed in two independent tiers.

`services/ingestion/select-venues.md` is an older note. Where it disagrees with this skill or with `packages/cities/validate.js`, this skill and the validator win. Open-only hours are a real state.

## Files

Write only:

- `data/staging/cities/<slug>.json`
- `data/staging/reports/<slug>.json`

Read the live file at `data/cities/<slug>.json` when it exists, and keep those venues unless a source shows one has closed. Staging is a new file, not a copy of production. The inbox is empty when no city is in flight.

## Sources

Every venue needs at least two sources, each `{tier, url, retrieved_at}`:

| Tier | What it is |
|---|---|
| 0 | OpenStreetMap / Overpass. Addresses and coordinates. |
| 1 | Wikidata. Stable facts. |
| 2 | A keyed API, only when a key exists. |
| 3 | The venue's own website, own Instagram, or own Facebook page. |

A Facebook page counts only when it is the venue's own page. Tier 4 is Nacho's QA and is not a source. `retrieved_at` is the day you fetched it, `YYYY-MM-DD`.

Search the venue name in English and in the city's language. São Paulo and any Brazil city use Portuguese. Madrid uses Spanish. Log the queries you actually ran in the report.

Read in this order: the venue's own website, then its own Instagram, then the city's official tourism page, then another page that is clearly about that venue. Hours come from the first two, or from the venue's own Facebook page. Tourism pages and guides can support an address. They do not verify hours.

The venue's own website is the first hours source. Fetch it and extract open and close times. Instagram and Facebook are manual: never log in, never scrape, use only what is publicly visible. That restriction does not apply to venue websites. When hours are verified, the tier-3 page is in `sources`.

Drop a venue when two of those pages disagree on the address, or when a page says it has closed. Guides can place a venue. They cannot verify hours.

## What to look for

Run a separate discovery pass for each stored category. Do not stop after the first official sites.

| Stored `category` | Page name | Look for |
|---|---|---|
| `brunch` | Drag Brunch | Recurring drag brunch venues |
| `bar` | Dance and drinks | Neighborhood bars |
| `club` | Dance and drinks | Saturday dance clubs. A disco or Saturday club may be stored as `bar` when that is the honest type. |
| `sauna` | Saunas | Gay saunas and bathhouses. A city with verifiable bathhouses includes them. |
| `cruise` | Cruisy | Cruise bars |
| `sex` | Cruisy | Sex clubs. A backroom stays in `review_features`. |

Page names are Drag Brunch, Dance and drinks, Saunas, Cruisy, and Events. Events is the dated-events chip, shown only when the city has an event today or over the coming Friday–Sunday. Do not add Leather bars, Late-night clubs, Drag & cabaret, Drinks and Dance, Fun Fun, or any other taxonomy.

Aim for 6–8 venues covering Dance and drinks, Saunas, and Cruisy where they are really part of the scene. Fewer than 5 venues fails validation and must not merge. The review flag for a thin mix is dance (`bar`+`club`) under 4, saunas under 2, or cruisy (`cruise`+`sex`) under 2. That flag is a warning. Do not invent a venue to clear the floor or the flag. If a category has nothing verifiable, the report says so with the queries and the pages.

## Venue fields

- `id`: `<slug>-<name-slug>`, unique, and it starts with the slug.
- `neighborhood`: the name on the venue's own page. If that page names none, the Nominatim suburb for the address. Required.
- `address`: one street address confirmed as above. Required.
- `lat`, `lon`: numbers from a geocoder for that street address, one request at a time, with a User-Agent. If the hit is another town, search again with the postal code. Never type a latitude or longitude by hand. If you are not confident, both are null.
- `review_features`: 2–4 short factual phrases from the page that justified the venue.
- `instagram`: handle or null.
- `events_url`: the venue's own events or what's-on page, or omit it. Do not invent a calendar.
- `live_counter`: null, or the venue's own page when that page publishes a live headcount. Hotel Chilli in São Paulo is `https://hotelchilli.com.br/`. Do not invent a counter.
- No phone number, and no unknown field.

## Hours

Three states.

1. **Full open and close, tier 3.** The venue's own website, own Instagram, or own Facebook states a full open and a full close. Set `hours` to `"24h"` or `{tue: ["21:00","04:00"]}` in `HH:MM`, and `hours_verified` to true. The tier-3 page is in `sources`. `"24h"` is verified or it is invalid.
2. **Open time only.** An open time is published and there is no trustworthy close. Store `["HH:MM"]` for each open day and keep `hours_verified` false. Never invent a close. When sources disagree on the close, output open-only. Never pick one directory listing over another.
3. **`"no recent data"`.** Only after the three-source exhaustion in the backfill skill: the venue's own site (homepage, contact, visit, and hours pages), public Instagram or Facebook, and the Google listing. If any open time is published, it is not `"no recent data"`.

Open time is when the doors unlock. A published show, DJ set, or drag start is not hours unless the source says doors or open at that time.

Day ranges are expanded. Tuesday–Saturday is `tue` through `sat`. Day keys are `sun`, `mon`, `tue`, `wed`, `thu`, `fri`, `sat`. `00:00` as an end means midnight. An end earlier than the start crosses midnight. A window that starts at `00:00` is stored as written.

Open-only hours never produce a "Closes at" line. `"no recent data"` stays "Hours not confirmed".

## Events

`events` is an array on the city. v1 entries are prides only: `{name, type: "pride", start, end, source}`. Dates come from the organizer's published page, and `source` is that page. Use the full published range. One published date sets `start` and `end` to that date. Never infer a range from a headline day or from last year. Do not invent circuit, leather, or festival dates. An empty array is honest. `end` is on or after `start`.

## Meta

`slug` matches the filename. Also `name`, `country`, `region` (exact string from the table), `gayborhood` (string or null), city `lat` and `lon` (numbers), `status` (`seeded` for a new city, `live` only when it already is), `last_updated` (`YYYY-MM-DD`), `tz` (IANA, from the table). City keys are only `meta`, `venues`, `events`.

## Category audit and anchors

The report is:

```json
{
  "slug": "london",
  "retrieved_at": "YYYY-MM-DD",
  "categories": [
    {
      "category": "sauna",
      "queries": ["gay sauna London", "bathhouse London"],
      "sources_checked": ["https://example.com/"],
      "candidates": [
        { "name": "Pleasuredrome", "kept": true, "reason": "name and address confirmed in two tiers" }
      ]
    }
  ],
  "anchors": [
    { "name": "Pleasuredrome", "decision": "included", "reason": "named by the venue's own site", "source": "https://example.com/" }
  ]
}
```

One audit object for each of `brunch`, `bar`, `club`, `sauna`, `cruise`, and `sex`. The example shows the shape of one object; the file needs all six. Each has at least one query and one http(s) page in `sources_checked`. Candidates may be empty. A kept candidate's `name` matches a venue in the city file. "I searched and found nothing" is the queries plus the pages, not a sentence.

Anchors are the 2 or 3 venues a local guide would list first. `decision` is `included` (and the venue is in the file) or `ruled_out` with a reason and a `source` url (closed, unverifiable, out of scope). An anchor check does not waive the two-source rule. No unknown report fields.

## Check your file

`node scripts/select-venues.mjs <slug>.json`

Fix every error. Warnings to read, not to paper over:

- name and address confirmed in only one tier
- thin mix: dance under 4, sauna under 2, or cruisy under 2
- under half the venues have `hours_verified: true` — that one means the hours backfill, before merge

Exactly half verified is not under the line. Two sources of the same tier pass the schema and still raise the single-tier warning.

You do not merge. The parent runs `node scripts/merge-cities.mjs` and, only when asked to publish, `node scripts/build-web.mjs`.

## Learning loop

When Nacho spots a mistake, add the correction to this skill, then re-run that city's worker. Do not patch the venue by hand.

QA 2026-10-06 — Rome had zero saunas. A published city that has verifiable bathhouses must include them. Do not stop at bars and clubs. For Rome, verify and keep only saunas whose name and address are confirmed in two tiers. Check Apollion Sauna (Via Mecenate 59/A), Adam Sauna (Via Pontremoli 28), and Europa Multiclub. Drop any that fail. Keep the venues already in the live file. Stored category for a bathhouse is `sauna`.

QA 2026-10-06 — Steamworks Berkeley belongs in `san-francisco.json`. Nacho goes there regularly: it is open, and an earlier closure claim was wrong. Tier 4 is not a source. Still confirm the name and address in two tiers, and take hours from the venue's own site. Do not drop it for that old closure claim. Keep the other San Francisco venues.

QA 2026-10-06 — Berlin lists only Boiler Berlin as a sauna, which is too thin. Cross-check several independent sources and add every bathhouse whose name and address are confirmed in two tiers. Hours come from each venue's own site. Drop anything you cannot verify. Keep the venues already in the live file, including Boiler, unless a source shows it has closed. Stored category is `sauna`. Tier 4 is not a source.

QA 2026-10-08 — Tokyo shipped with one venue and unverified hours. London shipped with one sauna, and Pleasuredrome was missing. A city under 5 venues fails the merge gate. Every research run writes the category audit and the anchor check. Re-run Tokyo. Re-run London's saunas, including Pleasuredrome, and keep the venues already in the live file unless a source shows one has closed. Do not invent a venue to clear the floor.

QA 2026-10-08 — Viña del Mar / Valparaíso. Nacho confirms Pagano and Club Divino are open, and both must be in the city file. Keep Máscara, Templo Spa, and Estación del Gato. Pagano is the nightclub at Avenida Errázuriz 1852, Valparaíso (OpenStreetMap way 442525438, Wikidata Q140739409). Club Divino is Camino Internacional 537, Reñaca Alto, Viña del Mar (its own site http://www.clubdivino.cl/divinovina/ubicacion_vina.html; the OSM building at that number is way 105825387). Do not drop either on a later pass. Stored category is `club`.

## Region, timezone, country

| slug | country | region | tz |
|---|---|---|---|
| san-francisco | USA | North America | America/Los_Angeles |
| new-york | USA | North America | America/New_York |
| los-angeles | USA | North America | America/Los_Angeles |
| miami | USA | North America | America/New_York |
| seattle | USA | North America | America/Los_Angeles |
| vancouver | Canada | North America | America/Vancouver |
| toronto | Canada | North America | America/Toronto |
| montreal | Canada | North America | America/Toronto |
| mexico-city | Mexico | North America | America/Mexico_City |
| puerto-vallarta | Mexico | North America | America/Bahia_Banderas |
| washington-dc | USA | North America | America/New_York |
| chicago | USA | North America | America/Chicago |
| fort-lauderdale | USA | North America | America/New_York |
| madrid | Spain | Europe | Europe/Madrid |
| barcelona | Spain | Europe | Europe/Madrid |
| paris | France | Europe | Europe/Paris |
| berlin | Germany | Europe | Europe/Berlin |
| cologne | Germany | Europe | Europe/Berlin |
| amsterdam | Netherlands | Europe | Europe/Amsterdam |
| london | UK | Europe | Europe/London |
| manchester | UK | Europe | Europe/London |
| rome | Italy | Europe | Europe/Rome |
| milan | Italy | Europe | Europe/Rome |
| santiago | Chile | Latin America | America/Santiago |
| sao-paulo | Brazil | Latin America | America/Sao_Paulo |
| rio-de-janeiro | Brazil | Latin America | America/Sao_Paulo |
| salvador | Brazil | Latin America | America/Bahia |
| buenos-aires | Argentina | Latin America | America/Argentina/Buenos_Aires |
| lima | Peru | Latin America | America/Lima |
| bogota | Colombia | Latin America | America/Bogota |
| montevideo | Uruguay | Latin America | America/Montevideo |
| sydney | Australia | Asia-Pacific | Australia/Sydney |
| melbourne | Australia | Asia-Pacific | Australia/Melbourne |
| bangkok | Thailand | Asia-Pacific | Asia/Bangkok |
| taipei | Taiwan | Asia-Pacific | Asia/Taipei |
| tel-aviv | Israel | Middle East | Asia/Jerusalem |
| cape-town | South Africa | Africa | Africa/Johannesburg |

Region is one of exactly: North America, Europe, Latin America, Asia-Pacific, Middle East, Africa. Tel Aviv is Middle East. For a city not in this table, pick the region by geography and the city's IANA timezone. Add the row here when you research it.
