# Base44 setup: Direkt Driver app

Base44 owns the screens and the database (entities). The logic stays in this repo
and runs as one Base44 backend function.

## 1. Backend function

Layout (what Base44 deploys):
```
base44/functions/direkt-dispatch/entry.ts   # thin wrapper: sign-in check, secrets, calls handle()
base44/shared/direkt-dispatch.js            # generated bundle of base44/src + lib/ (no imports)
base44/src/direkt-dispatch.ts               # the actions (source of the bundle)
```
Base44 functions can only import from their own folder and `base44/shared/`, never `lib/`,
so `lib/` stays the single source and `npm run build:base44` regenerates the bundle. Run it
and commit the result whenever `lib/` changes, then `base44 functions deploy direkt-dispatch`
(the tests check the bundle runs and has no Node-only imports).

Every call is `POST { action, ... }` from a signed-in user:
```js
import { base44 } from "@/api/base44Client";
const { data: next } = await base44.functions.invoke("direkt-dispatch", { action: "dispatch", state });
// invoke() resolves to { data, ... }; errors come back as { error } with a 4xx status
```
See the header of `base44/src/direkt-dispatch.ts` for each action's inputs and outputs. The
function doesn't store anything; the app saves what comes back into the entities below.
It rejects callers who aren't signed in. Before real drivers use it, also check that the caller
may act for the driver id they send.

**Live traffic.** Set one secret and dispatch uses traffic-aware travel times automatically:
```
base44 secrets set GOOGLE_MAPS_API_KEY=...     # Google Routes API (computeRouteMatrix)
base44 secrets set TOMTOM_API_KEY=...          # or TomTom Matrix Routing v2
```
Keys are read with `secrets.get()` inside the handler and are never taken from the request.
Send `options.traffic = false` to skip traffic for a call. Each dispatch costs about
(samples × N²) matrix elements with the provider, where N = vehicles + 2 × batches.

## 1b. Dispatch map in the Base44 frontend

Copy `base44/web/components/dispatch/DispatchMap.jsx` and `DispatchMapClient.jsx` into the
app's `src/components/dispatch/`, and add `leaflet` plus `react-leaflet` (`^4.2.1` if the app is
on React 18, `^5` on React 19). Import only the client wrapper; it loads Leaflet after mount,
which matters because Base44's default TanStack Start apps render on the server:
```jsx
import DispatchMap from "@/components/dispatch/DispatchMapClient";
const { data: view } = await base44.functions.invoke("direkt-dispatch", { action: "dispatchView", state });
<DispatchMap view={view} height={560} />
```

## 2. Entities

| Entity | Fields | Written by |
|---|---|---|
| **Driver** | name, phone, home_label, home_lat, home_lng, vehicle_description, trunk_cu_ft, max_lbs, insulated_bags (bool), hot_bag_lbs, cooler (bool), cooler_lbs, refrigerated (bool), rating, completed_trips, online (bool), available_from, available_until | Driver onboarding / Go online |
| **DispatchRound** | service_date, state (JSON: the whole DispatchState) | `dispatch`, `respond`, `expire` |
| **Offer** | round_id, driver_id, vehicle_id, status (offered/accepted/declined/expired), pay_total, pay_breakdown (JSON), est_hourly, miles, minutes, lbs, stops_count, temps (list), expires_at, route (JSON) | copied out of DispatchRound.state.offers for fast queries |
| **Trip** | offer_id, driver_id, status (active/completed), stops (JSON), pay_total, started_at, completed_at | `startTrip`, `confirmStop` |
| **DonationEvidence** | batch_id, donor_site_id, receiver_site_id, actual_lbs, pickup_temp_f, dropoff_temp_f, picked_up_at, delivered_at, received_by, photos (list), flags (list) | `confirmStop` when a trip completes; read by the deduction record (Track A) |

Restaurants, receivers, batches and matches come from the other tracks' entities;
`buildInput` turns them into routing input for a service date.

## 3. Driver app prompt (paste into Base44)

> Build a mobile-first driver app called **Direkt Driver**, in the style of a gig
> delivery app. Drivers earn money moving surplus restaurant food to San Francisco
> meal programs. Use the Driver, Offer, Trip and DonationEvidence entities. Call the
> `direkt-dispatch` backend function for all logic, and don't compute pay or routes in the frontend.
>
> **Screens**
> 1. **Onboarding / My vehicle**: name, phone, vehicle description, trunk space
>    (cu ft, with presets: sedan 14, hatchback 20, SUV 38, minivan 60), max load (lbs),
>    equipment toggles: insulated hot bags (+ lbs they hold), cooler with ice packs
>    (+ lbs), powered fridge. Explain that bigger trunks and coolers unlock bigger,
>    better-paying offers.
> 2. **Home**: big Go online / Go offline toggle with an "available until" time
>    picker; today's earnings, trips and lbs delivered; a map of SF.
> 3. **Offer card** (full-screen modal when an Offer for this driver has status
>    "offered"): guaranteed pay in large type, est. $/hr, miles, minutes, total lbs,
>    number of stops, temperature badges (HOT / COLD / ambient), first pickup name and
>    time, a countdown to expires_at, and Accept / Decline buttons. Accept calls
>    `respond` with response "accept"; Decline calls it with "decline". A pay breakdown
>    (base, per stop, distance, time, weight, minimum top-up) expands on tap.
> 4. **Active trip**: ordered stop list with ETA, address, pounds and temperature
>    badge; a Navigate button that opens each stop's navigationUrl; loading notes.
>    The current stop is expanded:
>    - Pickup: "Confirm pickup" form with weighed lbs (required), food temperature
>      (required for hot/cold), optional photo. Calls `confirmStop`.
>    - Drop-off: receiver staff name (required), optional temperature and photo.
>    Show any returned flags as a red banner (e.g. unsafe temperature: don't deliver,
>    contact support).
> 5. **Earnings**: today and this week; per-trip rows with pay, miles, minutes, lbs.
>
> Visual style: clean, high-contrast, large touch targets; green for money, blue for
> pickups, dark for drop-offs.

## 4. Supplier view

Call `manifest` with the restaurant group's site ids to get each pickup with its
carrier/driver and ETA, plus one packet per carrier (CSV text + routes). Unrouted
batches come with a reason (e.g. receiver closes before the food can arrive).
