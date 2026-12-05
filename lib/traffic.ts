// Live traffic for the router. OSRM gives free-flow road times; this module asks a
// traffic provider (Google Routes or TomTom) for travel-time matrices at several
// departure times across the shift, so the solver can charge each leg the time it
// takes when the vehicle actually leaves (5:30pm on Van Ness ≠ 8pm on Van Ness).
//
// No dependencies and no env access: callers pass the API key (Base44: secrets.get()).

import type { LatLng, Matrix, TrafficSlices } from "./types.ts";

export type TrafficProvider = "google" | "tomtom";

export interface TrafficOptions {
  provider: TrafficProvider;
  apiKey: string;
  serviceDate: string; // YYYY-MM-DD, SF local
  fromMin: number; // first departure to sample, minutes after local midnight
  toMin: number; // last departure to sample
  stepMin?: number; // spacing between samples (default 60). Cost scales with (span/step + 1) × N².
  timeZone?: string; // default America/Los_Angeles
  now?: Date; // injectable clock (tests)
  fetch?: typeof fetch; // injectable fetch (tests)
}

const MAX_SLICES = 12;

/**
 * Traffic-aware travel times at evenly spaced departure times.
 * Samples already in the past are taken "now" (providers only predict forward),
 * so a plan built mid-shift uses live conditions for the legs about to start.
 */
export async function fetchTrafficSlices(coords: LatLng[], o: TrafficOptions): Promise<TrafficSlices & { miles: number[][] }> {
  if (!o.apiKey) throw new Error(`No API key for ${o.provider} traffic`);
  const step = Math.max(15, o.stepMin ?? 60);
  const count = Math.min(MAX_SLICES, Math.floor(Math.max(0, o.toMin - o.fromMin) / step) + 1);
  const tz = o.timeZone ?? "America/Los_Angeles";
  const now = o.now ?? new Date();
  const doFetch = o.fetch ?? fetch;

  const minutes: number[][][] = [];
  let miles: number[][] | undefined;
  let lastAt = "";
  let last: { minutes: number[][]; miles: number[][] } | undefined;
  for (let k = 0; k < count; k++) {
    const at = localToDate(o.serviceDate, o.fromMin + k * step, tz);
    const depart = at.getTime() <= now.getTime() + 60_000 ? "now" : at.toISOString();
    // Several past samples all collapse to "now": fetch once.
    if (!(depart === "now" && lastAt === "now" && last)) {
      last = o.provider === "google" ? await googleMatrix(coords, depart, o.apiKey, doFetch) : await tomtomMatrix(coords, depart, o.apiKey, doFetch);
    }
    lastAt = depart;
    minutes.push(last!.minutes);
    miles ??= last!.miles;
  }
  return { provider: o.provider, startMin: o.fromMin, stepMin: step, minutes, fetchedAt: now.toISOString(), miles: miles! };
}

/** Attach traffic slices to a matrix (keeps OSRM miles where the provider had no route). */
export function withTraffic(base: Matrix, t: TrafficSlices & { miles?: number[][] }): Matrix {
  const n = base.coords.length;
  for (const s of t.minutes) if (s.length !== n) throw new Error("Traffic slices don't match the matrix size");
  const miles = t.miles
    ? base.miles.map((row, i) => row.map((m, j) => (Number.isFinite(t.miles![i][j]) ? t.miles![i][j] : m)))
    : base.miles;
  // A pair the provider couldn't route keeps the padded OSRM time rather than becoming unreachable.
  const minutes = t.minutes.map((s) => s.map((row, i) => row.map((v, j) => (Number.isFinite(v) ? v : base.minutes[i][j]))));
  return { ...base, miles, traffic: { provider: t.provider, startMin: t.startMin, stepMin: t.stepMin, minutes, fetchedAt: t.fetchedAt } };
}

/** Travel minutes from i to j departing at `t` (minutes after midnight), interpolated between samples. */
export function trafficMinutes(t: TrafficSlices, i: number, j: number, at: number): number {
  const K = t.minutes.length;
  const x = Math.min(K - 1, Math.max(0, (at - t.startMin) / t.stepMin));
  const a = Math.floor(x);
  const b = Math.min(K - 1, a + 1);
  const f = x - a;
  return t.minutes[a][i][j] * (1 - f) + t.minutes[b][i][j] * f;
}

// ---------- providers ----------

type Fetch = typeof fetch;
const METERS_PER_MILE = 1609.344;

/** Google Routes API computeRouteMatrix, TRAFFIC_AWARE. 625 elements per request, so 25×25 blocks. */
async function googleMatrix(coords: LatLng[], depart: string, key: string, doFetch: Fetch) {
  const n = coords.length;
  const minutes = grid(n, Infinity);
  const miles = grid(n, Infinity);
  const B = 25;
  const wp = (c: LatLng) => ({ waypoint: { location: { latLng: { latitude: c.lat, longitude: c.lng } } } });
  for (let oi = 0; oi < n; oi += B) {
    for (let di = 0; di < n; di += B) {
      const origins = coords.slice(oi, oi + B);
      const destinations = coords.slice(di, di + B);
      const body: Record<string, unknown> = {
        origins: origins.map(wp),
        destinations: destinations.map(wp),
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_AWARE",
      };
      if (depart !== "now") body.departureTime = depart;
      const res = await doFetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,status,condition",
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`Google Routes ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const rows = (await res.json()) as any[];
      for (const e of rows) {
        if ((e.status && e.status.code) || e.condition !== "ROUTE_EXISTS") continue;
        const i = oi + e.originIndex;
        const j = di + e.destinationIndex;
        minutes[i][j] = parseFloat(String(e.duration)) / 60;
        miles[i][j] = (e.distanceMeters ?? 0) / METERS_PER_MILE;
      }
    }
  }
  return { minutes: zeroDiagonal(minutes), miles: zeroDiagonal(miles) };
}

/** TomTom Matrix Routing v2 (synchronous), traffic=live. 100×100 per request. */
async function tomtomMatrix(coords: LatLng[], depart: string, key: string, doFetch: Fetch) {
  const n = coords.length;
  const minutes = grid(n, Infinity);
  const miles = grid(n, Infinity);
  const B = 100;
  const pt = (c: LatLng) => ({ point: { latitude: c.lat, longitude: c.lng } });
  for (let oi = 0; oi < n; oi += B) {
    for (let di = 0; di < n; di += B) {
      const res = await doFetch(`https://api.tomtom.com/routing/matrix/2?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origins: coords.slice(oi, oi + B).map(pt),
          destinations: coords.slice(di, di + B).map(pt),
          options: { departAt: depart, traffic: "live", travelMode: "car", routeType: "fastest" },
        }),
      });
      if (!res.ok) throw new Error(`TomTom Matrix ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const out = (await res.json()) as { data: any[] };
      for (const c of out.data ?? []) {
        if (!c.routeSummary) continue; // detailedError: no route / timeout
        const i = oi + c.originIndex;
        const j = di + c.destinationIndex;
        minutes[i][j] = c.routeSummary.travelTimeInSeconds / 60;
        miles[i][j] = c.routeSummary.lengthInMeters / METERS_PER_MILE;
      }
    }
  }
  return { minutes: zeroDiagonal(minutes), miles: zeroDiagonal(miles) };
}

// ---------- time zones ----------

/** "minutes after local midnight on serviceDate" → absolute instant (handles DST and >24:00). */
export function localToDate(serviceDate: string, min: number, timeZone: string): Date {
  const [y, m, d] = serviceDate.split("-").map(Number);
  const wallUtc = Date.UTC(y, m - 1, d, 0, 0) + min * 60_000; // the wall-clock time, read as if UTC
  // Two passes settle the offset even when the guess lands across a DST change.
  let t = wallUtc - offsetMinutes(new Date(wallUtc), timeZone) * 60_000;
  t = wallUtc - offsetMinutes(new Date(t), timeZone) * 60_000;
  return new Date(t);
}

function offsetMinutes(at: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")!.value; // "GMT-08:00" or "GMT"
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

function grid(n: number, v: number): number[][] {
  return Array.from({ length: n }, () => new Array<number>(n).fill(v));
}

function zeroDiagonal(g: number[][]): number[][] {
  for (let i = 0; i < g.length; i++) g[i][i] = 0;
  return g;
}
