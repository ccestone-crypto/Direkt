import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dispatch, newDispatchState, respondToOffer, startTrip } from "../lib/drivers.ts";
import type { Driver, Trip } from "../lib/drivers.ts";
import {
  MAX_CODE_ATTEMPTS,
  cancelOrders,
  completeDropoff,
  completePickup,
  confirmHandoff,
  driverView,
  markArrived,
  ordersFromOffer,
  parseQr,
  receiverView,
  restaurantView,
} from "../lib/orders.ts";
import type { Order } from "../lib/orders.ts";
import type { RoutingInput } from "../lib/types.ts";

// Test fixtures only.
const fixture: RoutingInput = JSON.parse(readFileSync(new URL("./fixtures/routing-input.json", import.meta.url), "utf8"));
const input: RoutingInput = { ...fixture, vehicles: [] };
const NOW = "2026-12-05T04:00:00.000Z";
const student: Driver = {
  id: "stu-1", name: "Test Student", kind: "volunteer", home: { label: "SoMa", lat: 37.778, lng: -122.405 },
  availability: { start: "20:00", end: "23:59" }, vehicle: { description: "Sedan", trunkCuFt: 14, maxLbs: 400 },
  equipment: { insulatedBags: true, cooler: true, refrigerated: false, coolerLbs: 250, hotBagLbs: 80 },
};

async function setup(): Promise<{ trip: Trip; orders: Order[] }> {
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers: [student] }), { offline: true, now: NOW, timeLimitMs: 500 });
  const offer = s.offers.find((o) => o.driverId === student.id)!;
  s = respondToOffer(s, offer.id, "accept", NOW);
  const accepted = s.offers.find((o) => o.id === offer.id)!;
  return { trip: startTrip(accepted, NOW), orders: ordersFromOffer(accepted, NOW) };
}

const tempFor = (t: string) => (t === "cold" ? 38 : t === "hot" ? 150 : undefined);

test("each party sees only its own secret", async () => {
  const { orders } = await setup();
  const o = orders[0];
  const d = driverView(orders, student.id).find((v) => v.id === o.id)!;
  const r = restaurantView(orders, o.pickup.siteId).find((v) => v.id === o.id)!;
  const f = receiverView(orders, o.dropoff.siteId).find((v) => v.id === o.id)!;
  assert.equal(d.pickupCode, o.pickupCode);
  assert.equal(d.dropoffPin, undefined);
  assert.equal(r.pickupCode, undefined);
  assert.equal(r.dropoffPin, undefined);
  assert.equal(f.dropoffPin, o.dropoffPin);
  assert.equal(f.pickupCode, undefined);
  assert.match(o.orderNumber, /^DK-[A-Z2-9]{4}$/);
  assert.match(o.pickupCode, /^[A-Z2-9]{6}$/);
  assert.match(o.dropoffPin, /^\d{4}$/);
  assert.deepEqual(parseQr(d.pickupQr!), { orderId: o.id, code: o.pickupCode });
  assert.equal(new Set(orders.map((x) => x.pickupCode)).size, orders.length);
});

test("full run: arrive → code at counter → load → PIN at food program", async () => {
  let { trip, orders } = await setup();
  let t = Date.parse(NOW);
  const at = () => new Date((t += 10 * 60_000)).toISOString();
  for (const stop of [...trip.stops]) {
    const i = orders.findIndex((o) => o.jobId === stop.jobId);
    let o = orders[i];
    if (stop.type === "pickup") {
      o = markArrived(o, "pickup", { lat: o.pickup.lat + 0.0005, lng: o.pickup.lng }, at()); // ~55 m away
      assert.match(restaurantView([o], o.pickup.siteId)[0].next, /Enter or scan/);
      o = confirmHandoff(o, driverView([o], student.id)[0].pickupQr!, at()); // restaurant scans QR
      ({ trip, order: o } = completePickup(trip, o, { actualLbs: o.lbs, tempF: tempFor(o.temp) }, at()));
      assert.equal(o.status, "picked_up");
    } else {
      o = markArrived(o, "dropoff", undefined, at());
      const pin = receiverView([o], o.dropoff.siteId)[0].dropoffPin!;
      ({ trip, order: o } = completeDropoff(trip, o, pin, { signedBy: "Receiving staff" }, at()));
      assert.equal(o.status, "delivered");
    }
    orders[i] = o;
  }
  assert.equal(trip.status, "completed");
  assert.ok(orders.every((o) => o.status === "delivered"));
  assert.deepEqual(orders[0].history.map((h) => h.type), ["assigned", "arrived_pickup", "handoff", "loaded", "arrived_dropoff", "delivered"]);
});

test("guards: far-away check-in, load before handoff, wrong codes lock the order", async () => {
  const { trip, orders } = await setup();
  const o = orders[0];
  assert.throws(() => markArrived(o, "pickup", { lat: o.pickup.lat + 0.02, lng: o.pickup.lng }), /Get closer/);
  assert.throws(() => completePickup(trip, o, { actualLbs: o.lbs, tempF: tempFor(o.temp) }), /hasn't confirmed the handoff/);
  let cur = markArrived(o, "pickup");
  for (let k = 1; k <= MAX_CODE_ATTEMPTS; k++) {
    try {
      confirmHandoff(cur, "WRONG1");
      assert.fail("should throw");
    } catch (e: any) {
      cur = e.order;
      if (k < MAX_CODE_ATTEMPTS) assert.match(e.message, /tries left/);
    }
  }
  assert.equal(cur.status, "locked");
  assert.throws(() => confirmHandoff(cur, o.pickupCode), /locked/);
});

test("wrong delivery PIN is rejected; a decline cancels open orders", async () => {
  let { trip, orders } = await setup();
  const firstPickup = trip.stops[0];
  let o = orders.find((x) => x.jobId === firstPickup.jobId)!;
  o = confirmHandoff(markArrived(o, "pickup"), o.pickupCode);
  ({ trip, order: o } = completePickup(trip, o, { actualLbs: o.lbs, tempF: tempFor(o.temp) }));
  const bad = o.dropoffPin === "0000" ? "1111" : "0000";
  assert.throws(() => completeDropoff(trip, markArrived(o, "dropoff"), bad, { signedBy: "x" }), /PIN doesn't match/);
  const cancelled = cancelOrders(orders, orders[0].offerId, "driver declined");
  assert.ok(cancelled.every((x) => x.status === "cancelled"));
  assert.equal(driverView(cancelled, student.id).length, 0);
});
