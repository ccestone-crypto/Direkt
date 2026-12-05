// Prepares the two Base44 apps for deploy. Each app must be self-contained (Base44 builds and
// deploys it from its own folder), so this copies the shared pieces in and generates its data.
//
//   npm run build:base44 && node scripts/build-base44-apps.ts
//
//   apps/hq      Direkt HQ (internal): CFO forecast + master map of every restaurant, receiver and route
//   apps/client  Direkt (clients): restaurant (supply), food program (demand), driver (transport)

import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { buildAllRecords, cfoForecast, type DonationHistory, type DonorProfile } from "../lib/records.ts";
import { haversineMatrix } from "../lib/osrm.ts";
import { routingCoords, solveRoutes } from "../lib/routing.ts";
import { buildDispatchView } from "../lib/dispatch.ts";
import type { Restaurant, RoutingInput } from "../lib/types.ts";

const root = new URL("../", import.meta.url);
const at = (p: string) => new URL(p, root);
const json = async (p: string) => JSON.parse(await readFile(at(p), "utf8"));
const write = async (p: string, v: unknown) => {
  await mkdir(new URL(".", at(p)), { recursive: true });
  await writeFile(at(p), typeof v === "string" ? v : JSON.stringify(v));
};

// ---- shared code into both apps ----
for (const app of ["hq", "client"]) {
  await cp(at("apps/_common/"), at(`apps/${app}/`), { recursive: true });
  await cp(at("base44/shared/direkt-dispatch.js"), at(`apps/${app}/base44/shared/direkt-dispatch.js`));
  await cp(at("base44/shared/direkt-dispatch.d.ts"), at(`apps/${app}/base44/shared/direkt-dispatch.d.ts`));
}
await cp(at("base44/web/components/dispatch/"), at("apps/hq/src/components/dispatch/"), { recursive: true });
await cp(at("base44/functions/direkt-dispatch/entry.ts"), at("apps/hq/base44/functions/direkt-dispatch/entry.ts"));

// ---- HQ data ----
const group = await json("data/group.json");
const all: Restaurant[] = (await json("data/sf-restaurants.json")).restaurants;
const demo: Restaurant[] = (await json("data/demo-restaurants.json")).restaurants;
const groupLocs = (group.locationIds as string[]).map((id) => demo.find((r) => r.id === id)!);
const history: DonationHistory = await json("data/history.json");
const donor: DonorProfile = {
  legalName: group.name, ein: null, entityType: group.entityType, taxYear: group.taxYear,
  taxableIncome: group.taxableIncome, marginalRate: group.marginalRate, carryforwards: group.carryforwards,
};
const locations = groupLocs.map((l) => ({ id: l.id, name: l.name, address: l.address, lat: l.lat, lng: l.lng }));

// Every SF food business from Track A, slimmed for the map.
const slim = all
  .filter((r) => typeof r.lat === "number" && typeof r.lng === "number")
  .map((r) => ({ id: r.id, n: r.name, a: r.address, nb: r.neighborhood, la: +r.lat!.toFixed(5), lo: +r.lng!.toFixed(5), s: r.segment, sf: r.safety }));
const receiverFile = await json("data/receivers.json");
const receivers = (receiverFile.receivers as any[]).map((r) => ({ id: r.id, name: r.name, type: r.type, address: r.address, lat: r.lat, lng: r.lng }));
const candidates = (await json("data/receiver-candidates.json")).candidates
  .filter((c: any) => typeof c.lat === "number")
  .map((c: any) => ({ id: c.id, name: c.name, type: "candidate", address: c.address, lat: c.lat, lng: c.lng }));

// Tonight's routes for the master map: the routing demo night, solved offline so the build is deterministic.
const input: RoutingInput = await json("tests/fixtures/routing-input.json");
const plan = solveRoutes(input, haversineMatrix(routingCoords(input)), { timeLimitMs: 1500 });
const tonight = buildDispatchView(plan, input.sites);

// Snapshot of the CFO forecast, shown if the backend can't be reached (local preview, not signed in).
const snapshot = cfoForecast(buildAllRecords(history, { donor, locations }), history, donor, locations);

await write("apps/hq/public/data/restaurants.json", { source: "DataSF (data/sf-restaurants.json)", restaurants: slim });
await write("apps/hq/public/data/receivers.json", { note: receiverFile._note, receivers, candidates });
await write("apps/hq/public/data/group.json", { name: group.name, locationIds: group.locationIds, donor, locations });
await write("apps/hq/public/data/history.json", history);
await write("apps/hq/public/data/tonight.json", { demo: true, note: "Routing demo night (tests/fixtures), solved offline", view: tonight });
await write("apps/hq/public/data/cfo-snapshot.json", { builtAt: new Date().toISOString(), forecast: snapshot });

// ---- client data: the demo night the three portals share ----
await write("apps/client/base44/functions/direkt-demo/demo-night.json", { serviceDate: "2026-12-05", input });
await write("apps/client/public/data/sites.json", {
  sites: input.sites.map((s) => ({ id: s.id, name: s.name, kind: s.kind, address: s.address })),
  vehicles: input.vehicles.map((v) => ({ id: v.id, label: v.label, type: v.type, carrier: v.carrier })),
});

console.log(`HQ: ${slim.length} restaurants, ${receivers.length} receivers + ${candidates.length} candidates, ${tonight.routes.length} routes tonight`);
console.log(`CFO snapshot: next 12 months p50 $${Math.round(snapshot.total.p50).toLocaleString()}`);
console.log("Client: demo night with", input.jobs.length, "batches and", input.vehicles.length, "vehicles");
