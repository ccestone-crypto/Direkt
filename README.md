# Direkt

**Surplus food routing for San Francisco restaurants and grocers, with deductions a CPA can sign off on.**

A restaurant manager logs tonight's surplus, or a grocery store logs its morning pull. Direkt then:

1. calculates the enhanced tax deduction for every item
2. decides where each batch should go: a meal program, a shelter, the food bank, a food rescue
   service such as ExtraFood, or compost
3. plans the pickup route and shows it on a map
4. produces a donation record ready for an accountant

Pickup apps like MealConnect, Goodr and Replate move food. Direkt makes the deduction
defensible and decides where each batch should go, including saying "not worth the trip"
when a pickup would cost more than it's worth. It works with existing services rather than
replacing them: a batch can be handed to ExtraFood, which places it with its own partner agencies.

> Figures are estimates, not tax advice. See [Tax rules](#tax-rules) for what's settled and what isn't.

## Why

About 38% of US food becomes surplus and only about 2% is donated (ReFED). Restaurants
skip the enhanced deduction because the paperwork isn't audit-ready and the logistics
are unreliable. Food banks can't plan because they don't know what's coming. In San
Francisco, SB 1383 also requires large food businesses to donate edible surplus and keep
monthly records, so many of them have to do this anyway.

## How it works

```
 DataSF restaurants ─┐
 DataSF inspections ─┼─► Surplus entry ──► Matching ──► Routing ──► Dispatch map
 POS menu (demo)    ─┘   (deduction       (filters,     (pickup      (pins, routes,
                          per item)        scoring,      and          failover)
                                           compost)      delivery)
                                │                                         │
                                └──────────► Donation record + CFO view ◄─┘
```

| Step | What it does | Where | Status |
|---|---|---|---|
| 1. Deduction engine | Enhanced deduction per item, 25% safe harbor, 15% cap with carryforward | `lib/deduction.ts` | Done |
| 2. Surplus entry | Log items, pounds and ready time; see deduction per item and the running total | `app/restaurant` | Done |
| 3. Matching | Hard filters, dollar score, compost fallback with a reason | `lib/matching.ts` | Done |
| 4. Routing | Pickup and delivery with time windows over a mixed fleet | `lib/routing.ts` | Done |
| 5. Dispatch map | Colored pins per site, route lines, stop details | `components/dispatch` | Done |
| 6. Integration | Logging surplus runs matching, then routing, then updates the map | `lib/plan.ts`, `app/dispatch` | Done |
| 7. Record and CFO view | Printable donation record, Form 8283 rows and statements, SB 1383 table, CFO projection; PDF and CSV downloads | `app/record`, `app/cfo`, `lib/records.ts` | Done |

## Quick start

Needs Node 22.18 or newer. Node runs the TypeScript scripts and tests directly.

```sh
npm install
npm run dev              # http://localhost:3000/restaurant
npm test                 # all unit tests, offline
npm run typecheck
```

Demos from the command line:

```sh
npm run matching:demo    # restaurant scenario: 5 batches donated, 2 croissants composted
node scripts/demo-matching.ts grocery --why   # grocery scenario: produce to the food bank, free pickup
npm run plan -- --records records.json [--drivers drivers.json] [--offline]
                         # routes from real records → out/plan.json, manifest.csv, dispatch.json
npm run plan -- --records records.json --traffic google   # live traffic (GOOGLE_MAPS_API_KEY or TOMTOM_API_KEY)
npm run build:base44     # Base44 backend bundle (base44/shared/) + JSX dispatch map (base44/web/)
node scripts/make-demo-history.ts        # regenerate the synthetic donation histories for /record and /cfo
npm run fetch:restaurants -- --demo 40   # refresh restaurant data from DataSF
```

### Try the demo

On `/restaurant`:

1. Pick **Homey Kitchen**, add a few menu items, and watch the donation ticket total the deduction.
2. Turn on the **25% safe harbor** to see the deduction drop to half the menu price.
3. Switch to **New Delhi Restaurant**. It had an inspection closure in the last 12 months,
   so its prepared food is held back and earns no deduction, while produce and bakery still go out.
4. Switch to **Safeway Inc #909** under the grocery account. The item list changes to grocery
   products (including frozen), the pickup time defaults to a 10 am morning pull, and the
   totals use the grocery account's tax profile.

5. Press **Log surplus**, then **See the pickup plan**. `/dispatch` matches everything logged
   for that day, routes the vehicles and draws them on the map. With nothing logged, it shows
   the two demo days (Saturday close at Homey Kitchen, Monday morning pull at Safeway #909).

Then open `/record` for the donation records and year-end packet, and `/cfo` for the annual
projection. Both switch between the restaurant group and the grocery account.

## Tax rules

The enhanced deduction for donated food inventory, IRC §170(e)(3)(C):

```
deduction = min( basis + ½ × (FMV − basis),  2 × basis )      never more than FMV
```

- **Basis** is the item's cost. **FMV** is the menu price the restaurant normally charges.
- **Safe harbor:** businesses without inventory accounting may set basis to 25% of FMV,
  so the deduction is half the menu price.
- **Cap:** total deductions are limited to 15% of taxable income (C corps) or of net income
  from the donating business. The excess carries forward 5 years, oldest first.
- **2026 floors:** OBBBA (P.L. 119-21) added a 1% floor for corporate charitable deductions
  and a 0.5% of AGI floor for individuals. How they apply to food inventory is still being
  clarified, so Direkt leaves them out by default and says so on every screen.
- Example: cost $100, price $300 → min($200, $200) = **$200**, versus $100 under the general rule.

## Matching

Each logged entry is split into one batch per food category. For each batch and receiver:

**Hard filters.** The receiver takes the category, has cold storage for chilled food and a
freezer for frozen food, has room, meets its minimum batch weight if it sets one, and can
receive the food before it spoils (3 hours for hot food, 24 for cold prepared food and raw
protein, 48 for produce and bread, 30 days for frozen food that stays frozen). Long-lasting
food may wait for a receiver to open, such as produce held for the food bank on Monday morning.

**Score, in dollars.**

```
score = deduction × marginal rate − (trip fee + miles × cost per mile) + need + reliability − wait
```

Distances are straight-line × 1.3 for matching. The router refines them with real road times.

**How the food gets there.** Each match has a hand-off type:

| Hand-off | When | Trip cost |
|---|---|---|
| `deliver` | A driver takes it from the donor; `lib/routing.ts` plans the trip | Trip fee + miles × cost per mile |
| `receiver_pickup` | The receiver collects with its own van, for batches at or over its free-pickup weight (the food bank: 300 lb) | $0 |
| `carrier` | A food rescue service such as ExtraFood collects and places the food with its own partner agencies | The carrier's fee |

Carrier hand-offs don't go to the router. `carrierHandoffs()` lists them as booking requests,
one per batch.

**Compost fallback.** If no receiver passes, or the best score isn't above zero, the batch is
composted on site with the reason, for example: *"Not worth the trip. The best option is
1.3 mi away: $6.91 to get there for $1.18 in tax savings."* Compost isn't a charitable gift,
so the batch earns no deduction.

**Food safety.** A restaurant with a health inspection closure or conditional pass in the
last 12 months can't send prepared food. That food is composted, not routed.

`toRoutingJobs` and `toRoutingSites` hand donated batches to the router.

## Pickup plan (Step 6)

`lib/plan.ts` `planDay()` runs one service date end to end:

1. **Matching** (`lib/matching.ts`) picks a receiver for every batch, account by account. Room a
   receiver gives one account isn't offered again to the next.
2. **Routing jobs** come from the matches (`toRoutingJobs`). Carrier hand-offs become booking
   requests instead, and batches waiting for a receiver that opens on a later day (the food
   bank on a weekend) are listed for that day's run.
3. **Routing** (`solveRoutes`) puts the jobs on the demo fleet in `data/fleet.json`: volunteer
   cars, a reefer van, St. Anthony's van and the food bank's truck for its free pickups.
4. **Dispatch view** (`buildDispatchView`) turns the plan into map pins and route lines.

`/dispatch` runs this in the browser on entries logged there, then asks the public OSRM server
for street-following lines (dashed straight lines until they load).

Why the matching path and not `lib/adapters.ts` `batchesFromEntry` + `buildRoutingInput`: by the
time food reaches routing, something has to have chosen the receiver, and matching is what does
that. It also knows what the adapter path doesn't: freezers, minimum weights, free pickups,
carriers and spoil times. `buildRoutingInput` stays the entry point for `npm run plan`, which
takes externally prepared records (receivers in the SF Environment / HSA shape and matches
from elsewhere).

## Routing

`lib/routing.ts` solves pickup-and-delivery routing with time windows (PDPTW) over a mixed
fleet (volunteer cars, refrigerated couriers, receiver vans), using live OpenStreetMap road
times from OSRM. `lib/manifest.ts` turns a plan into the supplier's view: pickups per site,
one packet per carrier (CSV and printable text), and GeoJSON for the map.

The lib files have no dependencies and also run in Deno (Base44 backend functions).
Constraints: weight, trunk volume, cooler and hot-bag capacity, stop limits, time windows,
temperature, food-safety ride time and shifts. `lib/adapters.ts` builds routing input from real
records for a service date and reports anything it can't route truthfully (closed receiver,
unsafe donor, outside SF) instead of guessing. A self-hosted OSRM can build a citywide matrix in
one request: pass `osrmUrl` and `osrmMaxTableSize`.

### Live traffic

OSRM times are free-flow, so without traffic data the router pads them by `trafficFactor` (1.2).
Pass `traffic: { provider: "google" | "tomtom", apiKey, serviceDate }` to `planRoutes` and
`lib/traffic.ts` fetches traffic-aware travel-time matrices at departure times spaced across the
shifts (hourly by default, at most 12). The solver charges every leg the interpolated time for
the minute the vehicle actually leaves, and re-checks time windows and food-safety ride limits
under those conditions. Departures already in the past use current traffic. If the provider
fails, the plan falls back to free-flow × `trafficFactor` and says why in `plan.trafficError`.
Cost: each sample is N² matrix elements (N = vehicles + 2 × batches), billed by the provider.

### Drivers, orders and forecasting

- `lib/drivers.ts`: gig and volunteer drivers go online with their trunk space and equipment;
  `dispatch()` turns routes into offers with upfront pay and re-offers only what a decline or
  expiry affects. `lib/orders.ts` adds the three-party handoff: the restaurant verifies the
  driver's pickup code and the driver enters the receiver's PIN.
- `lib/forecast.ts` and `lib/calendar.ts`: surplus forecasts per location with holidays and
  events, capacity planning and a year-end deduction outlook. `lib/volunteer.ts`: volunteer
  hour logs with receiver sign-off.

## Multi-stop trips

One driver can chain several pickups and drop-offs in a single trip. The solver orders the
stops to minimize total cost within every time window, capacity and food-safety limit, so
nearby batches going the same way ride together instead of each taking its own trip.
Batches at the same address are one visit: one arrival and 10 minutes for the first batch,
then 3 minutes per extra batch. Offer stop limits count addresses, not batches.

**Order stacking** (`lib/stacking.ts`): while a driver is mid-trip, `proposeAddOn` re-plans
their remaining stops from where they are, plus nearby unassigned batches. Food already on
board keeps its food-safety clock, and committed stops can't be dropped. If a batch fits,
the driver gets an add-on offer with extra pay (or extra volunteer hours). `acceptAddOn`
merges it into the trip, and the added batches get their own pickup codes and PINs.

## Dispatch map

`lib/dispatch.ts` turns a plan into the dispatch view: one pin per site, colored by kind
(restaurant orange, receiver or meal program blue, pantry or food bank green), and one line
per vehicle route through its stops (road geometry from OSRM, dashed when it's a
straight-line estimate). A receiver counts as a pantry when its site has
`receiverType: "pantry"`, or when its name says "pantry" or "food bank".

`components/dispatch/DispatchMap.tsx` draws it with react-leaflet. Clicking a route or its
legend entry highlights it, and clicking a pin lists that site's stops (ETA, vehicle, lbs,
temperature, batch).

Leaflet breaks under server rendering, so pages never import `DispatchMap.tsx` directly:

```tsx
// Next.js: dynamic(..., { ssr: false }) wrapper
import DispatchMap from "@/components/dispatch/DispatchMap.next";

// Base44 (its default TanStack Start apps server-render) or any other React app:
// loads the map only after mount. JSX copies for Base44: base44/web/components/dispatch/.
import DispatchMap from "@/components/dispatch/DispatchMapClient";

<DispatchMap view={buildDispatchView(plan, input.sites)} height={560} />
```

The host app needs `leaflet`, `react-leaflet` (v4 on React 18, v5 on React 19), `react` and
`react-dom`. `npm run plan` also writes `out/dispatch.json`, a ready-made view for building the UI against.

## Donation records and CFO view

`lib/records.ts` builds everything from completed donations; the pages and CSVs use the same numbers.

- `/record/<id>`: printable record per donation: donor, receiver, items, weight, FMV, basis,
  deduction, transfer times and temperatures, proof of handoff and delivery when an order exists,
  the receiver's acknowledgment (26 CFR §1.170A-4A(b)(4), IRC §170(f)(8)) and the donor's FDCA
  certification, plus the donation's Form 8283 row and that month's SB 1383 table.
- `/record/annual?year=`: the year-end packet: whether Form 8283 is required ($500 or, for
  widely held C corps, $5,000, measured as deduction minus COGS), one Section A row per
  contribution, the column (h) reduction statement and the Form 1120 line 19 statement, the
  California basis-only deduction, and the SB 1383 monthly tables. Every page saves as a PDF
  from the print dialog, and `/record/export/*.csv` has the same data as CSV.
- `/cfo`: projected annual deduction across the group's locations, a bar per location, the 15%
  limit and federal plus California tax savings.
- Every page takes `?account=bay-grocers` for the grocery account (there's a switch at the top).
  Grocery records value food at shelf price and list it as bought for resale; restaurant records
  use menu price and ingredients prepared for sale. The grocery account's CSVs start with
  `bay-grocers-`.
- Nothing here is filed automatically: Form 8283 goes with the tax return, and SB 1383 records are
  kept on site for San Francisco to request. `lib/filing.ts` spells out where each part goes.

## Base44

Two Base44 apps on separate domains, ready to deploy: **Direkt HQ** (`apps/hq`, private: CFO forecast and the
master map of every restaurant, receiver and route) and **Direkt** (`apps/client`, public: restaurant, food
program and driver portals). `npm run build:apps` prepares both; deploy steps are in `apps/README.md`.


Base44 is the target frontend. `base44/functions/direkt-dispatch/entry.ts` is the backend function
(sign-in check, secrets) and imports `base44/shared/direkt-dispatch.js`, which `npm run build:base44`
bundles from `base44/src/direkt-dispatch.ts` and `lib/`. One `POST { action, ... }` endpoint covers
dispatch, orders, forecasting, volunteers and the Step 7 records. Setup, entities and app prompts:
`base44/README.md`.

## Project layout

| Path | What it holds |
|---|---|
| `app/restaurant/` | Surplus entry screen (Next.js) |
| `app/dispatch/` | Pickup plan: matching, routes and map for one day |
| `app/record/`, `app/cfo/` | Donation records, annual packet, CSV exports, CFO view |
| `base44/` | Base44 backend function, its bundle and JSX components |
| `components/dispatch/` | Dispatch map (react-leaflet) |
| `lib/deduction.ts` | Deduction formula, safe harbor, 15% cap and carryforward, disclaimer |
| `lib/surplus.ts` | Deduction per item, food-safety holds, totals and cap room for one entry |
| `lib/matching.ts` | Batches, hard filters, scoring, compost fallback, hand-off to routing |
| `lib/plan.ts` | Step 6: logged surplus → matching → routing → dispatch view for one day |
| `lib/routing.ts`, `lib/osrm.ts` | PDPTW solver and OSRM road times |
| `lib/dispatch.ts`, `lib/manifest.ts` | Map view and carrier manifests |
| `lib/traffic.ts` | Traffic-aware travel times (Google Routes, TomTom) |
| `lib/drivers.ts`, `lib/orders.ts`, `lib/volunteer.ts` | Driver offers and pay, three-party handoff, volunteer hours |
| `lib/forecast.ts`, `lib/calendar.ts` | Surplus forecasts and year-end outlook |
| `lib/adapters.ts`, `lib/contracts.ts`, `lib/sources/` | Real records → routing input; DataSF, geocoding |
| `lib/records.ts`, `lib/filing.ts` | Donation records, Form 8283, SB 1383, CFO projection, filing guide |
| `lib/types.ts` | Shared data model for every track |
| `lib/store.ts` | Logged entries in the browser (stand-in for a database) |
| `lib/demo.ts` | Loads the demo seed data for the app |
| `scripts/` | DataSF fetch, matching demo, route planning, demo history |
| `tests/`, `lib/*.test.ts` | Unit tests (`npm test`) |
| `data/` | Seed data, described below |

## Data

| File | Source | Real or synthetic |
|---|---|---|
| `sf-restaurants.json` | DataSF Registered Business Locations (`g8m3-pdis`) joined to Health Inspections 2023–present (`tvy3-wexg`) | Real: 4,273 open SF restaurants, caterers, contract food service, grocery stores, specialty markets and grocery wholesalers |
| `demo-restaurants.json` | 46 of the above, with a few flagged by inspections | Real |
| `group.json` | A 12-location restaurant group with tax profile and year-to-date donations | Synthetic account; real locations |
| `grocery-group.json` | Two Safeways, a large market, two Bayview wholesalers and a butcher | Synthetic account; real locations |
| `menu.json` | Restaurant menu items and grocery products with prices and costs, standing in for POS data | Synthetic |
| `receivers.json` | 13 SF meal programs, shelters and the food bank, plus ExtraFood as a carrier | Real names and addresses; hours, capacity, fees and rules are demo values |
| `scenario-tonight.json` | Saturday close at Homey Kitchen, for the matching demo | Synthetic |
| `scenario-grocery.json` | Monday morning pull at Safeway #909 | Synthetic |
| `history.json` | Three months of donations for the demo group, used by `/record` and `/cfo` | Synthetic; fictional receivers; every page is stamped "demo" |
| `history-grocery.json` | Three months of morning pulls for the grocery account | Synthetic, same as above |
| `fleet.json` | Vehicles for the pickup plan | Synthetic; receivers' vans named after real receivers |
| `receiver-candidates.json` | SF charitable feeding operations from DPH permits | Real locations; hours and rules unverified |
| `tests/fixtures/routing-input.json` | Routing test input | Synthetic, tests only |

Notes on the DataSF data:

- Use `data.sf.gov`. The old `data.sfgov.org` domain stopped working after Nov. 20, 2026.
- Since Prop M, the business registry's NAICS column is `self_reported_naics_code`. Codes are
  self-reported and unverified, so expect some misclassified entries (coffee shops listed as
  grocers, for example). The demo's grocers are also checked against their health permit type:
  supermarket permits first, the likely SB 1383 Tier 1 stores, and wholesale food market
  permits for wholesalers.
- Grocery codes included: 445110 and 445100 (grocery stores), 445230 and 445240 (produce and
  meat markets), 424410 and 424490 (grocery wholesalers). Liquor and convenience stores are left out.
- The current inspection dataset has Pass, Conditional Pass and Closure statuses but no
  violation details. Restaurants are matched to inspections by address and name, and about
  900 have no match.

Receiver rules are modeled on the
[SF Environment food recovery list](https://www.sfenvironment.org/files/food_recovery_and_food_waste_prevention_resources_2022_11_11.pdf)
and the SF-Marin Food Bank's published donation rules. Confirm them with each organization
before going live.

## Known limitations

- Matching scores each batch as its own trip. The router combines batches going the same
  way, but matching doesn't credit that yet.
- Capacity is tracked per receiver for one day, not per delivery day.
- The pickup plan routes one day at a time with straight-line travel estimates. Batches that
  wait for a receiver's next opening aren't routed until that day's plan.
- Carrier hand-offs are booking requests to send, not live bookings. ExtraFood's fee, hours
  and lead time are demo values; real carrier rules (service areas, free tiers) need each
  carrier's input.
- Past-date (best-by) food isn't checked yet. Some receivers refuse it and some states restrict it.
- Logged entries live in the browser's localStorage. There's no backend, auth or POS integration yet.

## Roadmap

POS and inventory integrations for real prices and costs, real donation history and
EINs in place of the demo data, e-signature for receiver acknowledgments, and multi-state compliance.

## Sources

- 26 U.S.C. §170(e)(3) and 26 C.F.R. §1.170A-4A (enhanced deduction)
- One Big Beautiful Bill Act, P.L. 119-21 (2026 floors)
- Bill Emerson Good Samaritan Food Donation Act and the Food Donation Improvement Act (liability protection)
- FDA Food Code (cold holding at 41°F or below, hot holding at 135°F or above)
- [Form 8283 instructions](https://www.irs.gov/instructions/i8283) (Rev. 12/2025), Form 1120 instructions (line 19), 26 C.F.R. §1.170A-13
- FTB Form 100 instructions, line 14 (California corporate charitable deduction)
- California SB 1383 (14 CCR §18982, §18991.3, §18991.4) and [SF Environment's SB 1383 page](https://sfenvironment.org/SB-1383)
- [DataSF](https://data.sf.gov) Registered Business Locations and Health Inspections
- [ReFED](https://refed.org) surplus food estimates
