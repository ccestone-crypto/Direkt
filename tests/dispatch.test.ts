import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routingCoords, solveRoutes } from "../lib/routing.ts";
import { haversineMatrix } from "../lib/osrm.ts";
import { buildDispatchView, pinKind, PIN_STYLES } from "../lib/dispatch.ts";
import type { RoutingInput } from "../lib/types.ts";

const input: RoutingInput = JSON.parse(readFileSync(new URL("../data/sf-routing-sample.json", import.meta.url), "utf8"));
const plan = solveRoutes(input, haversineMatrix(routingCoords(input)), { timeLimitMs: 800 });
const view = buildDispatchView(plan, input.sites);

test("every supplier and receiver gets one pin, colored by kind", () => {
  assert.equal(view.pins.length, input.sites.filter((s) => s.kind !== "depot").length);
  for (const p of view.pins) assert.equal(p.color, PIN_STYLES[p.kind].color);
  const kinds = new Set(view.pins.map((p) => p.kind));
  assert.deepEqual([...kinds].sort(), ["pantry", "receiver", "restaurant"]);
  assert.equal(new Set(Object.values(PIN_STYLES).map((s) => s.color)).size, 3, "pin colors must differ");
});

test("pins classify suppliers, meal programs and pantries", () => {
  const base = { id: "x", address: "", lat: 37.77, lng: -122.42 };
  assert.equal(pinKind({ ...base, kind: "supplier", name: "Food Bank Cafe" }), "restaurant");
  assert.equal(pinKind({ ...base, kind: "receiver", name: "St. Anthony's Dining Room" }), "receiver");
  assert.equal(pinKind({ ...base, kind: "receiver", name: "SF-Marin Food Bank Warehouse" }), "pantry");
  assert.equal(pinKind({ ...base, kind: "receiver", name: "Mission Food Hub", receiverType: "pantry" }), "pantry");
  assert.equal(pinKind({ ...base, kind: "receiver", name: "Church Pantry", receiverType: "meal_program" }), "receiver");
  assert.equal(pinKind({ ...base, kind: "depot", name: "Garage" }), null);
});

test("one line per route, starting at the vehicle and passing every stop in order", () => {
  assert.equal(view.routes.length, plan.routes.length);
  for (const [i, r] of view.routes.entries()) {
    const src = plan.routes[i];
    assert.equal(r.color, src.color);
    assert.ok(r.straightLine, "offline plan has no road geometry");
    assert.deepEqual(r.positions[0], [src.start.lat, src.start.lng]);
    assert.deepEqual(r.positions.slice(1), src.stops.map((s) => [s.lat, s.lng]));
  }
});

test("each stop shows up as a visit on its site's pin", () => {
  const visits = view.pins.reduce((n, p) => n + p.visits.length, 0);
  assert.equal(visits, plan.routes.reduce((n, r) => n + r.stops.length, 0));
  for (const p of view.pins) for (const v of p.visits) {
    const stop = plan.routes.find((r) => r.vehicleId === v.vehicleId)!.stops.find((s) => s.seq === v.seq)!;
    assert.equal(stop.siteId, p.id);
  }
});

test("road geometry is used when present and converted to [lat, lng]", () => {
  const withRoad = structuredClone(plan);
  withRoad.routes[0].geometry = { type: "LineString", coordinates: [[-122.41, 37.78], [-122.40, 37.79], [-122.39, 37.77]] };
  withRoad.routes[0].geometrySource = "osrm";
  const r = buildDispatchView(withRoad, input.sites).routes[0];
  assert.equal(r.straightLine, false);
  assert.deepEqual(r.positions, [[37.78, -122.41], [37.79, -122.40], [37.77, -122.39]]);
});

test("bounds cover every pin and route point", () => {
  const [[s, w], [n, e]] = view.bounds!;
  for (const p of view.pins) assert.ok(p.lat >= s && p.lat <= n && p.lng >= w && p.lng <= e);
  for (const r of view.routes) for (const [lat, lng] of r.positions) assert.ok(lat >= s && lat <= n && lng >= w && lng <= e);
});
