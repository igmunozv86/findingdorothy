# FindingDorothy

Gay travel intel. Two sides: a stats-first city guide (B2C) and an embeddable live occupancy counter for venues (B2B). The counter feeds ground truth into the forecast. Useful with zero users — the network sharpens the product, never carries it.

Data flows one way: collect → extract → forecast → show. If the page looks wrong, walk backward. The database is the product; the app is a window onto `data/cities/<slug>.json`. Research fills that data. Code validates it. The forecast is deterministic math in `packages/forecast` — no model in the scoring path.

`packages/cities/validate.js` is the schema. `packages/cities/taxonomy.js` is the only category list and busyness band definition. `ARCHITECTURE.md` and `DECISIONS.md` are the product spec. When two documents disagree, code wins.

## Product, phases, and repo map

- **PM and QA:** Nacho is the PM. His on-the-ground corrections are Tier 4 QA and are not a source. Log the correction in `.agents/skills/research-city/SKILL.md`, then re-run that city's worker. Do not patch a venue by hand.
- **Phases:** Phase 0 (now) is the static page from `data/cities/` with seed forecast and no serving-time model. Phase 1 is ingestion, extraction, and Postgres. Phase 2 is the forecast on the homepage. Phase 3 is the B2B counter pilot at 2–3 San Francisco venues. Phase 4 is check-ins, calibration, and the venue dashboard. Launch cities: San Francisco, Madrid, Paris, Cologne.
- **Repo map:** `apps/web` (B2C), `apps/widget` (embeddable `"N inside now"` counter), `apps/venue-app` (staff +1/−1), `packages/forecast` (pure functions), `packages/cities` (schema and taxonomy), `services/ingestion`, `services/extraction`, `infra/schema.sql`. `npm run build` runs `node scripts/build-web.mjs`.
- **Extraction and cost rules:** Extraction is the only place a model is load-bearing (review text → `{venue, aspect, sentiment, evidence_date, quote}` across `cleanliness`, `safety`, `crowd`, `facilities`, `staff`, `value`, sentiment `-1` to `1`, every signal cited; no citation, it does not ship). Code owns collection, schema, dates, dedup, aggregation, quarantine (rebrands split history; single unverified allegations stay labeled as such), and the Bayesian update. Models are a batch cost, never a serving cost: deterministic pre-filters first, mini-class model first, escalate only low-confidence cases, batch nightly, cache, process only new reviews (one $100/mo venue funds extraction for ~20,000 venues).
- **Privacy and locked/open decisions:** Check-ins are anonymous and aggregated; no account for the basic guide; location is used once on device and never stored. Venues can be wrong; the public calibration loop corrects them. Postgres (`infra/schema.sql`) is the Phase 1 store. Still open: GitHub repo visibility, B2C web stack, and extraction-model vendor.

## Skills

Point to these contracts instead of duplicating them:

- City research orchestration: `.agents/skills/research-cities/SKILL.md`
- Single-city research and QA log: `.agents/skills/research-city/SKILL.md`
- Hours backfill: `.agents/skills/backfill-hours/SKILL.md`
- Forecast engine, live counter freshness, and calibration: `.agents/skills/forecast/SKILL.md`
- Source ingestion order, rate limits, manual sources, and Hotel Chilli poller: `.agents/skills/collect-sources/SKILL.md`

## Who does what

City research never happens in the main conversation. When Nacho says to research, refresh, or QA cities, follow `.agents/skills/research-cities/SKILL.md` and delegate each city to the `city-researcher` subagent. Workers write staging only.

| Step | Who | Output |
|---|---|---|
| Research one city | `city-researcher` | `data/staging/cities/<slug>.json` and `data/staging/reports/<slug>.json` |
| Check the inbox | parent | `node scripts/select-venues.mjs` |
| Hours still thin | parent, then worker | `.agents/skills/backfill-hours/SKILL.md`, then select again |
| Publish a passing file | parent | `node scripts/merge-cities.mjs` |
| Rebuild the page | parent, only when asked to publish | `node scripts/build-web.mjs` |

A layout change is one template edit. Adding a city is one JSON file. Do not edit `apps/web/index.html` to add or fix a venue.

## Invariants

- **Provenance:** No number without a source. No source without a date. A record with no `source_url` is dropped. Source tiers on a city venue are 0, 1, 2, or 3 (`hours_verified: true` requires a tier-3 source). Tier 4 is Nacho's QA and is not a source.
- **Staging vs production:** Production is `data/cities/<slug>.json`. Staging (`data/staging/`) is the inbox and is empty when nothing is in flight. The page reads production only. There is no `data/pride-events.json` and no `data/cities.json` index.
- **Merge gate vs build:** Merge copies a passing staging file into `data/cities/`, prints a diff, and deletes that city and its report from staging; failing files stay in staging. Fewer than 5 venues and a missing or incomplete report fail the merge gate (`validateForMerge`), not the build (`validateCity`), so a thinner published city stays up until a worker replaces it. Thin category mix, single-tier confirmation, and under half verified hours are warnings (the hours warning triggers backfill before merge). Never invent a venue or source.
- **Taxonomy and bands:** Stored venue category is `brunch`, `bar`, `club`, `sauna`, `cruise`, or `sex`. Page names are Drag Brunch (`brunch`), Dance and drinks (`bar`, `club`), Saunas (`sauna`), and Cruisy (`cruise`, `sex`). A backroom stays in `review_features`. Events is a conditional chip for a pride overlapping today or the coming Friday–Sunday in `meta.tz` — not a venue category. Busyness bands live only in `bandLabel` in `packages/cities/taxonomy.js` (≥75 Very busy, ≥51 Busy, else Not busy); do not copy those thresholds elsewhere.
- **City-file fields (code wins):** Region is one of North America, Europe, Latin America, Asia-Pacific, Middle East, Africa (Tel Aviv is Middle East). `instagram` is a string handle or `null`. Hours use `00:00`–`23:59` (`00:00` as end means midnight; `24:00` is invalid); open-only hours are `["HH:MM"]` with `hours_verified: false`; `"no recent data"` means no open time was published. Pride lives in `events`: `{name, type: "pride", start, end, source}` using the organizer's published range (one date sets both `start` and `end`; empty array is honest). No phone numbers. Hotel Chilli's venue id is `sao-paulo-hotel-chilli` with `live_counter: "https://hotelchilli.com.br/"` (never `sp-hotel-chilli`).
- **Build payload:** `tz` stays on the city file. The build bakes a 24-value `curve` and a 24-bool `open` array per venue; the page re-indexes them by live hour in `meta.tz`. Leave both in the payload.
- **Calibration and forecast:** `packages/forecast/score.js` and `calibrate.js` are pure. Low confidence shows the historical pattern and never a now-claim. `scripts/calibrate.mjs` is the only writer of `data/forecast/cells.json` and `weights.json`. See `.agents/skills/forecast/SKILL.md`.
- **QA loop:** When a published city is wrong, log the correction in `.agents/skills/research-city/SKILL.md`, then re-run that city's worker. Do not patch the venue by hand.

## Prompt Nacho can paste

Research:

```
Research these cities: <slug>, <slug>.
Follow the research-cities skill. One city-researcher per city, in parallel, workspace inherit.
Workers write only the two staging files. After they finish, run node scripts/select-venues.mjs.
If the hours flag prints, run the backfill before merge. Then merge passing files.
Do not rebuild the page unless I ask.
```

QA:

```
QA correction for <slug>: <what I saw>.
Log it in .agents/skills/research-city/SKILL.md, then re-run only that city's worker.
Do not patch the venue by hand.
```

Hours only:

```
Backfill hours for <slug> in staging. Follow the backfill-hours skill.
Touch hours and the tier-3 source only, then re-run node scripts/select-venues.mjs <slug>.json.
```
