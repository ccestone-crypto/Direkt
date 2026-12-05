// The client app's direkt-demo function runs these backend actions in this order. This replays the
// whole three-party night against the built bundle, as the restaurant, driver and food program would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const bundle = new URL("../apps/client/base44/shared/direkt-dispatch.js", import.meta.url);
const night = JSON.parse(readFileSync(new URL("../apps/client/base44/functions/direkt-demo/demo-night.json", import.meta.url), "utf8"));

test("both Base44 apps are self-contained and the codes entity is locked to the backend", () => {
  for (const app of ["hq", "client"]) {
    for (const f of ["base44/config.jsonc", "base44/shared/direkt-dispatch.js", "src/api/base44Client.js", "src/base.css", "package.json"]) {
      assert.ok(existsSync(new URL(`../apps/${app}/${f}`, import.meta.url)), `${app}/${f}`);
    }
  }
  const entity = readFileSync(new URL("../apps/client/base44/entities/DemoNight.jsonc", import.meta.url), "utf8");
  assert.match(entity, /"rls": \{ "read": false, "write": false \}/);
  assert.match(readFileSync(new URL("../apps/hq/base44/config.jsonc", import.meta.url), "utf8"), /"visibility": "private"/);
});

test("demo night: offer → accept → handoff code → load → delivery PIN, with each party seeing only its own code", async () => {
  const { handle } = await import(bundle.href);
  const run = (action: string, p: object) => handle({ action, ...p }, {});
  let state: any = await run("dispatch", { state: await run("newState", { serviceDate: night.serviceDate, input: night.input }), options: { offline: true, geometry: false, traffic: false, timeLimitMs: 800 } });
  const offer = state.offers[0];
  assert.equal(offer.status, "offered");

  state = await run("respond", { state, offerId: offer.id, response: "accept" });
  let orders: any[] = await run("createOrders", { offer: state.offers.find((o: any) => o.id === offer.id) });
  let trip: any = await run("startTrip", { state, offerId: offer.id });
  const o0 = orders[0];

  const driver = (await run("orderView", { orders, role: "driver", id: o0.driverId }))[0];
  const restaurant = (await run("orderView", { orders, role: "restaurant", id: o0.pickup.siteId }))[0];
  const receiver = (await run("orderView", { orders, role: "receiver", id: o0.dropoff.siteId })).find((x: any) => x.id === o0.id);
  assert.ok(driver.pickupCode && !driver.dropoffPin, "driver sees only the pickup code");
  assert.ok(!restaurant.pickupCode && !restaurant.dropoffPin, "restaurant sees neither code");
  assert.ok(receiver.dropoffPin && !receiver.pickupCode, "food program sees only the PIN");

  let o = await run("arrive", { order: o0, where: "pickup" });
  const wrong: any = await run("handoff", { order: o, code: "WRONG1" });
  assert.equal(wrong.ok, false);
  const ok: any = await run("handoff", { order: wrong.order, code: driver.pickupCode });
  assert.equal(ok.ok, true);
  ({ trip, order: o } = await run("pickup", { trip, order: ok.order, evidence: { actualLbs: o0.lbs, tempF: 38 } }) as any);
  o = await run("arrive", { order: o, where: "dropoff" });
  const done: any = await run("dropoff", { trip, order: o, pin: receiver.dropoffPin, evidence: { signedBy: "Demo staff" } });
  assert.equal(done.ok, true);
  assert.equal(done.order.status, "delivered");
  assert.deepEqual(done.order.history.map((e: any) => e.type).filter((t: string) => ["handoff", "delivered"].includes(t)), ["handoff", "delivered"]);
});

test("HQ's cfoForecast action returns the 12-month range for the group", async () => {
  const { handle } = await import(new URL("../apps/hq/base44/shared/direkt-dispatch.js", import.meta.url).href);
  const g = JSON.parse(readFileSync(new URL("../apps/hq/public/data/group.json", import.meta.url), "utf8"));
  const h = JSON.parse(readFileSync(new URL("../apps/hq/public/data/history.json", import.meta.url), "utf8"));
  const fc: any = await handle({ action: "cfoForecast", history: h, donor: g.donor, locations: g.locations }, {});
  assert.equal(fc.locations.length, 12);
  assert.ok(fc.total.p10 < fc.total.p50 && fc.total.p50 < fc.total.p90);
});
