// Finds coordinates for restaurants in data/sf-restaurants.json that have none,
// using OpenStreetMap Nominatim (1 request/second, results cached).
// Writes data/restaurant-geocodes.json, an overlay keyed by restaurant id, which
// lib/adapters.ts applyGeocodes() merges in. Clara's data file is left untouched.
//
//   node scripts/geocode-restaurants.ts

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { geocodeSf } from "../lib/sources/geocode.ts";

const root = new URL("../", import.meta.url);
const outFile = new URL("data/restaurant-geocodes.json", root);
const { restaurants } = JSON.parse(readFileSync(new URL("data/sf-restaurants.json", root), "utf8"));
const prior = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : { meta: {}, geocodes: {}, notFound: {} };

// Mobile caterers and airport concessions have no fixed street location.
const UNLOCATABLE = /mobile caterers|off the grid|airport|\bsfo\b|terminal/i;

/** Drops suite/unit/level/section detail that Nominatim can't match. */
function simplify(addr: string): string {
  return addr
    .replace(/\s+(ste|suite|unit|#|space|sec|sect|lvl|level|bldg|building|rm|room|fl|floor)\b.*$/i, "")
    .replace(/\s+#.*$/, "")
    .replace(/\bplz\b/i, "Plaza")
    .replace(/\bhunter point\b/i, "Hunters Point")
    .trim();
}

/**
 * Accept a match only when the address's street or pier number shows up in the
 * result. Rejects city-centroid hits and "Pier" → some other pier.
 */
function confident(addr: string, displayName: string): boolean {
  if (/^San Francisco, California/.test(displayName)) return false;
  const pier = addr.match(/\bpier\s+(\d+)/i);
  if (pier) return new RegExp(`\\bPier ${pier[1]}\\b`).test(displayName);
  if (/ferry (bldg|building)/i.test(addr)) return /Ferry (Building|Plaza)/.test(displayName);
  const num = addr.match(/^(\d+)\b/);
  return num ? new RegExp(`(^|[ ,;])${num[1]}([ ,;]|$)`).test(displayName) : false;
}

// Re-check matches saved by earlier runs with the same rule.
for (const [id, g] of Object.entries<any>(prior.geocodes)) {
  const r = restaurants.find((x: any) => x.id === id);
  if (r && !confident(r.address, g.displayName)) {
    prior.notFound[id] = { query: g.query, reason: "Low-confidence match, check by hand", candidate: g };
    delete prior.geocodes[id];
  }
}

const missing = restaurants.filter((r: any) => r.lat == null || r.lng == null);
let looked = 0;
for (const r of missing) {
  if (prior.geocodes[r.id] || prior.notFound[r.id]) continue;
  if (UNLOCATABLE.test(r.address)) {
    prior.notFound[r.id] = { query: r.address, reason: "No fixed street location (mobile or airport)" };
    continue;
  }
  if (looked++ > 0) await new Promise((res) => setTimeout(res, 1100));
  const q = `${r.address}, San Francisco, CA${r.zip ? ` ${r.zip}` : ""}`;
  let hit = await geocodeSf(q);
  const street = simplify(r.address);
  if (!hit && street && street !== r.address) {
    await new Promise((res) => setTimeout(res, 1100));
    hit = await geocodeSf(`${street}, San Francisco, CA`);
  }
  if (hit && confident(r.address, hit.displayName)) prior.geocodes[r.id] = { lat: hit.lat, lng: hit.lng, query: q, displayName: hit.displayName };
  else prior.notFound[r.id] = hit ? { query: q, reason: "Low-confidence match, check by hand", candidate: hit } : { query: q };
  process.stdout.write(hit ? "." : "x");
}
prior.meta = {
  generatedAt: new Date().toISOString(),
  source: "OpenStreetMap Nominatim (© OpenStreetMap contributors, ODbL)",
  notes: "Coordinates for restaurants that DataSF publishes without a location. Check notFound entries by hand.",
};
writeFileSync(outFile, JSON.stringify(prior, null, 1) + "\n");
console.log(`\n${missing.length} missing → ${Object.keys(prior.geocodes).length} geocoded, ${Object.keys(prior.notFound).length} not found`);
