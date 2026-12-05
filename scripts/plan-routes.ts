// Plan tonight's routes from real records, and optionally create driver offers.
//
//   node scripts/plan-routes.ts --records path/to/records.json [--drivers path/to/drivers.json] [--offline]
//                                [--traffic google|tomtom]   (key in GOOGLE_MAPS_API_KEY / TOMTOM_API_KEY)
//
// records.json = BuildInputArgs from lib/adapters.ts:
//   { serviceDate, restaurants, receivers, batches, matches, vehicles? }
//   - restaurants: entries from data/sf-restaurants.json (Track A)
//   - receivers:   hand-converted SF Environment / HSA entries (validated)
//   - batches:     tonight's logged surplus (Track A entry form)
//   - matches:     Track B's matching output
// drivers.json = Driver[] (lib/drivers.ts): people who are online tonight.
//
// Writes out/plan.json, out/routes.geojson, out/manifest.csv, out/carrier-packets.txt
// out/dispatch.json (for the dispatch map) and out/offers.json (with --drivers). There is no built-in sample data.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildRoutingInput } from "../lib/adapters.ts";
import type { BuildInputArgs } from "../lib/adapters.ts";
import { planRoutes, routingCoords } from "../lib/routing.ts";
import { buildMatrix, haversineMatrix } from "../lib/osrm.ts";
import { carrierPacketText, planToGeoJSON, routesToCSV, supplierManifest } from "../lib/manifest.ts";
import { buildDispatchView } from "../lib/dispatch.ts";
import { validateReceivers } from "../lib/sources/receivers.ts";
import { dispatch, newDispatchState } from "../lib/drivers.ts";
import type { Driver } from "../lib/drivers.ts";
import type { Matrix, RoutingInput } from "../lib/types.ts";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const recordsPath = arg("--records");
const driversPath = arg("--drivers");
const offline = argv.includes("--offline");
const trafficProvider = arg("--traffic") as "google" | "tomtom" | undefined;
if (trafficProvider && trafficProvider !== "google" && trafficProvider !== "tomtom") {
  console.error('--traffic must be "google" or "tomtom"');
  process.exit(1);
}
if (!recordsPath) {
  console.error("Usage: node scripts/plan-routes.ts --records records.json [--drivers drivers.json] [--offline]");
  process.exit(1);
}

const records: BuildInputArgs = JSON.parse(await readFile(recordsPath, "utf8"));
const { receivers, errors } = validateReceivers(records.receivers);
if (errors.length) {
  console.error("Receiver records have problems:\n  " + errors.join("\n  "));
  process.exit(1);
}
const { input, issues } = buildRoutingInput({ ...records, receivers });
for (const i of issues) console.warn(`[skip] ${i.kind} ${i.id}: ${i.message}`);
if (input.jobs.length === 0) {
  console.error("No routable batches. Check the issues above.");
  process.exit(1);
}

const traffic = trafficProvider && !offline
  ? {
      provider: trafficProvider,
      apiKey: process.env[trafficProvider === "google" ? "GOOGLE_MAPS_API_KEY" : "TOMTOM_API_KEY"] ?? "",
      serviceDate: records.serviceDate,
    }
  : undefined;

const drivers: Driver[] = driversPath ? JSON.parse(await readFile(driversPath, "utf8")) : [];
const out = new URL("../out/", import.meta.url);
await mkdir(out, { recursive: true });

if (drivers.length) {
  // Driver mode: plan over online drivers + fleet partners and create offers.
  const state = await dispatch(newDispatchState({ serviceDate: records.serviceDate, input, drivers }), { geometry: !offline, traffic });
  await writeFile(new URL("offers.json", out), JSON.stringify(state, null, 2));
  for (const o of state.offers) {
    const who = o.driverId ? `driver ${o.driverId}: pay $${o.pay!.total} (${o.pay!.miles} mi, ${o.pay!.minutes} min, ${o.pay!.lbs} lbs)` : `fleet ${o.vehicleId}`;
    console.log(`${o.id}  ${who}  supplier fee $${o.supplierFee}`);
  }
  for (const u of state.unassigned) console.log(`NOT ROUTED ${u.batchId}: ${u.reason}`);
  console.log("Wrote out/offers.json");
} else {
  if (input.vehicles.length === 0) {
    console.error("No vehicles: pass --drivers or include fleet vehicles in records.vehicles");
    process.exit(1);
  }
  const matrix = offline ? haversineMatrix(routingCoords(input)) : await cachedMatrix(input);
  const plan = await planRoutes(input, { matrix, geometry: !offline, traffic });
  if (plan.traffic) console.log(`Travel times: live ${plan.traffic.provider} traffic, ${plan.traffic.samples} departure samples every ${plan.traffic.stepMin} min`);
  else if (traffic) console.warn(`Traffic unavailable (${plan.trafficError}); used free-flow road times × trafficFactor`);
  const manifest = supplierManifest(plan);
  console.log(carrierPacketText(manifest));
  await writeFile(new URL("plan.json", out), JSON.stringify(plan, null, 2));
  await writeFile(new URL("routes.geojson", out), JSON.stringify(planToGeoJSON(plan), null, 2));
  await writeFile(new URL("manifest.csv", out), routesToCSV(plan.routes));
  await writeFile(new URL("carrier-packets.txt", out), carrierPacketText(manifest));
  await writeFile(new URL("dispatch.json", out), JSON.stringify(buildDispatchView(plan, input.sites), null, 2));
  console.log("Wrote out/plan.json, out/routes.geojson, out/manifest.csv, out/carrier-packets.txt, out/dispatch.json");
}

/** Road matrices are cached per set of locations so re-runs don't hit OSRM again. */
async function cachedMatrix(inp: RoutingInput): Promise<Matrix> {
  const coords = routingCoords(inp);
  const key = createHash("sha1").update(JSON.stringify(coords)).digest("hex").slice(0, 12);
  const file = new URL(`matrix-${key}.json`, out);
  if (existsSync(file)) return { ...JSON.parse(await readFile(file, "utf8")), source: "cached" };
  const m = await buildMatrix(coords);
  if (m.source === "osrm") await writeFile(file, JSON.stringify(m));
  return m;
}
