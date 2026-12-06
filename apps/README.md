# Direkt on Base44: two apps, two domains

| App | Folder | Who uses it | Visibility | Pages |
|---|---|---|---|---|
| **Direkt HQ** | `apps/hq` | Direkt staff, a client's CFO, anyone with the link | public (no sign-in) | Overview, Deduction engine, CFO forecast, Master map |
| **Direkt** | `apps/client` | Donors (restaurants and grocers), receivers (food programs, the food bank, carriers), drivers | public (anyone can sign in) | Log surplus, Pickup plan, Records, Receiving, Restaurant, Food program, Driver |

Each folder is a complete Base44 project (Vite + React frontend, backend functions, entities). Each one is
its own Base44 app with its own address, so in the demo HQ and the client app sit on separate domains,
for example `direkthq.base44.app` and `direktsf.base44.app`. Base44 picks the subdomain from the app name;
custom domains can be added in each app's settings.

## Deployed (Clara's Base44 workspace, "ccestone's Workspace")

| App | Address | Dashboard |
|---|---|---|
| Direkt HQ | https://direkthq.base44.app | https://app.base44.com/apps/6b14955166f6e19cc072c5f6/editor/workspace/overview |
| Direkt | https://direktsf.base44.app | https://app.base44.com/apps/6b14956ea24413d81630aee1/editor/workspace/overview |

To create them again elsewhere, `base44 link --create --workspace <id>` takes the workspace id from `npx base44 workspace list`.

## What each app does

**Direkt HQ** (public: anyone can open it; everything shown is demo data)
- **Deduction engine** (`#/upload`): upload a CSV (or JSON) of surplus items, one row per item, and it runs the
  deduction engine, matching and routing (`lib/upload.ts` → `planDay`) in the browser. Shows the itemized list with
  each item's FMV, basis, deduction and where it goes (receiver, compost or held back), totals per account against
  the 15% limit, and the routes per day; downloads the itemized CSV. It also takes the SB 1383 monthly report
  from the client's Records page and traces every row back to the donation records behind it, checks pounds and
  collections, and itemizes their deductions. "Download template" gives the column layout.
- **Interest list** (`#/interest`, not in the menu) still needs a signed-in user: the `direkt-dispatch`
  function refuses anonymous calls, so registrations' contact details stay private.
- **CFO forecast** (`#/cfo`), for the restaurant group or the grocery account: next 12 months of deductions for the group, with a p10–p90 range per location,
  and the tax year against the 15% limit, with federal and California savings. It runs the `cfoForecast`
  action live in the `direkt-dispatch` function; if that can't run, it shows the snapshot built with the app
  and says so. PDF (print) and CSV download.
- **Master map** (`#/map`), the master key: every SF food business from DataSF (4,000+), the group's
  locations, all receivers, receiver candidates and tonight's routes, with toggles for each layer and a search box.

**Direkt (client)**
- **Log surplus** (`#/log`): restaurants and grocers log what's left and see the deduction per item, the
  food-safety hold and room under the 15% limit. Saved per signed-in user by the `direkt-donor` function
  (entity `SurplusLog`, no browser access); in a local preview it falls back to the browser and says so.
- **Pickup plan** (`#/plan`): Step 6 for one day: matching, routes on the demo fleet, and the dispatch map.
- **Records** (`#/records`): donation records for either demo account, with Form 8283, SB 1383 and
  line-item CSVs.
- **Receiving** (`#/receiving`): for every receiver type. Meal programs and shelters see deliveries and
  arrival times, the food bank sees its truck's free pickups, and carriers such as ExtraFood see booking
  requests to collect at the donor. Each shows its rules and how much capacity the day uses.
- These screens run `lib/` in the browser through `src/lib/direkt-web.js`, which `npm run build:apps`
  bundles from `base44/src/direkt-web.ts`. Demo receivers only see what's logged in the signed-in
  account plus the demo days; sharing donors' entries with receivers needs a server-side view (next step).
- **Start tonight's demo** plans a demo night and posts offers to drivers.
- **Driver**: accept an offer, check in, show the pickup code, confirm weight and temperature, enter the delivery PIN.
- **Restaurant**: see who's coming, enter the driver's code to release the food.
- **Food program**: see what's coming and the delivery PIN to give the driver.
- The three portals share one night through the `direkt-demo` function. The night, including every code, is
  kept in the `DemoNight` entity, which no browser can read (`rls: read/write false`). Each portal only gets
  its own view: the restaurant never sees the PIN, and the driver never sees it either.

## Deploy (Clara)

Needs Node 20+ and a Base44 account. Run it from the repo root:

```sh
npm install
npm run build:apps            # rebuilds the backend bundle and copies it + data into both apps
npx base44 login              # once, in the browser

cd apps/hq
npm install
npx base44 link               # choose "create a new project" → name it "Direkt HQ"
npx base44 deploy             # functions, entities and the site
cd ../client
npm install
npx base44 link               # create a new project → "Direkt"
npx base44 deploy
```

`base44 link` writes `base44/.app.jsonc` (the app id). It's in `.gitignore`; don't commit it.

After deploying:
1. HQ is public, so there's nobody to invite. Only the interest list asks for a sign-in.
2. **Optional, live traffic for routing**: `npx base44 secrets set GOOGLE_MAPS_API_KEY=...` (or `TOMTOM_API_KEY`)
   in `apps/hq`. It's billed per matrix element by the provider.
3. **Run the demo**: open the client app, sign in, press *Start tonight's demo*, then open Driver, Restaurant
   and Food program in three tabs (or three phones) and play the night through.

## Updating

When `lib/` or `base44/src/` changes, run `npm run build:apps` from the repo root, then `npx base44 deploy`
in each app. Both apps get the same `base44/shared/direkt-dispatch.js` bundle; nothing in an app imports
from outside its own folder, because Base44 deploys each app on its own.

## Demo data

Everything here is demo data and labeled as such: the donation history behind the CFO forecast is synthetic,
tonight's routes and the client demo night come from the routing test scenario, and receiver rules are demo
values. The restaurants on the master map are real (DataSF).
