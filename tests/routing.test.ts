import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routingCoords, solveRoutes, parseTime } from "../lib/routing.ts";
import { haversineMatrix } from "../lib/osrm.ts";
import { supplierManifest, routesToCSV } from "../lib/manifest.ts";
import type { RoutePlan, RoutingInput } from "../lib/types.ts";

const input: RoutingInput = JSON.parse(readFileSync(new URL("../data/sf-routing-sample.json", import.meta.url), "utf8"));
const matrix = haversineMatrix(routingCoords(input)); // offline, deterministic

function assertFeasible(plan: RoutePlan, inp: RoutingInput) {
  const jobs = new Map(inp.jobs.map((j) => [j.id, j]));
  const seen = new Set<string>();
  for (const r of plan.routes) {
    const veh = inp.vehicles.find((v) => v.id === r.vehicleId)!;
    const picked = new Map<string, number>();
    let load = 0;
    for (const s of r.stops) {
      const job = jobs.get(s.jobId)!;
      const w = s.type === "pickup" ? job.pickupWindow : job.dropoffWindow;
      assert.ok(s.serviceStartMin >= parseTime(w.start) - 1e-6, `${s.jobId} ${s.type} before window`);
      assert.ok(s.serviceStartMin <= parseTime(w.end) + 1e-6, `${s.jobId} ${s.type} after window`);
      if (s.type === "pickup") {
        load += job.lbs;
        picked.set(job.id, s.departMin);
        if (job.temp === "cold") assert.ok(veh.canCarry.cold, `${job.id} cold on ${veh.id}`);
        if (job.temp === "hot") assert.ok(veh.canCarry.hot, `${job.id} hot on ${veh.id}`);
      } else {
        assert.ok(picked.has(job.id), `${job.id} dropped before pickup`);
        if (job.maxRideMinutes) assert.ok(s.serviceStartMin - picked.get(job.id)! <= job.maxRideMinutes + 1e-6);
        if (veh.allowedDropoffSiteIds) assert.ok(veh.allowedDropoffSiteIds.includes(job.dropoffSiteId));
        load -= job.lbs;
        seen.add(job.id);
      }
      assert.ok(load <= veh.capacityLbs, `${veh.id} over capacity`);
      assert.equal(s.loadAfterLbs, load);
    }
    assert.equal(load, 0);
    assert.ok(r.stops.at(-1)!.departMin <= parseTime(veh.shift.end) + 1e-6, `${veh.id} past shift`);
  }
  for (const u of plan.unassigned) assert.ok(!seen.has(u.jobId));
  assert.equal(seen.size + plan.unassigned.length, inp.jobs.length);
}

test("sample plan respects every constraint", () => {
  const plan = solveRoutes(input, matrix, { timeLimitMs: 1500 });
  assertFeasible(plan, input);
});

test("chowder to Booker T. can't make it before receiving closes", () => {
  const plan = solveRoutes(input, matrix, { timeLimitMs: 1500 });
  assert.deepEqual(plan.unassigned.map((u) => u.jobId), ["job-6"]);
  assert.match(plan.unassigned[0].reason, /stops receiving/);
  assert.equal(plan.totals.jobsRouted, 7);
});

test("cold chicken and the 300 lb load ride the reefer", () => {
  const plan = solveRoutes(input, matrix, { timeLimitMs: 1500 });
  const reefer = plan.routes.find((r) => r.vehicleId === "veh-reefer-1")!;
  const jobsOnReefer = new Set(reefer.stops.map((s) => s.jobId));
  assert.ok(jobsOnReefer.has("job-2") && jobsOnReefer.has("job-3"));
});

test("same seed, same plan", () => {
  const a = solveRoutes(input, matrix, { iterations: 500, timeLimitMs: 10_000 });
  const b = solveRoutes(input, matrix, { iterations: 500, timeLimitMs: 10_000 });
  assert.deepEqual(
    a.routes.map((r) => r.stops.map((s) => s.jobId + s.type)),
    b.routes.map((r) => r.stops.map((s) => s.jobId + s.type)),
  );
});

test("losing a vehicle re-plans without breaking constraints", () => {
  const without = { ...input, vehicles: input.vehicles.filter((v) => v.id !== "veh-vol-a") };
  const plan = solveRoutes(without, haversineMatrix(routingCoords(without)), { timeLimitMs: 1500 });
  assertFeasible(plan, without);
});

test("no refrigerated vehicle → cold batches unrouted with a clear reason", () => {
  const noCold = { ...input, vehicles: input.vehicles.map((v) => ({ ...v, canCarry: { ...v.canCarry, cold: false } })) };
  const plan = solveRoutes(noCold, haversineMatrix(routingCoords(noCold)), { timeLimitMs: 1000 });
  const cold = plan.unassigned.filter((u) => u.temp === "cold");
  assert.equal(cold.length, 3);
  for (const u of cold) assert.match(u.reason, /refrigerated/);
});

test("supplier manifest only shows that supplier's pickups", () => {
  const plan = solveRoutes(input, matrix, { timeLimitMs: 1000 });
  const m = supplierManifest(plan, ["sup-soma"]);
  assert.ok(m.pickups.length >= 2);
  assert.ok(m.pickups.every((p) => p.siteName.includes("SoMa")));
  const csv = routesToCSV(plan.routes);
  assert.ok(csv.startsWith("carrier,vehicle,"));
});
