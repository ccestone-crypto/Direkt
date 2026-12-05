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
