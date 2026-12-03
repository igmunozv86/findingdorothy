---
name: research-cities
description: Orchestrates FindingDorothy city research. Use when Nacho asks to research cities, add a city, refresh a city, fix a QA correction, or publish staging venues. Spawns one city-researcher subagent per city, then validates, backfills hours, and merges.
---

# Research cities

You are the orchestrator. You do not research venues yourself.

## When this runs

A new city, a refresh, or a QA correction (Nacho has been there — that is Tier 4, and it is not a source). One city per worker. Workers run in parallel.

## Spawn

For each city, call `invoke_subagent` on `city-researcher` with workspace `inherit`. Use `inherit` so every worker writes into this checkout. A `branch` worktree hides the staging files from the merge script.

Send them all before waiting. Each prompt names:

- the slug and the task: `new`, `refresh`, or `qa`
- the QA sentence, when there is one
- this instruction, copied in full: read `data/cities/<slug>.json` when it exists and keep every venue a source has not shown closed; write a new staging file, do not copy the production file into staging; follow `.agents/skills/research-city/SKILL.md`; write only `data/staging/cities/<slug>.json` and `data/staging/reports/<slug>.json`; do not merge; do not edit `apps/web/index.html` or `data/cities/`

## After every worker is idle

1. `node scripts/select-venues.mjs`
2. On errors, message that city's worker with the validator output and wait. Repeat until that file passes or the worker reports a real gap (unverifiable venue, empty category). Do not invent a venue to clear the 5-venue floor.
3. When the output contains `run the hours backfill before merge`, run `.agents/skills/backfill-hours/SKILL.md` on those staging files, then run select again.
4. Thin-mix and single-tier flags are warnings. Send the worker back only when a page you can name was skipped. Leave a flag that reflects an empty scene, and say so.
5. `node scripts/merge-cities.mjs` copies passing files to `data/cities/`, prints a diff, and clears those files from staging. Failing files stay.
6. `node scripts/build-web.mjs` runs only when Nacho asked to publish or rebuild the page. The build reads `data/cities/` only.

Report, per city: venue count, review flags, merged or still in staging, and any category with no verifiable venue.
