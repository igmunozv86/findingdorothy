---
trigger: glob
globs: "data/cities/**/*.json, data/staging/**/*.json"
description: "Schema and provenance rules for FindingDorothy city files and research reports. Apply when reading or editing venue JSON."
---

# City JSON

`packages/cities/validate.js` rejects unknown fields. A city object is `meta`, `venues`, and `events`. A venue object is only:

`id`, `name`, `category`, `neighborhood`, `address`, `lat`, `lon`, `hours`, `hours_verified`, `review_features`, `instagram`, `sources`, `events_url`, `live_counter`.

`id` is `<slug>-<name-slug>` and unique. `category` is `brunch`, `bar`, `club`, `sauna`, `cruise`, or `sex`. `review_features` is 2–4 factual strings. `instagram` is a handle or null. `lat` and `lon` are both numbers or both null. `live_counter` is null, or the venue's own live-headcount page. `events_url` is omitted, null, or an http(s) URL. No phone field.

Hours are `"no recent data"`, `"24h"` (and then `hours_verified` is true), or a map of `sun`–`sat` to `["HH:MM"]` (open only, `hours_verified` false) or `["HH:MM","HH:MM"]`. Verified hours require a tier-3 source. Each source is `{tier, url, retrieved_at}` with tier 0–3, an http(s) url, and `YYYY-MM-DD`.

A research report is `slug`, `retrieved_at`, `categories`, `anchors`. One audit per stored category (`brunch`, `bar`, `club`, `sauna`, `cruise`, `sex`), each with queries, pages opened, and candidates. Anchors are 2 or 3. A ruled-out anchor needs `source`.

Editing `data/cities/` by hand is reserved for a merge that already passed `node scripts/select-venues.mjs`. New research goes to `data/staging/`. The contract for a full city pass is @../skills/research-city/SKILL.md.
