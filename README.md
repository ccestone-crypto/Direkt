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
