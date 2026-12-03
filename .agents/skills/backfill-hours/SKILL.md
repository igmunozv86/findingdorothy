---
name: backfill-hours
description: Fills missing FindingDorothy venue hours from each venue's own website, public Instagram or Facebook, and the Google listing. Use when select-venues flags a hours backfill, or when Nacho asks to backfill hours. Does not add venues or change addresses.
---

# Hours backfill

Separate from city research. Run it when venues sit at `"no recent data"`, including when `node scripts/select-venues.mjs` prints `run the hours backfill before merge`. Other city work can continue.

Touch `hours`, `hours_verified`, and `sources` only. Keep at least two sources. Do not add a venue, rename one, or invent a close.

For every venue in the staging file whose `hours` is `"no recent data"`:

1. Fetch the venue's own website and read the homepage, contact, visit, and hours pages. A plain page read is required. Instagram and Facebook are the surfaces you do not log into and do not scrape: use only what is publicly visible.
2. Full open and close on the venue's own site, own Instagram, or own Facebook → set `hours` to `"24h"` or `{mon: ["10:00","02:00"]}` in `HH:MM` for every named day, set `hours_verified` to true, and add that page as `{tier: 3, url, retrieved_at}` if it is not already listed. `retrieved_at` is today, `YYYY-MM-DD`.
3. An open time with no trustworthy close, or sources that disagree on the close → store `["HH:MM"]` on each open day and leave `hours_verified` false. Do not pick one directory's close over another. A show, DJ, or drag start is not an open time unless the page says doors or open then.
4. Leave `"no recent data"` only after all three are checked and none publish an open time: (a) the venue's own site, thoroughly, (b) the public Instagram or Facebook bio, highlights, and posts, (c) the Google business listing. If any open time is published, it is not `"no recent data"`.

Day ranges expand. Tuesday–Saturday is `tue` through `sat`.

Then run `node scripts/select-venues.mjs <slug>.json` and fix schema failures.

Write a short backfill note in the reply, one line per venue: hours found, with the source URL, or still missing, with which of the three were checked. The research report's schema has no backfill field; keep this note in the reply, not as a new JSON key.
