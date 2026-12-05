import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildRoutingInput, weekdayOf } from "../lib/adapters.ts";
import { validateReceivers } from "../lib/sources/receivers.ts";
import type { ReceiverRecord, RestaurantRecord } from "../lib/contracts.ts";

// Real restaurants from Track A's data file; receivers below are test-only records.
const demo = JSON.parse(readFileSync(new URL("../data/demo-restaurants.json", import.meta.url), "utf8"));
const restaurants: RestaurantRecord[] = demo.restaurants;
const okDonor = restaurants.find((r) => r.lat != null && r.preparedFoodAllowed && r.safety === "ok")!;

const receiver = (over: Partial<ReceiverRecord> = {}): ReceiverRecord => ({
  id: "rcv-test",
  name: "Test Meal Program",
  address: "330 Ellis St, San Francisco, CA",
  lat: 37.7853,
  lng: -122.4115,
  receivingHours: { fri: [{ open: "18:00", close: "22:00" }] },
  acceptsDropoff: true,
  canPickUp: false,
  hasColdStorage: true,
  acceptsTemps: ["ambient", "hot", "cold"],
  source: { name: "test fixture", retrievedOn: "2026-12-05" },
  ...over,
});

const batch = (over = {}) => ({
  id: "b1",
  restaurantId: okDonor.id,
  description: "Trays",
  lbs: 40,
  temp: "hot" as const,
  readyAt: "20:00",
  availableUntil: "21:00",
  ...over,
});

test("2026-12-04 is a Friday", () => assert.equal(weekdayOf("2026-12-04"), "fri"));

test("real Track A restaurant + receiver hours → routable job", () => {
  const { input, issues } = buildRoutingInput({
    serviceDate: "2026-12-04",
    restaurants,
    receivers: [receiver()],
    batches: [batch({ mustDeliverBy: "21:30" })],
    matches: [{ batchId: "b1", receiverId: "rcv-test" }],
  });
  assert.deepEqual(issues, []);
  assert.equal(input.jobs.length, 1);
  assert.deepEqual(input.jobs[0].dropoffWindow, { start: "18:00", end: "21:30" });
  assert.equal(input.sites.length, 2); // only the sites the job touches
  assert.match(input.sites.find((s) => s.kind === "supplier")!.address, /San Francisco/);
});

test("closed receiver, compost matches and unsafe donors are excluded with reasons", () => {
  const blocked = restaurants.find((r) => !r.preparedFoodAllowed && r.lat != null);
  const { input, issues } = buildRoutingInput({
    serviceDate: "2026-12-05", // Saturday: test receiver is closed
    restaurants,
    receivers: [receiver()],
    batches: [batch(), batch({ id: "b2" }), ...(blocked ? [batch({ id: "b3", restaurantId: blocked.id })] : [])],
    matches: [
      { batchId: "b1", receiverId: "rcv-test" },
      { batchId: "b2", receiverId: "compost" },
      ...(blocked ? [{ batchId: "b3", receiverId: "rcv-test" }] : []),
    ],
  });
  assert.equal(input.jobs.length, 0);
  assert.ok(issues.some((i) => i.id === "b1" && /isn't receiving on sat/.test(i.message)));
  if (blocked) assert.ok(issues.some((i) => i.id === "b3" && /prepared food/.test(i.message)));
});

test("receivers outside SF or without coordinates are rejected", () => {
  const { issues } = buildRoutingInput({
    serviceDate: "2026-12-04",
    restaurants,
    receivers: [receiver({ id: "oak", lat: 37.8044, lng: -122.2712 }), receiver({ id: "nocoord", lat: undefined, lng: undefined })],
    batches: [],
    matches: [],
  });
  assert.ok(issues.some((i) => i.id === "oak" && /Outside San Francisco/.test(i.message)));
  assert.ok(issues.some((i) => i.id === "nocoord" && /geocode/.test(i.message)));
});

test("receiver validation catches hand-conversion mistakes", () => {
  const { receivers, errors } = validateReceivers([
    receiver(),
    { ...receiver({ id: "bad" }), acceptsTemps: ["warm"], receivingHours: { friday: [{ open: "9", close: "8:00" }] } },
  ]);
  assert.equal(receivers.length, 1);
  assert.ok(errors.some((e) => /acceptsTemps/.test(e)));
  assert.ok(errors.some((e) => /unknown day "friday"/.test(e)));
});

// ---------- citywide coverage on Track A's full database ----------
import { applyGeocodes, batchesFromEntry } from "../lib/adapters.ts";
import type { SurplusEntry } from "../lib/types.ts";

const all = JSON.parse(readFileSync(new URL("../data/sf-restaurants.json", import.meta.url), "utf8")).restaurants;
const overlay = JSON.parse(readFileSync(new URL("../data/restaurant-geocodes.json", import.meta.url), "utf8")).geocodes;

test("≥98% of SF restaurants in Track A's database are routable", () => {
  const { input, issues } = buildRoutingInput({
    serviceDate: "2026-12-04",
    restaurants: applyGeocodes(all, overlay),
    receivers: [receiver()],
    batches: all.map((r: any, i: number) => batch({ id: `all-${i}`, restaurantId: r.id, temp: "ambient", prepared: false })),
    matches: all.map((_: any, i: number) => ({ batchId: `all-${i}`, receiverId: "rcv-test" })),
  });
  const share = input.jobs.length / all.length;
  assert.ok(share >= 0.98, `only ${(share * 100).toFixed(1)}% routable`);
  // every rejection says why
  const restaurantIssues = issues.filter((i) => i.kind === "restaurant");
  for (const i of restaurantIssues) assert.match(i.message, /coordinates|SFO|Outside San Francisco/);
  assert.equal(new Set(input.sites.map((s) => s.id)).size, input.sites.length);
});

test("a surplus entry splits into hot / cold / ambient batches with deductions", () => {
  const entry: SurplusEntry = {
    id: "e1",
    locationId: okDonor.id,
    readyAt: "2026-12-05T05:30:00.000Z", // 9:30pm PST
    safeHarbor: true,
    createdAt: "2026-12-05T05:00:00.000Z",
    items: [
      { id: "i1", sku: null, name: "Lasagna", category: "hot_prepared", quantity: 4, unit: "tray", pounds: 24, unitFmv: 60, unitBasis: 0 },
      { id: "i2", sku: null, name: "Chicken", category: "protein", quantity: 10, unit: "lb", pounds: 10, unitFmv: 8, unitBasis: 0 },
      { id: "i3", sku: null, name: "Bread", category: "bakery", quantity: 20, unit: "loaf", pounds: 20, unitFmv: 6, unitBasis: 0 },
    ],
  };
  const { batches, issues } = batchesFromEntry(entry, okDonor as any);
  assert.deepEqual(issues, []);
  assert.deepEqual(batches.map((b) => b.temp).sort(), ["ambient", "cold", "hot"]);
  const hot = batches.find((b) => b.temp === "hot")!;
  assert.equal(hot.readyAt, "21:30");
  assert.equal(hot.availableUntil, "23:30");
  assert.equal(hot.deductionUsd, 120); // safe harbor: 50% of $240 FMV
  const caution = all.find((r: any) => r.safety === "caution");
  if (caution) {
    const held = batchesFromEntry({ ...entry, locationId: caution.id }, caution);
    assert.ok(held.batches.every((b) => b.temp === "ambient" || !b.prepared));
    assert.ok(held.issues.length >= 1);
  }
});
