import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildBatches,
  carrierHandoffs,
  matchEntries,
  nextOpening,
  sfClock,
  toRoutingJobs,
  toRoutingSites,
  minToHHMM,
} from "./matching.ts";
import { routingCoords, solveRoutes, parseTime } from "./routing.ts";
import { haversineMatrix } from "./osrm.ts";
import type { Receiver, Restaurant, RoutingInput, SurplusEntry } from "./types.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const receivers: Receiver[] = read("data/receivers.json").receivers;
const restaurants: Restaurant[] = read("data/demo-restaurants.json").restaurants;
const group = read("data/group.json");
const scenario: SurplusEntry = read("data/scenario-tonight.json").entry;
const tax = group;

const homey = restaurants.find((r) => r.id === scenario.locationId)!;
const blocked = restaurants.find((r) => r.safety === "blocked")!;

test("seed scenario: every batch is placed and exactly one goes to compost as not worth the trip", () => {
  const r = matchEntries([scenario], restaurants, receivers, tax);
  assert.equal(r.totals.batches, 6);
  const compost = r.matches.filter((m) => m.destination.kind === "compost");
  assert.equal(compost.length, 1);
  assert.equal(compost[0].batch.category, "bakery");
  assert.equal(compost[0].destination.kind === "compost" && compost[0].destination.reasonCode, "not_worth_trip");
  assert.match(compost[0].destination.kind === "compost" ? compost[0].destination.reason : "", /Not worth the trip/);
  assert.equal(compost[0].deductionKept, 0);
  assert.equal(r.totals.deductionLost, 4.2);
  // Deduction kept is everything else
  const all = r.matches.reduce((s, m) => s + m.batch.deduction, 0);
  assert.equal(Math.round((r.totals.deductionKept + r.totals.deductionLost) * 100) / 100, Math.round(all * 100) / 100);
});

test("every donated batch passes the hard filters at its receiver", () => {
  const r = matchEntries([scenario], restaurants, receivers, tax);
  for (const m of r.matches) {
    if (m.destination.kind !== "receiver") continue;
    const rcv = receivers.find((x) => x.id === (m.destination as { receiverId: string }).receiverId)!;
    assert.ok(rcv.accepts.includes(m.batch.category), `${rcv.name} accepts ${m.batch.category}`);
    if (m.batch.temp === "cold") assert.ok(rcv.coldStorage, `${rcv.name} has cold storage`);
    assert.ok(Date.parse(m.destination.deliverAt) <= Date.parse(m.batch.spoilBy), "delivered before it spoils");
    assert.ok(m.destination.breakdown.score > 0);
    assert.notEqual(rcv.id, "rcv-msc-south", "MSC South is at capacity tonight");
  }
  for (const [id, left] of Object.entries(r.capacityLeft)) assert.ok(left >= 0, `${id} not over capacity`);
});

test("raw protein skips receivers that don't take it, and hot food never goes to the food bank", () => {
  const r = matchEntries([scenario], restaurants, receivers, tax);
  const protein = r.matches.find((m) => m.batch.category === "protein")!;
  const glide = protein.candidates.find((c) => c.receiverId === "rcv-glide")!;
  assert.equal(glide.passed, false);
  assert.match(glide.failures.join(), /Doesn't take raw protein/);
  const hot = r.matches.find((m) => m.batch.category === "hot_prepared")!;
  assert.equal(hot.candidates.find((c) => c.receiverId === "rcv-sfmfb")!.passed, false);
});

test("hot food ready after every kitchen closes goes to compost with the reason", () => {
  // Saturday 11:55pm: Mother Brown's closes at 11:59, so the food arrives too late, and hot food is safe for 3 hours.
  const late: SurplusEntry = {
    ...scenario,
    id: "late",
    readyAt: "2026-12-06T07:55:00.000Z",
    items: scenario.items.filter((i) => i.category === "hot_prepared"),
  };
  const r = matchEntries([late], restaurants, receivers, tax);
  assert.equal(r.matches.length, 1);
  const d = r.matches[0].destination;
  assert.equal(d.kind, "compost");
  assert.equal(d.kind === "compost" && d.reasonCode, "no_receiver");
  assert.match(d.kind === "compost" ? d.reason : "", /before it spoils/);
});

test("long-lasting food can wait for a receiver to open", () => {
  // Only the food bank (weekdays 8 to 3) is available: Saturday-night produce waits for Monday morning.
  const bankOnly = receivers.filter((r) => r.id === "rcv-sfmfb");
  const produce: SurplusEntry = { ...scenario, id: "p", items: scenario.items.filter((i) => i.category === "produce") };
  const r = matchEntries([produce], restaurants, bankOnly, tax);
  const d = r.matches[0].destination;
  assert.equal(d.kind, "receiver");
  if (d.kind === "receiver") {
    assert.equal(d.waitsForOpening, true);
    const { day, minutes } = sfClock(new Date(d.deliverAt));
    assert.equal(day, 1); // Monday
    assert.equal(minutes, 8 * 60);
    assert.ok(d.breakdown.wait > 0);
  }
});

test("capacity is shared between batches, most valuable first", () => {
  // One receiver with room for 60 lb: hot food (53 lb, most valuable) fits; then nothing else does.
  const tiny: Receiver[] = [{ ...receivers.find((r) => r.id === "rcv-st-anthonys")!, capacityLbsTonight: 60 }];
  const r = matchEntries([scenario], restaurants, tiny, tax);
  const hot = r.matches.find((m) => m.batch.category === "hot_prepared")!;
  assert.equal(hot.destination.kind, "receiver");
  const protein = r.matches.find((m) => m.batch.category === "protein")!;
  assert.equal(protein.destination.kind, "compost");
  assert.match(protein.candidates[0].failures.join(), /Room for only 7 lb/);
});

test("prepared food from a donor with a recent closure is composted, not routed", () => {
  const entry: SurplusEntry = { ...scenario, id: "b", locationId: blocked.id };
  const r = matchEntries([entry], restaurants, receivers, tax);
  const held = r.matches.filter((m) => m.batch.heldBack);
  assert.deepEqual(held.map((m) => m.batch.category).sort(), ["cold_prepared", "hot_prepared"]);
  for (const m of held) {
    assert.equal(m.destination.kind === "compost" && m.destination.reasonCode, "food_safety_hold");
  }
  // Raw protein isn't prepared, so it can still go out.
  assert.equal(r.matches.find((m) => m.batch.category === "protein")!.destination.kind, "receiver");
});

test("batches group items by category with summed pounds and deduction", () => {
  const batches = buildBatches(scenario, homey, tax);
  const hot = batches.find((b) => b.category === "hot_prepared")!;
  assert.equal(hot.items.length, 2);
  assert.equal(hot.pounds, 53);
  // Curry: min(38 + 51, 76) = 76 × 3 = 228. Broth: min(6.4 + 14.8, 12.8) = 12.8 × 2 = 25.6
  assert.equal(hot.deduction, 253.6);
  assert.equal(hot.temp, "hot");
  assert.equal(Date.parse(hot.spoilBy) - Date.parse(hot.readyAt), 3 * 3_600_000);
});

test("nextOpening uses San Francisco time", () => {
  const glide = receivers.find((r) => r.id === "rcv-glide")!; // 7:00 to 23:00 daily
  // Sat 9:00pm PT is open
  assert.equal(nextOpening(glide, new Date("2026-12-06T05:00:00Z"))!.at.toISOString(), "2026-12-06T05:00:00.000Z");
  // Sat 11:30pm PT is closed until Sun 7:00am PT (15:00Z)
  assert.equal(nextOpening(glide, new Date("2026-12-06T07:30:00Z"))!.at.toISOString(), "2026-12-06T15:00:00.000Z");
  assert.equal(minToHHMM(24 * 60 + 30), "24:30");
});

test("matched batches hand off to the router as feasible jobs", () => {
  const r = matchEntries([scenario], restaurants, receivers, tax);
  const jobs = toRoutingJobs(r);
  assert.equal(jobs.length, r.totals.donated);
  for (const j of jobs) {
    assert.ok(parseTime(j.pickupWindow.start) <= parseTime(j.pickupWindow.end));
    assert.ok(parseTime(j.dropoffWindow.start) <= parseTime(j.dropoffWindow.end));
  }
  const sample: RoutingInput = read("tests/fixtures/routing-input.json");
  const input: RoutingInput = {
    sites: toRoutingSites([homey], receivers),
    vehicles: sample.vehicles,
    jobs,
  };
  const plan = solveRoutes(input, haversineMatrix(routingCoords(input)), { seed: 1, iterations: 300 });
  assert.equal(plan.unassigned.length, 0, JSON.stringify(plan.unassigned));
  assert.equal(plan.totals.jobsRouted, jobs.length);
});

// ---------- grocers, frozen food, free pickup and carriers ----------

const groceryGroup = read("data/grocery-group.json");
const groceryScenario: SurplusEntry = read("data/scenario-grocery.json").entry;

test("grocery scenario: produce over 300 lb goes to the food bank, which collects for free", () => {
  const r = matchEntries([groceryScenario], restaurants, receivers, groceryGroup);
  const produce = r.matches.find((m) => m.batch.category === "produce")!;
  assert.ok(produce.batch.pounds >= 300);
  const d = produce.destination;
  assert.equal(d.kind, "receiver");
  if (d.kind === "receiver") {
    assert.equal(d.receiverId, "rcv-sfmfb");
    assert.equal(d.handoff, "receiver_pickup");
    assert.equal(d.breakdown.tripCost, 0);
  }
  // Below 300 lb, the same food bank would need a drop-off and charge the trip.
  const small: SurplusEntry = { ...groceryScenario, id: "small", items: groceryScenario.items.filter((i) => i.id === "g3") };
  const s = matchEntries([small], restaurants, receivers.filter((x) => x.id === "rcv-sfmfb"), groceryGroup);
  const sd = s.matches[0].destination;
  assert.equal(sd.kind === "receiver" && sd.handoff, "deliver");
});

test("frozen food only goes to receivers with a freezer", () => {
  const r = matchEntries([groceryScenario], restaurants, receivers, groceryGroup);
  const frozen = r.matches.find((m) => m.batch.category === "frozen")!;
  const withFreezer = new Set(receivers.filter((x) => x.freezer).map((x) => x.id));
  assert.equal(frozen.destination.kind, "receiver");
  assert.ok(withFreezer.has((frozen.destination as { receiverId: string }).receiverId));
  for (const c of frozen.candidates) if (!withFreezer.has(c.receiverId)) assert.equal(c.passed, false);
  assert.match(frozen.candidates.find((c) => c.receiverId === "rcv-mother-browns")!.failures.join(), /No freezer/);
  // Frozen food rides in a refrigerated vehicle.
  assert.equal(frozen.batch.temp, "cold");
});

test("every batch in the grocery scenario is donated and the jobs route", () => {
  const r = matchEntries([groceryScenario], restaurants, receivers, groceryGroup);
  assert.equal(r.totals.composted, 0);
  const jobs = toRoutingJobs(r);
  assert.equal(jobs.length, r.totals.donated);
});

test("a batch handed to ExtraFood is booked with the carrier, not sent to the router", () => {
  // Only receivers without freezers, plus ExtraFood: the frozen dinners can only go to the carrier.
  const pool = receivers.filter((x) => !x.freezer || x.type === "carrier");
  const frozenOnly: SurplusEntry = { ...groceryScenario, id: "fz", items: groceryScenario.items.filter((i) => i.category === "frozen") };
  const r = matchEntries([frozenOnly], restaurants, pool, groceryGroup);
  const d = r.matches[0].destination;
  assert.equal(d.kind, "receiver");
  if (d.kind === "receiver") {
    assert.equal(d.receiverId, "carrier-extrafood");
    assert.equal(d.handoff, "carrier");
    assert.equal(d.breakdown.tripCost, 25);
    // The driver is at the store an hour after the food is ready.
    assert.equal(Date.parse(d.deliverAt) - Date.parse(frozenOnly.readyAt), 60 * 60_000);
  }
  assert.equal(toRoutingJobs(r).length, 0);
  const bookings = carrierHandoffs(r);
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].carrierName, "ExtraFood (Food Runners)");
  assert.equal(bookings[0].lbs, 96);
  assert.ok(!toRoutingSites([homey], receivers).some((s) => s.id === "carrier-extrafood"));
});

test("receivers can set a minimum batch weight", () => {
  const picky: Receiver[] = [{ ...receivers.find((x) => x.id === "rcv-glide")!, minLbs: 100 }];
  const r = matchEntries([scenario], restaurants, picky, tax);
  const sandwiches = r.matches.find((m) => m.batch.category === "cold_prepared")!;
  assert.equal(sandwiches.destination.kind, "compost");
  assert.match(sandwiches.candidates[0].failures.join(), /Takes at least 100 lb/);
  assert.match(sandwiches.destination.kind === "compost" ? sandwiches.destination.reason : "", /Takes at least 100 lb|takes at least 100 lb/);
});
