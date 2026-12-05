// Road-network travel times and route shapes from OSRM (OpenStreetMap data).
// The public demo server is free but rate-limited (~1 req/s) and has no live
// traffic, so callers should cache matrices and pad durations (trafficFactor).
// Works in Node 23.6+, Deno (Base44 backend functions) and browsers.

import type { LatLng, LineString, Matrix } from "./types.ts";

export const DEFAULT_OSRM_URL = "https://router.project-osrm.org";
const MAX_TABLE_COORDS = 100; // public server's table limit (self-hosted: osrm-routed --max-table-size)
const USER_AGENT = "direkt-hackathon-demo/0.1";

export interface OsrmOptions {
  baseUrl?: string;
  profile?: string; // "driving"
  timeoutMs?: number;
  /** Largest coordinate count per /table request (default 100, the public server's limit). Raise it for a self-hosted OSRM. */
  maxTableSize?: number;
  /** Pause between chunked requests (default 1100 ms on the public server's 1 req/s policy, 0 on your own server). */
  requestDelayMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function coordString(cs: LatLng[]): string {
  return cs.map((c) => `${c.lng.toFixed(6)},${c.lat.toFixed(6)}`).join(";");
}

async function getJson(url: string, timeoutMs: number): Promise<any> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const body = await res.json();
  if (body.code !== "Ok") throw new Error(`OSRM ${body.code}: ${body.message ?? ""}`);
  return body;
}

/** Full N×N road matrix. Splits into blocks when N exceeds the server limit. */
export async function osrmMatrix(coords: LatLng[], opts: OsrmOptions = {}): Promise<Matrix> {
  const base = opts.baseUrl ?? DEFAULT_OSRM_URL;
  const profile = opts.profile ?? "driving";
  const timeoutMs = opts.timeoutMs ?? 15000;
  const n = coords.length;
  const minutes = Array.from({ length: n }, () => new Array<number>(n).fill(Infinity));
  const miles = Array.from({ length: n }, () => new Array<number>(n).fill(Infinity));
  const maxTable = Math.max(2, opts.maxTableSize ?? MAX_TABLE_COORDS);
  const delay = opts.requestDelayMs ?? (base === DEFAULT_OSRM_URL ? 1100 : 0);
  const block = n <= maxTable ? n : Math.floor(maxTable / 2);
  let first = true;

  for (let si = 0; si < n; si += block) {
    for (let di = 0; di < n; di += block) {
      const src = range(si, Math.min(si + block, n));
      const dst = range(di, Math.min(di + block, n));
      let url: string;
      if (block === n) {
        url = `${base}/table/v1/${profile}/${coordString(coords)}?annotations=duration,distance`;
      } else {
        const req = [...src, ...dst].map((i) => coords[i]);
        const sources = src.map((_, k) => k).join(";");
        const destinations = dst.map((_, k) => src.length + k).join(";");
        url = `${base}/table/v1/${profile}/${coordString(req)}?annotations=duration,distance&sources=${sources}&destinations=${destinations}`;
      }
      if (!first && delay > 0) await sleep(delay);
      first = false;
      const body = await getJson(url, timeoutMs);
      for (let a = 0; a < src.length; a++) {
        for (let b = 0; b < dst.length; b++) {
          const sec = body.durations?.[a]?.[b];
          const m = body.distances?.[a]?.[b];
          if (sec != null) minutes[src[a]][dst[b]] = sec / 60;
          if (m != null) miles[src[a]][dst[b]] = m / 1609.344;
        }
      }
    }
  }
  return { coords, minutes, miles, source: "osrm" };
}

/** Offline fallback: straight-line distance × detour factor at an average city speed. */
export function haversineMatrix(coords: LatLng[], detour = 1.3, mph = 12): Matrix {
  const n = coords.length;
  const miles = coords.map((a) => coords.map((b) => haversineMiles(a, b) * detour));
  const minutes = miles.map((row) => row.map((mi) => (mi / mph) * 60));
  return { coords, minutes, miles, source: "haversine" };
}

/** Road matrix with automatic fallback to straight-line estimates. */
export async function buildMatrix(coords: LatLng[], opts: OsrmOptions = {}): Promise<Matrix> {
  try {
    return await osrmMatrix(coords, opts);
  } catch (err) {
    console.warn(`[routing] OSRM matrix failed (${(err as Error).message}); using straight-line estimates`);
    return haversineMatrix(coords);
  }
}

/** Road-following polyline through the points in order. Falls back to straight segments. */
export async function routeGeometry(
  points: LatLng[],
  opts: OsrmOptions = {},
): Promise<{ geometry: LineString; source: "osrm" | "straight-line" }> {
  const straight: LineString = { type: "LineString", coordinates: points.map((p) => [p.lng, p.lat]) };
  if (points.length < 2) return { geometry: straight, source: "straight-line" };
  const base = opts.baseUrl ?? DEFAULT_OSRM_URL;
  const profile = opts.profile ?? "driving";
  try {
    const url = `${base}/route/v1/${profile}/${coordString(points)}?overview=full&geometries=geojson`;
    const body = await getJson(url, opts.timeoutMs ?? 15000);
    return { geometry: body.routes[0].geometry as LineString, source: "osrm" };
  } catch (err) {
    console.warn(`[routing] OSRM route failed (${(err as Error).message}); drawing straight lines`);
    return { geometry: straight, source: "straight-line" };
  }
}

export function haversineMiles(a: LatLng, b: LatLng): number {
  const R = 3958.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a }, (_, i) => a + i);
}

export { sleep };
