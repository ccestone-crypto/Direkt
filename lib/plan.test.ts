import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { entriesByDate, planDay, serviceDateOf } from "./plan.ts";
import type { Receiver, Restaurant, SurplusEntry, Vehicle } from "./types.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const locations: Restaurant[] = read("data/demo-restaurants.json").restaurants;
const receivers: Receiver[] = read("data/receivers.json").receivers;
const fleet: Vehicle[] = read("data/fleet.json").vehicles;
const restaurantGroup = read("data/group.json");
const groceryGroup = read("data/grocery-group.json");
const accounts = [
  { id: "bay-table", tax: restaurantGroup, locationIds: restaurantGroup.locationIds },
  { id: "bay-grocers", tax: groceryGroup, locationIds: groceryGroup.locationIds },
];
const tonight: SurplusEntry = read("data/scenario-tonight.json").entry;
const grocery: SurplusEntry = read("data/scenario-grocery.json").entry;
const base = { accounts, locations, receivers, fleet };

test("restaurant close: every donated batch gets a vehicle and shows on the map", () => {
  const p = planDay({ ...base, entries: [tonight] });
  assert.equal(p.serviceDate, "2026-12-05");
  assert.equal(p.totals.donated, 5);
  assert.equal(p.totals.composted, 1);
  assert.equal(p.plan.unassigned.length, 0);
  assert.equal(p.later.length, 0);
  for (const m of p.matches.filter((x) => x.destination.kind === "receiver")) {
    const v = p.vehicleFor[m.batch.id];
    assert.ok(v, `${m.batch.id} has a vehicle`);
    assert.ok(v.pickupAt >= "21:00" && v.dropoffAt > v.pickupAt);
  }
  assert.ok(p.view.pins.some((pin) => pin.id === tonight.locationId));
  assert.equal(p.view.routes.length, p.plan.routes.length);
});

test("grocery pull: the food bank's own truck collects the produce for free", () => {
  const p = planDay({ ...base, entries: [grocery] });
  const produce = p.matches.find((m) => m.batch.category === "produce")!;
  assert.equal(produce.destination.kind === "receiver" && produce.destination.handoff, "receiver_pickup");
  assert.equal(p.vehicleFor[produce.batch.id].vehicleId, "veh-sfmfb-truck");
  const truck = p.plan.routes.find((r) => r.vehicleId === "veh-sfmfb-truck")!;
  assert.equal(truck.costUsd, 0);
  assert.equal(p.plan.unassigned.length, 0);
  assert.equal(p.view.pins.find((pin) => pin.id === "rcv-sfmfb")?.kind, "pantry");
});

test("a receiver that opens on a later day: batch waits for that day's run instead of failing to route", () => {
  const saturday = { ...grocery, id: "sat", readyAt: "2026-12-05T18:00:00.000Z" }; // Saturday 10:00 in SF
  const p = planDay({ ...base, entries: [saturday] });
  const toBank = p.matches.find((m) => m.destination.kind === "receiver" && m.destination.receiverId === "rcv-sfmfb");
  assert.ok(toBank, "produce still goes to the food bank");
  assert.deepEqual(p.later.map((l) => l.batchId), [toBank.batch.id]);
  assert.ok(!p.plan.unassigned.some((u) => u.batchId === toBank.batch.id));
});

test("two accounts on one day share receiver capacity", () => {
  const sameDay = { ...grocery, id: "g2", readyAt: "2026-12-06T02:00:00.000Z" }; // Saturday 18:00 in SF
  const p = planDay({ ...base, entries: [tonight, sameDay] });
  assert.deepEqual(new Set(p.matches.map((m) => m.accountId)), new Set(["bay-table", "bay-grocers"]));
  for (const r of receivers) {
    const lbs = p.matches.reduce((s, m) => s + (m.destination.kind === "receiver" && m.destination.receiverId === r.id ? m.batch.pounds : 0), 0);
    assert.ok(lbs <= r.capacityLbsTonight + 1e-9, `${r.id}: ${lbs} lb over capacity ${r.capacityLbsTonight}`);
  }
});

test("plans one service date at a time", () => {
  assert.throws(() => planDay({ ...base, entries: [tonight, grocery] }), /one service date/);
  assert.equal(serviceDateOf({ readyAt: "2026-12-06T05:00:00Z" }), "2026-12-05");
  const days = entriesByDate([tonight, grocery]);
  assert.deepEqual(days.map(([d]) => d), ["2026-12-07", "2026-12-05"]);
});
