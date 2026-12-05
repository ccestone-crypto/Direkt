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
| `lib/store.ts` | Saves logged entries to localStorage for now; matching reads them in Step 6 |
| `app/restaurant` | Surplus entry screen (Step 2) |
| `scripts/fetch-restaurants.ts` | Pulls DataSF Registered Business Locations (`g8m3-pdis`) and Health Inspections 2023–present (`tvy3-wexg`) |
| `data/` | `sf-restaurants.json` (all matched SF restaurants), `demo-restaurants.json`, plus the synthetic `group.json` and `menu.json` |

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
`lib/routing.ts` solves pickup-and-delivery routing with time windows over a mixed fleet,
using OpenStreetMap road times from OSRM. Constraints: weight, trunk volume, cooler/hot-bag
capacity, stop limits, time windows, temperature, food-safety ride time, shifts.
`lib/manifest.ts` gives the supplier's view: pickups per site, one packet per carrier, GeoJSON.

### Live traffic
OSRM times are free-flow, so without traffic data the router pads them by `trafficFactor` (1.2).
Pass `traffic: { provider: "google" | "tomtom", apiKey, serviceDate }` to `planRoutes` (or
`--traffic google|tomtom` to `npm run plan`, with `GOOGLE_MAPS_API_KEY` / `TOMTOM_API_KEY` set) and
`lib/traffic.ts` fetches traffic-aware travel-time matrices at departure times spaced across the
shifts (default hourly, at most 12). The solver charges every leg the interpolated time for the
minute the vehicle actually leaves, so it avoids putting slow crosstown legs in the rush and
re-checks time windows and food-safety ride limits under real conditions. Departures already in
the past use current ("now") traffic. If the provider fails, the plan falls back to free-flow ×
`trafficFactor` and says why in `plan.trafficError`; `plan.traffic` records what was used.
Cost: each sample is N² matrix elements (N = vehicles + 2 × batches), billed by the provider.

## Drivers (gig model)
`lib/drivers.ts`: independent drivers go online with their trunk space and equipment;
`dispatch()` turns routes into offers with upfront pay; declines/expiries re-offer only the
affected batches; trips record weight, temperature and the receiver's name for the donation record.
Base44 setup (function, entities, driver-app prompt): `base44/README.md`.

## Real data only
- Restaurants: `data/sf-restaurants.json` (Track A, DataSF), via `npm run fetch:restaurants`.
- Receivers: `data/receiver-candidates.json` lists real SF meal programs from DPH permits
  (`npm run fetch:receivers`). Confirm hours/food rules against the SF Environment food
  recovery list or HSA meal sites, then add them to `data/receivers.json` (validated by
  `lib/sources/receivers.ts`). Missing coordinates: `lib/sources/geocode.ts`.
- `lib/adapters.ts` builds routing input for a service date and reports anything it can't route
  truthfully (closed receiver, unsafe donor, outside SF) instead of guessing.
- The only made-up data is `tests/fixtures/`, used by tests alone.

```
npm test                                   # all tests (offline)
npm run typecheck
npm run plan -- --records records.json [--drivers drivers.json]
npm run plan -- --records records.json --traffic google   # live traffic (GOOGLE_MAPS_API_KEY)
npm run build:base44                       # → base44/shared/ (backend bundle) + base44/web/ (JSX map)
```

## Dispatch map
`lib/dispatch.ts` turns a plan into the dispatch view: one pin per site, colored by kind
(restaurant orange, receiver/meal program blue, pantry/food bank green), and one line per vehicle
route through its stops (road geometry from OSRM; dashed when it's a straight-line estimate).
A receiver counts as a pantry when its site has `receiverType: "pantry"`, or when its name says
"pantry" or "food bank".

`components/dispatch/DispatchMap.tsx` draws it with react-leaflet. Clicking a route or its legend
entry highlights it, and clicking a pin lists that site's stops (ETA, vehicle, lbs, temperature, batch).

Leaflet breaks under server rendering, so pages never import `DispatchMap.tsx` directly:
```tsx
// Next.js: dynamic(..., { ssr: false }) wrapper
import DispatchMap from "@/components/dispatch/DispatchMap.next";

// Base44 (TanStack Start server-renders; React Router apps too) or any other React app:
// loads the map only after mount. Base44 JSX copies: base44/web/components/dispatch/.
import DispatchMap from "@/components/dispatch/DispatchMapClient";

<DispatchMap view={view} height={560} />   // view = buildDispatchView(plan, sites), or the
                                           // direkt-dispatch function's "dispatchView" action
```
The host app needs `leaflet`, `react-leaflet` (v4 on React 18, v5 on React 19), `react` and `react-dom`.
`npm run plan` also writes `out/dispatch.json`, a ready-made view for building the UI against.
