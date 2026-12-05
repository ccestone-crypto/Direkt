// Address → coordinates via OpenStreetMap Nominatim, for receivers hand-converted
// from the SF Environment food recovery list or the SF HSA free meal sites list.
// Nominatim policy: max 1 request/second, identify the app, cache results.

import type { LatLng } from "../types.ts";
import type { ReceiverRecord } from "../contracts.ts";
import { inSanFrancisco } from "../adapters.ts";

const USER_AGENT = "direkt-hackathon-demo/0.1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function geocodeSf(address: string): Promise<(LatLng & { displayName: string }) | null> {
  const params = new URLSearchParams({
    q: address,
    format: "jsonv2",
    limit: "1",
    countrycodes: "us",
    viewbox: "-122.53,37.84,-122.35,37.70",
    bounded: "1",
  });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const [hit] = await res.json();
  if (!hit) return null;
  const p = { lat: Number(hit.lat), lng: Number(hit.lon), displayName: hit.display_name as string };
  return inSanFrancisco(p.lat, p.lng) ? p : null;
}

/** Fills in missing lat/lng. Returns updated records plus addresses that couldn't be found. */
export async function geocodeReceivers(
  receivers: ReceiverRecord[],
  cache: Record<string, LatLng> = {},
): Promise<{ receivers: ReceiverRecord[]; failed: string[]; cache: Record<string, LatLng> }> {
  const failed: string[] = [];
  const out: ReceiverRecord[] = [];
  let first = true;
  for (const r of receivers) {
    if (typeof r.lat === "number" && typeof r.lng === "number") {
      out.push(r);
      continue;
    }
    let hit: LatLng | null = cache[r.address] ?? null;
    if (!hit) {
      if (!first) await sleep(1100);
      first = false;
      hit = await geocodeSf(r.address);
      if (hit) cache[r.address] = { lat: hit.lat, lng: hit.lng };
    }
    if (hit) out.push({ ...r, lat: hit.lat, lng: hit.lng });
    else {
      failed.push(`${r.id}: ${r.address}`);
      out.push(r);
    }
  }
  return { receivers: out, failed, cache };
}
