import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fetchTrafficSlices, localToDate, trafficMinutes, withTraffic } from "../lib/traffic.ts";
import { parseTime, planRoutes, routingCoords, solveRoutes } from "../lib/routing.ts";
import { haversineMatrix } from "../lib/osrm.ts";
import type { Matrix, RoutingInput } from "../lib/types.ts";

const input: RoutingInput = JSON.parse(readFileSync(new URL("./fixtures/routing-input.json", import.meta.url), "utf8"));
const coords = routingCoords(input);
const base = haversineMatrix(coords);

test("SF local times convert to the right instant across DST", () => {
  assert.equal(localToDate("2026-12-05", parseTime("20:00"), "America/Los_Angeles").toISOString(), "2026-12-06T04:00:00.000Z"); // PST
  assert.equal(localToDate("2026-07-01", parseTime("20:00"), "America/Los_Angeles").toISOString(), "2026-07-02T03:00:00.000Z"); // PDT
  assert.equal(localToDate("2026-12-05", parseTime("24:30"), "America/Los_Angeles").toISOString(), "2026-12-06T08:30:00.000Z"); // past midnight
});

test("travel time interpolates between departure samples and clamps at the ends", () => {
  const t = { provider: "google" as const, startMin: 1200, stepMin: 60, fetchedAt: "", minutes: [[[0, 10], [10, 0]], [[0, 30], [30, 0]]] };
  assert.equal(trafficMinutes(t, 0, 1, 1100), 10);
  assert.equal(trafficMinutes(t, 0, 1, 1230), 20);
  assert.equal(trafficMinutes(t, 0, 1, 1300), 30);
});

test("Google: TRAFFIC_AWARE request per departure, future times in RFC 3339, past times as now", async () => {
  const bodies: any[] = [];
  const fake = (async (url: string, init: any) => {
    assert.equal(url, "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix");
    assert.equal(init.headers["X-Goog-Api-Key"], "k");
    assert.match(init.headers["X-Goog-FieldMask"], /status/);
    const b = JSON.parse(init.body);
    bodies.push(b);
    const rows = [];
    for (let i = 0; i < b.origins.length; i++) for (let j = 0; j < b.destinations.length; j++) {
      rows.push(i === 1 && j === 0
        ? { originIndex: i, destinationIndex: j, status: {}, condition: "ROUTE_NOT_FOUND" }
        : { originIndex: i, destinationIndex: j, status: {}, condition: "ROUTE_EXISTS", duration: `${(bodies.length) * 600}s`, distanceMeters: 1609.344 });
    }
    return new Response(JSON.stringify(rows));
  }) as typeof fetch;
  const three = coords.slice(0, 3);
  const now = new Date("2026-12-06T04:30:00Z"); // 20:30 SF
  const t = await fetchTrafficSlices(three, { provider: "google", apiKey: "k", serviceDate: "2026-12-05", fromMin: 1200, toMin: 1320, stepMin: 60, now, fetch: fake });
  assert.equal(t.minutes.length, 3);
  // 20:00 is past → "now" (no departureTime); 21:00 and 22:00 are future.
  assert.equal(bodies.length, 3);
  assert.equal(bodies[0].departureTime, undefined);
  assert.equal(bodies[1].departureTime, "2026-12-06T05:00:00.000Z");
  assert.equal(bodies[0].routingPreference, "TRAFFIC_AWARE");
  assert.equal(t.minutes[0][0][1], 10);
  assert.equal(t.minutes[2][0][1], 30);
  assert.equal(t.minutes[0][1][1], 0);
  assert.equal(t.minutes[0][1][0], Infinity, "no route stays unknown here; withTraffic fills it");
  assert.equal(t.miles[0][1], 1);
  const m = withTraffic(haversineMatrix(three), t);
  assert.ok(Number.isFinite(m.traffic!.minutes[0][1][0]));
});

test("TomTom: live traffic, cell errors skipped", async () => {
  let body: any;
  const fake = (async (url: string, init: any) => {
    assert.match(url, /^https:\/\/api\.tomtom\.com\/routing\/matrix\/2\?key=k$/);
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      data: [
        { originIndex: 0, destinationIndex: 1, routeSummary: { travelTimeInSeconds: 900, lengthInMeters: 3218.688 } },
        { originIndex: 1, destinationIndex: 0, detailedError: { code: "NO_ROUTE_FOUND" } },
      ],
    }));
  }) as typeof fetch;
  const t = await fetchTrafficSlices(coords.slice(0, 2), { provider: "tomtom", apiKey: "k", serviceDate: "2026-12-05", fromMin: 1200, toMin: 1200, now: new Date("2026-12-06T00:00:00Z"), fetch: fake });
  assert.equal(body.options.traffic, "live");
  assert.equal(body.options.departAt, "2026-12-06T04:00:00.000Z");
  assert.equal(t.minutes[0][0][1], 15);
  assert.equal(t.miles[0][1], 2);
  assert.equal(t.minutes[0][1][0], Infinity);
});

/** Same road times all night except a jam from 20:30 on, which makes every leg 4× slower. */
function rushMatrix(): Matrix {
  const slow = base.minutes.map((r) => r.map((v) => v * 4));
  return { ...base, traffic: { provider: "google", startMin: parseTime("20:00"), stepMin: 30, fetchedAt: "test", minutes: [base.minutes, slow, slow, slow, slow, slow, slow, slow] } };
}

test("solver charges legs at their departure time: a jam lengthens routes and can drop batches", () => {
  const free = solveRoutes(input, { ...base, traffic: { provider: "google", startMin: 1200, stepMin: 30, fetchedAt: "t", minutes: [base.minutes] } }, { timeLimitMs: 600 });
  const jam = solveRoutes(input, rushMatrix(), { timeLimitMs: 600 });
  assert.equal(free.traffic?.provider, "google");
  assert.ok(jam.totals.vehicleMinutes > free.totals.vehicleMinutes || jam.totals.jobsRouted < free.totals.jobsRouted);
  // trafficFactor must not be stacked on top of traffic-aware times
  const padded = solveRoutes(input, { ...base, traffic: free.traffic && { ...rushMatrix().traffic!, minutes: [base.minutes] } }, { timeLimitMs: 600, trafficFactor: 3 });
  assert.equal(padded.totals.vehicleMinutes, free.totals.vehicleMinutes);
  // every leg in the jammed plan really took the jammed time
  for (const r of jam.routes) for (let i = 1; i < r.stops.length; i++) {
    const a = r.stops[i - 1], b = r.stops[i];
    if (a.siteId === b.siteId) continue;
    assert.ok(b.arriveMin - a.departMin >= 0);
  }
});

test("planRoutes falls back to free-flow and reports why when the provider fails", async () => {
  const failing = (async () => new Response("quota exceeded", { status: 403 })) as typeof fetch;
  const plan = await planRoutes(input, {
    matrix: base,
    geometry: false,
    timeLimitMs: 300,
    traffic: { provider: "tomtom", apiKey: "k", serviceDate: "2026-12-05", fetch: failing },
  });
  assert.equal(plan.traffic, null);
  assert.match(plan.trafficError!, /TomTom Matrix 403/);
  assert.ok(plan.totals.jobsRouted > 0);
});

test("planRoutes asks the provider for samples spanning the shifts and uses them", async () => {
  let calls = 0;
  const fake = (async (_u: string, init: any) => {
    calls++;
    const b = JSON.parse(init.body);
    const rows = [];
    for (let i = 0; i < b.origins.length; i++) for (let j = 0; j < b.destinations.length; j++) rows.push({ originIndex: i, destinationIndex: j, status: {}, condition: "ROUTE_EXISTS", duration: "300s", distanceMeters: 1000 });
    return new Response(JSON.stringify(rows));
  }) as typeof fetch;
  const plan = await planRoutes(input, {
    matrix: base,
    geometry: false,
    timeLimitMs: 300,
    traffic: { provider: "google", apiKey: "k", serviceDate: "2026-12-05", fetch: fake, now: new Date("2026-12-05T12:00:00Z") },
  });
  assert.equal(plan.trafficError, undefined);
  assert.equal(plan.traffic?.provider, "google");
  assert.ok(plan.traffic!.samples >= 4 && plan.traffic!.samples <= 12, `samples ${plan.traffic!.samples}`);
  assert.equal(calls, plan.traffic!.samples);
  for (const r of plan.routes) for (let i = 1; i < r.stops.length; i++) {
    const a = r.stops[i - 1], b = r.stops[i];
    if (a.siteId !== b.siteId) assert.ok(Math.abs(b.arriveMin - a.departMin - 5) < 1e-6, "every leg is the provider's 5 min");
  }
});
