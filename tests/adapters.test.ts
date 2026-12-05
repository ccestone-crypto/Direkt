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
