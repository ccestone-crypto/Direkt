// Dispatch view: turns a RoutePlan into what the dispatch map draws.
// Restaurants, receivers (meal programs) and pantries become differently
// colored pins; each vehicle's route becomes a line between its stops.
// No dependencies, so it runs in Node, Deno (Base44 functions) and the browser.

import type { PlannedRoute, RoutePlan, Site, Temp, UnassignedJob } from "./types.ts";

export type PinKind = "restaurant" | "receiver" | "pantry";

/** Pastel fill (`color`) with a darker same-hue `ink` for the outline and letter, so pins stay readable. */
export const PIN_STYLES: Record<PinKind, { color: string; ink: string; label: string; glyph: string }> = {
  restaurant: { color: "#f7bd9c", ink: "#9a4317", label: "Donor (restaurant or store)", glyph: "D" },
  receiver: { color: "#a9c8f4", ink: "#24519c", label: "Receiver (meal program)", glyph: "M" },
  pantry: { color: "#a8dcbf", ink: "#1f6b47", label: "Pantry / food bank", glyph: "P" },
};

/** A site as the map sees it. `receiverType` lets data say outright that a receiver is a pantry. */
export type DispatchSite = Site & { receiverType?: "meal_program" | "pantry" };

export interface DispatchVisit {
  vehicleId: string;
  vehicleLabel: string;
  routeColor: string;
  seq: number;
  type: "pickup" | "dropoff";
  eta: string;
  window: string;
  lbs: number;
  temp: Temp;
  batchId: string;
  description: string;
}

export interface DispatchPin {
  id: string;
  kind: PinKind;
  name: string;
  address: string;
  lat: number;
  lng: number;
  color: string;
  instructions?: string;
  visits: DispatchVisit[]; // empty = on the map but not served by tonight's plan
}

export interface DispatchRoute {
  vehicleId: string;
  label: string;
  carrier: string;
  color: string;
  positions: [number, number][]; // [lat, lng], Leaflet order
  straightLine: boolean; // true when road geometry wasn't available
  start: { label: string; lat: number; lng: number; departAt: string };
  stops: number;
  miles: number;
  minutes: number;
  endAt: string;
}

export interface DispatchView {
  generatedAt: string;
  pins: DispatchPin[];
  routes: DispatchRoute[];
  unassigned: UnassignedJob[];
  bounds: [[number, number], [number, number]] | null; // [[south, west], [north, east]]
  totals: RoutePlan["totals"];
}

const PANTRY_NAME = /\b(pantry|pantries|food bank)\b/i;

/** Suppliers are restaurants; receivers are pantries if flagged (or named) so, else meal programs. Depots aren't pins. */
export function pinKind(site: DispatchSite): PinKind | null {
  if (site.kind === "supplier") return "restaurant";
  if (site.kind !== "receiver") return null;
  if (site.receiverType) return site.receiverType === "pantry" ? "pantry" : "receiver";
  return PANTRY_NAME.test(site.name) ? "pantry" : "receiver";
}

export function buildDispatchView(plan: RoutePlan, sites: DispatchSite[]): DispatchView {
  const pins = new Map<string, DispatchPin>();
  for (const s of sites) {
    const kind = pinKind(s);
    if (!kind) continue;
    pins.set(s.id, {
      id: s.id,
      kind,
      name: s.name,
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      color: PIN_STYLES[kind].color,
      instructions: s.instructions,
      visits: [],
    });
  }

  for (const r of plan.routes) {
    for (const s of r.stops) {
      pins.get(s.siteId)?.visits.push({
        vehicleId: r.vehicleId,
        vehicleLabel: r.vehicleLabel,
        routeColor: r.color,
        seq: s.seq,
        type: s.type,
        eta: s.serviceStart,
        window: `${s.window.start}–${s.window.end}`,
        lbs: s.lbs,
        temp: s.temp,
        batchId: s.batchId,
        description: s.description,
      });
    }
  }
  for (const p of pins.values()) p.visits.sort((a, b) => a.eta.localeCompare(b.eta));

  const routes = plan.routes.map(toDispatchRoute);
  const all = [...[...pins.values()].map((p) => [p.lat, p.lng] as [number, number]), ...routes.flatMap((r) => r.positions)];
  return {
    generatedAt: plan.generatedAt,
    pins: [...pins.values()],
    routes,
    unassigned: plan.unassigned,
    bounds: boundsOf(all),
    totals: plan.totals,
  };
}

function toDispatchRoute(r: PlannedRoute): DispatchRoute {
  const road = r.geometry && r.geometry.coordinates.length >= 2 && r.geometrySource !== "straight-line";
  const positions: [number, number][] = road
    ? r.geometry!.coordinates.map(([lng, lat]) => [lat, lng])
    : [[r.start.lat, r.start.lng], ...r.stops.map((s) => [s.lat, s.lng] as [number, number])];
  return {
    vehicleId: r.vehicleId,
    label: r.vehicleLabel,
    carrier: r.carrier,
    color: r.color,
    positions,
    straightLine: !road,
    start: r.start,
    stops: r.stops.length,
    miles: r.totalMiles,
    minutes: r.totalMinutes,
    endAt: r.endAt,
  };
}

function boundsOf(points: [number, number][]): DispatchView["bounds"] {
  if (points.length === 0) return null;
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const [lat, lng] of points) {
    s = Math.min(s, lat); n = Math.max(n, lat);
    w = Math.min(w, lng); e = Math.max(e, lng);
  }
  return [[s, w], [n, e]];
}
