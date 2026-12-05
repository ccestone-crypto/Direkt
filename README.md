# Direkt

Surplus-food routing for San Francisco: restaurants → meal programs, with tax-grade records.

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
