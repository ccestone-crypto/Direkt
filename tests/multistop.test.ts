import { test } from "node:test";
import assert from "node:assert/strict";
import { solveRoutes, routingCoords } from "../lib/routing.ts";
import { haversineMatrix } from "../lib/osrm.ts";
import { confirmStop, dispatch, newDispatchState, respondToOffer, startTrip } from "../lib/drivers.ts";
import type { Driver } from "../lib/drivers.ts";
import { acceptAddOn, proposeAddOn } from "../lib/stacking.ts";
import type { Job, RoutingInput, Site, Vehicle } from "../lib/types.ts";

// Test fixtures only: four restaurants a few blocks apart in SoMa, one meal program in the Tenderloin.
const sites: Site[] = [
  { id: "r1", kind: "supplier", name: "R1", address: "a", lat: 37.7837, lng: -122.402 },
  { id: "r2", kind: "supplier", name: "R2", address: "b", lat: 37.7829, lng: -122.4045 },
  { id: "r3", kind: "supplier", name: "R3", address: "c", lat: 37.7815, lng: -122.4005 },
  { id: "r4", kind: "supplier", name: "R4", address: "d", lat: 37.7801, lng: -122.4031 },
  { id: "m1", kind: "receiver", name: "M1", address: "e", lat: 37.7822, lng: -122.413 },
];
const job = (id: string, from: string, lbs = 30, over: Partial<Job> = {}): Job => ({
  id, batchId: `B-${id}`, description: "trays", pickupSiteId: from, dropoffSiteId: "m1", lbs, temp: "ambient",
  pickupWindow: { start: "20:00", end: "21:30" }, dropoffWindow: { start: "20:00", end: "23:00" }, ...over,
});
const car = (id: string, over: Partial<Vehicle> = {}): Vehicle => ({
  id, label: id, type: "gig_car", carrier: "test", start: { label: "SoMa", lat: 37.7785, lng: -122.405 },
  shift: { start: "20:00", end: "23:30" }, capacityLbs: 200, canCarry: { hot: true, cold: true },
  costPerMile: 0.75, costPerHour: 12, fixedCost: 3, maxStops: 6, ...over,
});

test("one driver chains nearby pickups instead of four separate trips", () => {
  const input: RoutingInput = { sites, vehicles: ["a", "b", "c", "d"].map((x) => car(x)), jobs: ["r1", "r2", "r3", "r4"].map((r, i) => job(`j${i}`, r)) };
  const plan = solveRoutes(input, haversineMatrix(routingCoords(input)), { timeLimitMs: 800 });
  assert.equal(plan.totals.jobsRouted, 4);
  assert.equal(plan.totals.vehiclesUsed, 1, "should batch onto one car");
  const r = plan.routes[0];
  // 4 pickups, then a single visit to the meal program for all 4 drop-offs
  assert.deepEqual(r.stops.map((s) => s.type), ["pickup", "pickup", "pickup", "pickup", "dropoff", "dropoff", "dropoff", "dropoff"]);
  assert.equal(r.physicalStops, 5);
  assert.deepEqual(r.stops.slice(4).map((s) => s.sameVisit), [false, true, true, true]);
  // versus each batch on its own trip
  const solo = ["r1", "r2", "r3", "r4"].map((rr, i) => {
    const one: RoutingInput = { sites, vehicles: [car("x")], jobs: [job(`s${i}`, rr)] };
    return solveRoutes(one, haversineMatrix(routingCoords(one)), { timeLimitMs: 200 }).totals;
  });
  assert.ok(plan.totals.miles < solo.reduce((a, t) => a + t.miles, 0) * 0.6);
  assert.ok(plan.totals.costUsd < solo.reduce((a, t) => a + t.costUsd, 0) * 0.6);
});

test("batches at the same address are one visit with short extra handling", () => {
  const input: RoutingInput = { sites, vehicles: [car("a", { maxStops: 2 })], jobs: [job("x1", "r1"), job("x2", "r1"), job("x3", "r1")] };
  const plan = solveRoutes(input, haversineMatrix(routingCoords(input)), { timeLimitMs: 500 });
  assert.equal(plan.totals.jobsRouted, 3, "3 batches, 2 addresses: fits a 2-stop limit");
  const st = plan.routes[0].stops;
  assert.equal(plan.routes[0].physicalStops, 2);
  assert.equal(st[2].departMin - st[0].serviceStartMin, 10 + 3 + 3); // 10 min first batch, 3 per extra batch
});

test("stacking: a mid-trip driver gets an add-on for a batch on the way", async () => {
  const driver: Driver = {
    id: "d1", name: "Test Driver", home: { label: "SoMa", lat: 37.7785, lng: -122.405 }, availability: { start: "20:00", end: "23:30" },
    vehicle: { description: "SUV", trunkCuFt: 38, maxLbs: 200 }, equipment: { insulatedBags: true, cooler: true, refrigerated: false },
  };
  const NOW = "2026-12-05T04:00:00.000Z"; // 20:00 in SF
  const base: RoutingInput = { sites, vehicles: [], jobs: [job("j1", "r1"), job("j2", "r4")] };
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input: base, drivers: [driver] }), { offline: true, now: NOW, timeLimitMs: 300 });
  const offer = s.offers[0];
  assert.deepEqual([...offer.jobIds].sort(), ["j1", "j2"]);
  s = respondToOffer(s, offer.id, "accept", NOW);
  let trip = startTrip(s.offers[0], NOW);
  trip = confirmStop(trip, trip.stops[0].seq, { actualLbs: 30 }, "2026-12-05T04:12:00.000Z");

  // A new batch appears two blocks away.
  s = { ...s, jobs: [...s.jobs, job("j3", "r2", 25)] };
  const add = await proposeAddOn(s, trip, { offline: true, now: "2026-12-05T04:13:00.000Z", timeLimitMs: 300 });
  assert.ok(add, "should propose an add-on");
  assert.deepEqual(add!.addedJobIds, ["j3"]);
  assert.ok(add!.extraPay! > 0 && add!.extraMiles < 1.5, JSON.stringify({ pay: add!.extraPay, mi: add!.extraMiles }));

  const res = acceptAddOn(s, trip, add!, "2026-12-05T04:13:30.000Z");
  const pendingJobs = res.trip.stops.filter((x) => x.status === "pending").map((x) => `${x.type}:${x.jobId}`);
  const firstJob = trip.stops[0].jobId;
  const otherJob = firstJob === "j1" ? "j2" : "j1";
  // The first stop (already done) can be either restaurant; check against whichever it was.
  assert.ok(pendingJobs.includes("pickup:j3"), pendingJobs.join(" "));
  assert.ok(pendingJobs.includes(`dropoff:${firstJob}`) && pendingJobs.includes(`pickup:${otherJob}`), pendingJobs.join(" "));
  assert.ok(!pendingJobs.includes(`pickup:${firstJob}`), "food already on board isn't picked up again");
  assert.equal(res.trip.stops[0].status, "done");
  assert.ok(res.offer.jobIds.includes("j3"));
  assert.ok(res.trip.pay!.total > offer.pay!.total);
  // completing in order still works
  let t2 = res.trip;
  for (const st of t2.stops.filter((x) => x.status === "pending")) {
    t2 = st.type === "pickup" ? confirmStop(t2, st.seq, { actualLbs: st.lbs }) : confirmStop(t2, st.seq, { signedBy: "Staff" });
  }
  assert.equal(t2.status, "completed");
});

test("no add-on when the extra batch would break a committed delivery window", async () => {
  const driver: Driver = {
    id: "d1", name: "Test Driver", home: { label: "SoMa", lat: 37.7785, lng: -122.405 }, availability: { start: "20:00", end: "20:40" },
    vehicle: { description: "Sedan", trunkCuFt: 14, maxLbs: 60 }, equipment: { insulatedBags: true, cooler: true, refrigerated: false },
  };
  const NOW = "2026-12-05T04:00:00.000Z";
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input: { sites, vehicles: [], jobs: [job("j1", "r1", 50)] }, drivers: [driver] }), { offline: true, now: NOW, timeLimitMs: 300 });
  s = respondToOffer(s, s.offers[0].id, "accept", NOW);
  let trip = startTrip(s.offers[0], NOW);
  trip = confirmStop(trip, trip.stops[0].seq, { actualLbs: 50 }, "2026-12-05T04:10:00.000Z");
  s = { ...s, jobs: [...s.jobs, job("j9", "r2", 40)] }; // 50 + 40 > 60 lbs trunk
  assert.equal(await proposeAddOn(s, trip, { offline: true, now: "2026-12-05T04:11:00.000Z", timeLimitMs: 300 }), null);
});
