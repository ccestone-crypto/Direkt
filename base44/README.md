# Base44 setup: Direkt Driver app

Base44 owns the screens and the database (entities). The logic stays in this repo
and runs as one Base44 backend function.

## 1. Backend function

```
npm run build:base44
```
Paste `base44/dist/direkt-dispatch.js` into a new Base44 backend function named
`direkt-dispatch`. It's one self-contained file with no dependencies. Every call is
`POST { action, ... }`. See the header of `base44/functions/direkt-dispatch.ts` for
each action's inputs and outputs. The function doesn't store anything; the app saves
what comes back into the entities below.

Before real drivers use it, add a check that the caller is signed in and allowed to
act for the driver id they send. Base44's function template shows how to read the user.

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
