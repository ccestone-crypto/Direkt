# Direkt

**Surplus food routing for San Francisco restaurants, with deductions a CPA can sign off on.**

A restaurant manager logs tonight's surplus. Direkt then:

1. calculates the enhanced tax deduction for every item
2. decides where each batch should go: a meal program, a shelter, the food bank, or compost
3. plans the pickup route and shows it on a map
4. produces a donation record ready for an accountant

Pickup apps like MealConnect, Goodr and Replate move food. Direkt makes the deduction
defensible and decides where each batch should go, including saying "not worth the trip"
when a pickup would cost more than it's worth.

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
| 6. Integration | Logging surplus runs matching, then routing, then updates the map | | Next |
| 7. Record and CFO view | Printable donation record, Form 8283 support, SB 1383 table, annual rollup | | To do |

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
npm run matching:demo    # seed scenario: 5 batches donated, 2 croissants composted
npm run routing:demo     # live OSRM run → out/map.html, manifest.csv, carrier-packets.txt
npm run routing:offline  # same, with straight-line estimates instead of the network
npm run fetch:restaurants -- --demo 40   # refresh restaurant data from DataSF
```

### Try the demo

On `/restaurant`:

1. Pick **Homey Kitchen**, add a few menu items, and watch the donation ticket total the deduction.
2. Turn on the **25% safe harbor** to see the deduction drop to half the menu price.
3. Switch to **New Delhi Restaurant**. It had an inspection closure in the last 12 months,
   so its prepared food is held back and earns no deduction, while produce and bakery still go out.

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

**Hard filters.** The receiver takes the category, has cold storage for chilled food, has
room tonight, and can receive the food before it spoils (3 hours for hot food, 24 for cold
prepared food and raw protein, 48 for produce and bread). Long-lasting food may wait for a
receiver to open, such as produce held for the food bank on Monday morning.

**Score, in dollars.**

```
score = deduction × marginal rate − (trip fee + miles × cost per mile) + need + reliability − wait
```

Distances are straight-line × 1.3 for matching. The router refines them with real road times.

**Compost fallback.** If no receiver passes, or the best score isn't above zero, the batch is
composted on site with the reason, for example: *"Not worth the trip. The best option is
1.3 mi away: $6.91 to get there for $1.18 in tax savings."* Compost isn't a charitable gift,
so the batch earns no deduction.

**Food safety.** A restaurant with a health inspection closure or conditional pass in the
last 12 months can't send prepared food. That food is composted, not routed.

`toRoutingJobs` and `toRoutingSites` hand donated batches to the router.

## Routing

`lib/routing.ts` solves pickup-and-delivery routing with time windows (PDPTW) over a mixed
fleet (volunteer cars, refrigerated couriers, receiver vans), using live OpenStreetMap road
times from OSRM. `lib/manifest.ts` turns a plan into the supplier's view: pickups per site,
one packet per carrier (CSV and printable text), and GeoJSON for the map.

The lib files have no dependencies and also run in Deno (Base44 backend functions).

## Dispatch map

`lib/dispatch.ts` turns a plan into the dispatch view: one pin per site, colored by kind
(restaurant orange, receiver or meal program blue, pantry or food bank green), and one line
per vehicle route through its stops (road geometry from OSRM, dashed when it's a
straight-line estimate). A receiver counts as a pantry when its site has
`receiverType: "pantry"`, or when its name says "pantry" or "food bank".

`components/dispatch/DispatchMap.tsx` draws it with react-leaflet. Clicking a route or its
legend entry highlights it, and clicking a pin lists that site's stops (ETA, vehicle, lbs,
temperature, batch).

```tsx
// Next.js: Leaflet breaks under server rendering, so use the dynamic(..., { ssr: false }) wrapper
import DispatchMap from "@/components/dispatch/DispatchMap.next";

// Base44 / Vite (client-only already): import the component directly
import DispatchMap from "./components/dispatch/DispatchMap";

<DispatchMap view={buildDispatchView(plan, input.sites)} height={560} />
```

The host app needs `leaflet`, `react-leaflet` (v4 on React 18, v5 on React 19), `react` and
`react-dom`. `npm run routing:demo` also writes `out/dispatch.json`, a ready-made view for
building the UI against.

## Project layout

| Path | What it holds |
|---|---|
| `app/restaurant/` | Surplus entry screen (Next.js) |
| `components/dispatch/` | Dispatch map (react-leaflet) |
| `lib/deduction.ts` | Deduction formula, safe harbor, 15% cap and carryforward, disclaimer |
| `lib/surplus.ts` | Deduction per item, food-safety holds, totals and cap room for one entry |
| `lib/matching.ts` | Batches, hard filters, scoring, compost fallback, hand-off to routing |
| `lib/routing.ts`, `lib/osrm.ts` | PDPTW solver and OSRM road times |
| `lib/dispatch.ts`, `lib/manifest.ts` | Map view and carrier manifests |
| `lib/types.ts` | Shared data model for every track |
| `lib/store.ts` | Logged entries in the browser (stand-in for a database) |
| `lib/demo.ts` | Loads the demo seed data for the app |
| `scripts/` | DataSF fetch, matching demo, routing demo |
| `tests/`, `lib/*.test.ts` | Unit tests (`npm test`) |
| `data/` | Seed data, described below |

## Data

| File | Source | Real or synthetic |
|---|---|---|
| `sf-restaurants.json` | DataSF Registered Business Locations (`g8m3-pdis`) joined to Health Inspections 2023–present (`tvy3-wexg`) | Real: 3,601 open SF restaurants, caterers and food service contractors |
| `demo-restaurants.json` | 40 of the above, with a few flagged by inspections | Real |
| `group.json` | A 12-location restaurant group with tax profile and year-to-date donations | Synthetic |
| `menu.json` | Menu prices and costs, standing in for POS data | Synthetic |
| `receivers.json` | 13 SF meal programs, shelters and the food bank | Real names and addresses; hours, capacity and rules are demo values |
| `scenario-tonight.json` | Saturday close at Homey Kitchen, for the matching demo | Synthetic |
| `sf-routing-sample.json` | Routing demo: suppliers, receivers, vehicles, jobs | Mixed; see the file's note |

Notes on the DataSF data:

- Use `data.sf.gov`. The old `data.sfgov.org` domain stopped working after Nov. 20, 2026.
- Since Prop M, the business registry's NAICS column is `self_reported_naics_code`. Codes are
  self-reported and unverified, so expect some misclassified entries.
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
- Capacity is tracked per receiver for one night, not per delivery day.
- Logged entries live in the browser's localStorage. There's no backend, auth or POS integration yet.

## Roadmap

POS and inventory integrations for real prices and costs, a CPA export with Form 8283
support, multi-state compliance, and day-ahead surplus forecasting so receivers know
what's coming.

## Sources

- 26 U.S.C. §170(e)(3) and 26 C.F.R. §1.170A-4A (enhanced deduction)
- One Big Beautiful Bill Act, P.L. 119-21 (2026 floors)
- Bill Emerson Good Samaritan Food Donation Act and the Food Donation Improvement Act (liability protection)
- FDA Food Code (cold holding at 41°F or below, hot holding at 135°F or above)
- California SB 1383 and [SF Environment's SB 1383 page](https://sfenvironment.org/SB-1383)
- [DataSF](https://data.sf.gov) Registered Business Locations and Health Inspections
- [ReFED](https://refed.org) surplus food estimates
