# Direkt

Surplus-food routing for San Francisco: restaurants → meal programs, with tax-grade records.

## Routing (step 4)
`lib/routing.ts` solves pickup-and-delivery routing with time windows over a mixed fleet,
using OpenStreetMap road times from OSRM. Constraints: weight, trunk volume, cooler/hot-bag
capacity, stop limits, time windows, temperature, food-safety ride time, shifts.
`lib/manifest.ts` gives the supplier's view: pickups per site, one packet per carrier, GeoJSON.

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
npm run build:base44                       # → base44/dist/direkt-dispatch.js
```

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
`npm run plan` also writes `out/dispatch.json`, a ready-made view for building the UI against.
