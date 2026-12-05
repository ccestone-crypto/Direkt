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
