# Fieldbook Canopy

A calm, rule-based habit plant for cybersecurity learners. It reads a GitHub handle's last 30 days of public contributions and grows a potted herb with one leaf node per day.

## Run

Requires Node 18.17+ and has no dependencies.

```
npm start        # http://localhost:5173  (PORT env var to change)
npm test         # scoring rules, username validation, calendar parsing
```

## Deploy (Render, free)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/fredj04/fieldbook-canopy)

The repo includes a `render.yaml` Blueprint. In Render choose **New → Blueprint**, connect this repository, and click **Apply**. Render runs `npm start`, sets `PORT` itself, and checks `/api/health`. No secrets or API keys are needed.

- The public proxy allows 30 lookups per minute per client by default. Change this with the `RATE_LIMIT_PER_MIN` environment variable.
- Free Render services sleep when idle, so the first visit after a quiet spell can take about 30 seconds.

## Files

| File | Role |
|---|---|
| `server.js` | Static server plus `GET /api/github/contributions/:username?today=YYYY-MM-DD`. Validates strictly, fetches only `https://github.com/users/{u}/contributions` (8 s timeout, 10 min cache, in-flight dedupe), parses `data-date` and exact `<tool-tip>` counts server-side, and returns `{ username, fetchedAt, estimated, days[30] }`. Handles 400/404/429/504. Sets a strict CSP. |
| `public/scoring.js` | Pure scoring engine (active +1, burst cap >15, gap penalty `(L−2)×−2`, Day‑1 boundary, today's grace, 0–30 clamp), diagnosis text, habit suggestions and stage presets. |
| `public/plant.js` | SVG specimen renderer: 3 stems, day *i* on stem *i mod 3*, bottom → top. |
| `public/app.js` | UI: lookup, presets, timeline and inspector, lab check-ins, pin, history, JSON export/import, midnight rollover. |

## Local storage keys

`canopy.pinned`, `canopy.labs` (`{ handle: { date: { note } } }`), and `canopy.history` (max 20). Nothing is uploaded.
