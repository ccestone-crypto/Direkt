# Direkt

Restaurants log tonight's surplus. Direkt works out the enhanced tax deduction
for each item, holds back food that shouldn't be donated, and (in later steps)
routes each batch and produces an accountant-ready record. Built for San Francisco.

## Run it

```sh
npm install
npm run dev          # http://localhost:3000/restaurant
npm test             # deduction and surplus logic (node --test)
npm run typecheck
npm run fetch:restaurants -- --demo 40   # refresh data/ from DataSF
```

Needs Node 22.18 or newer (Node runs the `.ts` scripts and tests directly).

## What's here

| Path | What it does |
|---|---|
| `lib/deduction.ts` | Enhanced deduction under IRC §170(e)(3)(C), the 25% safe harbor, the 15% entity cap with a 5-year carryforward, and the 2026 floor disclaimer |
| `lib/surplus.ts` | Turns a surplus entry into deduction per item, items held back for food safety, totals, and room left under the cap |
| `lib/types.ts` | Shared data model (food categories, `SurplusEntry`, `Restaurant`) for the matching and dispatch tracks |
| `lib/matching.ts` | Matching engine (Step 3): batches, hard filters, scoring, compost fallback, hand-off to routing |
| `lib/store.ts` | Saves logged entries to localStorage for now; matching reads them in Step 6 |
| `app/restaurant` | Surplus entry screen (Step 2) |
| `scripts/fetch-restaurants.ts` | Pulls DataSF Registered Business Locations (`g8m3-pdis`) and Health Inspections 2023–present (`tvy3-wexg`) |
| `data/` | `sf-restaurants.json` (all matched SF restaurants), `demo-restaurants.json`, plus the synthetic `group.json` and `menu.json` |

## Matching (step 3)

`lib/matching.ts` splits a logged entry into one batch per food category and picks a
destination for each. Hard filters: the receiver takes the category, has cold storage
for chilled food, has room tonight, and can receive the food before it spoils (3 hours
for hot food, 48 for produce; long-lasting food may wait for a receiver to open).
Receivers that pass are scored in dollars:

```
score = deduction × marginal rate − (trip fee + miles × cost per mile) + need + reliability − wait
```

If nothing passes, or the best score isn't above zero, the batch goes to compost on site
with the reason, and earns no deduction. `toRoutingJobs` and `toRoutingSites` hand the
donated batches to `lib/routing.ts`.

```sh
npm run matching:demo    # seed scenario: 5 batches donated, 2 croissants composted
```

Receivers live in `data/receivers.json`: real SF organizations and addresses, with
demo rules (hours, capacity, what they take) to confirm with each one before going live.

## Data notes

- Restaurants are real (DataSF). The restaurant group, menu prices, costs and
  tax figures are synthetic demo data.
- The business registry's NAICS codes are self-reported (`self_reported_naics_code`
  since Prop M), so some are misclassified.
- The inspection dataset has Pass, Conditional Pass and Closure statuses but no
  violation details. A Closure in the last 12 months blocks prepared food from
  that donor, and a Conditional Pass in the last 12 months flags it for caution.
- Use `data.sf.gov`. The old `data.sfgov.org` domain stopped working after Nov. 20, 2026.

Figures are estimates, not tax advice.

## Routing (step 4)
`lib/routing.ts` solves pickup-and-delivery routing with time windows (PDPTW) over a mixed fleet
(volunteer cars, refrigerated couriers, receiver vans), using live OpenStreetMap road times from OSRM.
`lib/manifest.ts` turns a plan into the supplier's view: pickups per site, one packet per carrier
(CSV + printable text), and GeoJSON for the map.

```
npm test                 # constraint tests (offline)
npm run routing:demo     # live OSRM run → out/map.html, manifest.csv, carrier-packets.txt
npm run routing:offline  # no network (straight-line estimates)
```
Requires Node 23.6+ (runs TypeScript directly). The lib files have no dependencies and also run in Deno (Base44 backend functions).

## Dispatch map
`lib/dispatch.ts` turns a plan into the dispatch view: one pin per site, colored by kind
(restaurant orange, receiver/meal program blue, pantry/food bank green), and one line per vehicle
route through its stops (road geometry from OSRM; dashed when it's a straight-line estimate).
A receiver counts as a pantry when its site has `receiverType: "pantry"`, or when its name says
"pantry" or "food bank".

`components/dispatch/DispatchMap.tsx` draws it with react-leaflet. Clicking a route or its legend
entry highlights it, and clicking a pin lists that site's stops (ETA, vehicle, lbs, temperature, batch).

```tsx
// Next.js: Leaflet breaks under server rendering, so use the dynamic(..., { ssr: false }) wrapper
import DispatchMap from "@/components/dispatch/DispatchMap.next";

// Base44 / Vite (client-only already): import the component directly
import DispatchMap from "./components/dispatch/DispatchMap";

<DispatchMap view={buildDispatchView(plan, input.sites)} height={560} />
```
The host app needs `leaflet`, `react-leaflet` (v4 on React 18, v5 on React 19), `react` and `react-dom`.
`npm run routing:demo` also writes `out/dispatch.json`, a ready-made view for building the UI against.
