---
name: forecast
description: Governs FindingDorothy's deterministic Bayesian forecast engine, confidence gating, live counter freshness, and calibration pipeline. Use when reading or modifying packages/forecast/*, scripts/calibrate.mjs, data/forecast/*, or the forecast/live-counter rendering in scripts/build-web.mjs.
---

# Forecast and calibration

## When to touch the scorer

Touch `packages/forecast/` only for deterministic scoring math, cell/signal handling, live-counter freshness, or pure calibration functions. Never put a model in the scoring path. Models are a batch extraction cost, never a serving cost.

## Deterministic core

`packages/forecast/score.js` and `packages/forecast/calibrate.js` are pure functions with no I/O: same input, same output.

- **Starting category priors (`PRIOR_ESS = 10`):** starting assumptions, not learned values. Weekend is Friday (`5`), Saturday (`6`), and Sunday (`0`). Means (weekend / weeknight):
  - `brunch`: `0.72` / `0.25`
  - `bar`: `0.66` / `0.38`
  - `club`: `0.70` / `0.42`
  - `cruise`: `0.68` / `0.40`
  - `sex`: `0.58` / `0.40`
  - `sauna`: `0.84` / `0.50`
- **Cell lookup order (`resolveCell`):** `venue:<id>:<slot>` → `category-city:<category>:<city>:<slot>` → `category:<category>:<slot>`. There is always a prior; never return a blank.
- **Signals (`applySignals`):** adjust log-odds (`logit(pPrior) + sum(w * x)`). Unknown signal kinds, non-finite `x`, and zero-delta signals are rejected. Current starting weights in `data/forecast/weights.json` (unlearned, zero refits):
  - `event_tonight`: `1.2`
  - `recurring_night`: `0.5`
  - `trends_spike`: `0.6`
  - `crowd_phrase`: `0.3`
  - `rain_outdoor`: `-0.7`
  - `counter`: `2`
  - `checkin`: `0.8`
  - `hour_phase`: `1`
- **Drivers and display:** return top 2 drivers by `|delta|`. `displayPercent(p)` rounds to the nearest 5 (`0`–`100`).
- **Busyness bands:** live only in `bandLabel` in `packages/cities/taxonomy.js` (`>= 75` is `Very busy`, `>= 51` is `Busy`, otherwise `Not busy`). Do not copy those thresholds elsewhere.
- **Build payload:** `scripts/build-web.mjs` bakes a 24-value `curve` and a 24-bool `open` array on every venue; the page re-indexes them by the live hour in `meta.tz`. Keep both in the payload and keep `tz` on the city file.

## Confidence gates a now-claim

A false "go" is costlier than a false "stay". Confidence comes from effective sample size (`effective_n = alpha + beta`) and live signals (`counter`, `checkin`, `event_tonight` with nonzero `x`):

- **`high`:** `effective_n >= 50` and a live signal was used.
- **`medium`:** `effective_n >= 20` (and not `high`).
- **`low`:** otherwise (all day-one `PRIOR_ESS = 10` priors start `low`).

`labelFor(percent, confidence, context)`:

- Closed venue → `"Closed right now."` (`action: "skip"`).
- `low` confidence → historical pattern only (`action: "pattern"`), **never** a now-claim.
- `medium` or `high` confidence → `go` (`busy`) when `percent >= 70`, `maybe` (`moderate`) at `45`–`69`, `skip` (`quiet`) when `< 45`.

## Live occupancy counter (`packages/forecast/live.js`)

- A reading under 15 minutes old (`LIVE_FRESH_MS = 15 * 60 * 1000`) replaces the fallback signal line (`"Not enough live signal"` / `"Pattern, not a live count"`) with a pulsing dot, a `Live` badge, and `"N inside right now"`.
- A failed poll, missing row, or reading 15 minutes or older leaves the forecast line untouched. Never leave a stale count on screen.
- A live headcount is occupancy (`kind: "live-occupancy"`), never a sentiment score.

## Calibration ownership

- `scripts/calibrate.mjs` is the **only** writer of `data/forecast/cells.json`, `data/forecast/weights.json`, and `data/forecast/CALIBRATION.md`. Do not hand-edit learned weights or cells.
- Current state is zero refits (`data/forecast/CALIBRATION.md`). Never claim a learned weight before a refit has actually run.
- `refitWeights` requires at least `20` labeled outcomes joined to logged predictions (within 3 hours). Fewer than 20 leaves weights at starting assumptions.
- Log every served/built prediction (`data/forecast/predictions.log` in Phase 0; `predictions` table in Phase 1) so calibration is computed from outcomes, never claimed.
