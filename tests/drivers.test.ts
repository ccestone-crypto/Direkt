import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_PAY_RATES,
  confirmStop,
  dispatch,
  donationEvidence,
  earningsSummary,
  expireOffers,
  newDispatchState,
  offersForDriver,
  quotePay,
  respondToOffer,
  startTrip,
} from "../lib/drivers.ts";
import type { Driver } from "../lib/drivers.ts";
import type { RoutingInput } from "../lib/types.ts";

// Test fixtures only (fictional people and suppliers).
const fixture: RoutingInput = JSON.parse(readFileSync(new URL("./fixtures/routing-input.json", import.meta.url), "utf8"));
const input: RoutingInput = { ...fixture, vehicles: fixture.vehicles.filter((v) => v.type === "reefer_van") };
const NOW = "2026-12-05T04:00:00.000Z";

const drivers: Driver[] = [
  { id: "drv-sedan", name: "Test Driver A", home: { label: "Mission", lat: 37.7599, lng: -122.4148 }, availability: { start: "20:00", end: "23:30" }, vehicle: { description: "Sedan", trunkCuFt: 14, maxLbs: 150 }, equipment: { insulatedBags: true, cooler: false, refrigerated: false }, rating: 4.9 },
  { id: "drv-suv", name: "Test Driver B", home: { label: "Nob Hill", lat: 37.793, lng: -122.4161 }, availability: { start: "20:00", end: "23:30" }, vehicle: { description: "SUV", trunkCuFt: 38, maxLbs: 400 }, equipment: { insulatedBags: true, cooler: true, refrigerated: false }, rating: 4.7 },
  { id: "drv-hatch", name: "Test Driver C", home: { label: "SoMa", lat: 37.778, lng: -122.405 }, availability: { start: "20:00", end: "23:30" }, vehicle: { description: "Hatchback", trunkCuFt: 20, maxLbs: 200 }, equipment: { insulatedBags: false, cooler: true, refrigerated: false } },
];

const opts = { offline: true, now: NOW, timeLimitMs: 800 };

test("dispatch creates one offer per route with guaranteed pay", async () => {
  const s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), opts);
  assert.ok(s.offers.length >= 2);
  for (const o of s.offers) {
    assert.equal(o.status, "offered");
    if (o.driverId) {
      assert.ok(o.pay && o.pay.total >= DEFAULT_PAY_RATES.minimumPerTrip);
      assert.ok(o.supplierFee > o.pay.total);
      const d = drivers.find((x) => x.id === o.driverId)!;
      // never exceeds the driver's trunk or weight limit
      let lbs = 0;
      for (const st of o.route.stops) {
        lbs += st.type === "pickup" ? st.lbs : -st.lbs;
        assert.ok(lbs <= d.vehicle.maxLbs);
      }
    }
  }
  // every job is either offered once or reported unrouted
  const offered = s.offers.flatMap((o) => o.jobIds);
  assert.equal(new Set(offered).size, offered.length);
  assert.equal(offered.length + s.unassigned.length, input.jobs.length);
});

test("cold food only goes to drivers with a cooler or refrigeration", async () => {
  const s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), opts);
  const cold = new Set(input.jobs.filter((j) => j.temp === "cold").map((j) => j.id));
  for (const o of s.offers) {
    if (o.driverId === "drv-sedan") assert.ok(!o.jobIds.some((j) => cold.has(j)));
  }
});

test("a decline re-offers only that driver's batches to someone else", async () => {
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), opts);
  const declined = s.offers.find((o) => o.driverId)!;
  const others = s.offers.filter((o) => o.id !== declined.id).map((o) => o.id);
  s = respondToOffer(s, declined.id, "decline", NOW);
  s = await dispatch(s, opts);
  assert.ok(s.excludedDriverIds.includes(declined.driverId!));
  assert.ok(!s.offers.some((o) => o.status === "offered" && o.driverId === declined.driverId));
  for (const id of others) assert.equal(s.offers.find((o) => o.id === id)!.status, "offered"); // untouched
  const live = s.offers.filter((o) => o.status === "offered").flatMap((o) => o.jobIds);
  for (const j of declined.jobIds) assert.ok(live.includes(j) || s.unassigned.some((u) => u.jobId === j));
});

test("offers expire after the TTL", async () => {
  const s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), { ...opts, offerTtlSeconds: 60 });
  const later = new Date(Date.parse(NOW) + 61_000).toISOString();
  const { state, changed } = expireOffers(s, later);
  assert.ok(changed);
  assert.ok(state.offers.every((o) => o.status === "expired"));
  assert.throws(() => respondToOffer(s, s.offers[0].id, "accept", later), /expired/);
});

test("trip flow: pickups need weight + temp, drop-offs need a receiver name", async () => {
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), opts);
  const offer = s.offers.find((o) => o.driverId && o.route.stops.length >= 2)!;
  assert.deepEqual(offersForDriver(s, offer.driverId!).map((o) => o.id), [offer.id]);
  s = respondToOffer(s, offer.id, "accept", NOW);
  let trip = startTrip(s.offers.find((o) => o.id === offer.id)!, NOW);

  const first = trip.stops[0];
  assert.equal(first.type, "pickup");
  if (trip.stops.length > 1) assert.throws(() => confirmStop(trip, trip.stops[1].seq, { actualLbs: 1 }), /first/);
  assert.throws(() => confirmStop(trip, first.seq, {}), /weighed/);

  for (const st of trip.stops) {
    const temp = st.temp === "cold" ? 38 : st.temp === "hot" ? 150 : undefined;
    trip = st.type === "pickup"
      ? confirmStop(trip, st.seq, { actualLbs: st.lbs, tempF: temp })
      : confirmStop(trip, st.seq, { signedBy: "Receiving staff", tempF: temp });
  }
  assert.equal(trip.status, "completed");
  const ev = donationEvidence(trip);
  assert.ok(ev.every((e) => e.complete && e.receivedBy === "Receiving staff" && e.actualLbs! > 0));
  const earn = earningsSummary([trip], offer.driverId!);
  assert.equal(earn.trips, 1);
  assert.equal(earn.totalUsd, offer.pay!.total);
});

test("unsafe temperatures are flagged, not silently accepted", async () => {
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), opts);
  const offer = s.offers.find((o) => o.driverId && o.route.stops.some((st) => st.temp === "cold"));
  if (!offer) return; // plan put all cold food on the reefer
  s = respondToOffer(s, offer.id, "accept", NOW);
  let trip = startTrip(s.offers.find((o) => o.id === offer.id)!, NOW);
  const idx = trip.stops.findIndex((st) => st.temp === "cold" && st.type === "pickup");
  for (let i = 0; i < idx; i++) {
    const st = trip.stops[i];
    trip = st.type === "pickup" ? confirmStop(trip, st.seq, { actualLbs: st.lbs, tempF: st.temp === "hot" ? 150 : 38 }) : confirmStop(trip, st.seq, { signedBy: "x" });
  }
  trip = confirmStop(trip, trip.stops[idx].seq, { actualLbs: trip.stops[idx].lbs, tempF: 55 });
  assert.match(trip.stops[idx].flags[0], /Unsafe/);
});

test("pay respects the minimum and grows with load", () => {
  const route = { totalMiles: 1, totalMinutes: 5, stops: [{ type: "pickup", lbs: 10 }, { type: "dropoff", lbs: 10 }] } as any;
  const small = quotePay(route, DEFAULT_PAY_RATES);
  assert.equal(small.total, DEFAULT_PAY_RATES.minimumPerTrip);
  const big = quotePay({ totalMiles: 8, totalMinutes: 60, stops: [{ type: "pickup", lbs: 300 }, { type: "dropoff", lbs: 300 }] } as any, DEFAULT_PAY_RATES);
  assert.ok(big.total > small.total && big.weight === 6);
  const prop22 = quotePay(route, { ...DEFAULT_PAY_RATES, minimumPerTrip: 0, minimumEngagedHourly: 60, minimumPerEngagedMile: 1 });
  assert.ok(prop22.total >= 60 * (5 / 60) + 1);
});

test("cold batches never exceed a driver's cooler capacity", async () => {
  const s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers }), opts);
  for (const o of s.offers.filter((x) => x.driverId)) {
    let cold = 0;
    for (const st of o.route.stops) {
      if (st.temp !== "cold") continue;
      cold += st.type === "pickup" ? st.lbs : -st.lbs;
      assert.ok(cold <= 50, `${o.driverId} carries ${cold} lbs cold in a 50 lb cooler`);
    }
  }
});
