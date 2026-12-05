/**
 * Builds data/sf-restaurants.json from two DataSF datasets (no API key needed):
 *
 *   g8m3-pdis  Registered Business Locations: the base list of restaurants and addresses
 *   tvy3-wexg  Health Inspections, 2023–Present: coordinates and a food-safety signal
 *
 * Uses data.sf.gov. The old data.sfgov.org domain stopped working after Nov. 20, 2026.
 *
 * Usage: node scripts/fetch-restaurants.ts [--demo 40]
 *   --demo N  also writes data/demo-restaurants.json, a mix of N restaurants
 *             with inspection matches for the demo
 */
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = "https://data.sf.gov/resource";

// Since Prop M this column holds only the self-reported code, so some entries are misclassified.
const NAICS: Record<string, string> = {
  "722511": "full_service",
  "722513": "limited_service",
  "722320": "caterer",
  "722310": "food_service_contractor",
};

// The safety signal counts only inspections from the last 12 months.
const SAFETY_WINDOW_DAYS = 365;

interface BusinessRow {
  uniqueid: string;
  ttxid?: string;
  dba_name?: string;
  ownership_name?: string;
  full_business_address?: string;
  city?: string;
  business_zip?: string;
  self_reported_naics_code: string;
  location?: { coordinates: [number, number] };
  neighborhoods_analysis_boundaries?: string;
  supervisor_district?: string;
}

interface InspectionRow {
  inspection_date: string;
  permit_number?: string;
  dba?: string;
  permit_type?: string;
  street_address_clean?: string;
  facility_rating_status?: string;
  latitude?: string;
  longitude?: string;
}

export type SafetyStatus = "ok" | "caution" | "blocked" | "unknown";

export interface Restaurant {
  id: string;
  name: string;
  owner: string | null;
  address: string;
  zip: string | null;
  neighborhood: string | null;
  lat: number | null;
  lng: number | null;
  naics: string;
  segment: string;
  permitType: string | null;
  inspection: {
    lastDate: string;
    lastStatus: string;
    closuresLast12mo: number;
    conditionalLast12mo: number;
  } | null;
  /**
   * blocked: closed by an inspection in the last 12 months. Don't route prepared food from it.
   * caution: a Conditional Pass in the last 12 months. Packaged or whole food only.
   * ok:      passed every recent inspection.
   * unknown: no matching inspection found.
   */
  safety: SafetyStatus;
  /** Matching rules (Track B) should skip prepared food from this donor. */
  preparedFoodAllowed: boolean;
}

async function soql<T>(dataset: string, params: Record<string, string>): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 50_000;
  for (let offset = 0; ; offset += pageSize) {
    const url = new URL(`${BASE}/${dataset}.json`);
    for (const [k, v] of Object.entries({ ...params, $limit: String(pageSize), $offset: String(offset) })) {
      url.searchParams.set(k, v);
    }
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`${dataset}: HTTP ${res.status} ${await res.text()}`);
    const page = (await res.json()) as T[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

/** Address key: street number plus the first word of the street name, e.g. "1946 MARKET". */
function addressKey(addr: string | undefined): string | null {
  if (!addr) return null;
  const m = addr.toUpperCase().replace(/[.,#]/g, " ").trim().match(/^(\d+)[A-Z]?\s+(?:[NSEW]\s+)?(\w+)/);
  return m ? `${m[1]} ${m[2]}` : null;
}

const STOP = new Set(["THE", "AND", "INC", "LLC", "CO", "CORP", "RESTAURANT", "CAFE", "SF", "OF", "&"]);
function nameTokens(name: string | undefined): Set<string> {
  return new Set(
    (name ?? "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOP.has(t)),
  );
}
function nameOverlap(a: string | undefined, b: string | undefined): number {
  const A = nameTokens(a), B = nameTokens(b);
  let n = 0;
  for (const t of A) if (B.has(t)) n++;
  return n;
}

function titleCase(s: string): string {
  // Capitalize only after the start or a space/hyphen, so "SAMMY'S" doesn't become "Sammy'S".
  return s.toLowerCase().replace(/(^|[\s\-\/(])([a-z])/g, (_, p, c) => p + c.toUpperCase());
}

async function main() {
  const demoIdx = process.argv.indexOf("--demo");
  const demoCount = demoIdx > -1 ? Number(process.argv[demoIdx + 1] ?? 40) : 0;
  const today = new Date();
  const todayIso = today.toISOString().slice(0, 10);

  console.log("Fetching Registered Business Locations (g8m3-pdis)…");
  const businesses = await soql<BusinessRow>("g8m3-pdis", {
    $where:
      `self_reported_naics_code in(${Object.keys(NAICS).map((c) => `'${c}'`).join(",")})` +
      ` AND location_end_date IS NULL AND city = 'San Francisco'`,
  });
  console.log(`  ${businesses.length} open SF locations with NAICS ${Object.keys(NAICS).join(", ")}`);

  console.log("Fetching Health Inspections 2023–present (tvy3-wexg)…");
  // The dataset has some typo dates in the future (e.g. 2031), so filter those out.
  const inspections = await soql<InspectionRow>("tvy3-wexg", {
    $select: "inspection_date,permit_number,dba,permit_type,street_address_clean,facility_rating_status,latitude,longitude",
    $where: `inspection_date <= '${todayIso}T23:59:59'`,
    $order: "inspection_date DESC",
  });
  console.log(`  ${inspections.length} inspections`);

  // Group inspections by permit, then index each permit by address.
  const byPermit = new Map<string, InspectionRow[]>();
  for (const r of inspections) {
    const key = r.permit_number ?? `${r.dba}|${r.street_address_clean}`;
    (byPermit.get(key) ?? byPermit.set(key, []).get(key)!).push(r);
  }
  const permitsByAddress = new Map<string, InspectionRow[][]>();
  for (const rows of byPermit.values()) {
    const k = addressKey(rows[0].street_address_clean);
    if (!k) continue;
    (permitsByAddress.get(k) ?? permitsByAddress.set(k, []).get(k)!).push(rows);
  }

  const cutoff = new Date(today.getTime() - SAFETY_WINDOW_DAYS * 86_400_000).toISOString();
  let matched = 0;
  const seen = new Set<string>();
  const restaurants: Restaurant[] = [];

  for (const b of businesses) {
    // One row per location. Skip duplicates from re-registrations.
    const dedupe = `${(b.dba_name ?? b.ownership_name ?? "").toUpperCase()}|${addressKey(b.full_business_address)}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    // Match to a permit at the same address. If several permits share it (food halls),
    // require the names to overlap.
    const candidates = permitsByAddress.get(addressKey(b.full_business_address) ?? "") ?? [];
    let best: InspectionRow[] | null = null;
    let bestScore = 0;
    for (const rows of candidates) {
      const score = Math.max(nameOverlap(b.dba_name, rows[0].dba), nameOverlap(b.ownership_name, rows[0].dba));
      if (score > bestScore) { best = rows; bestScore = score; }
    }
    if (!best && candidates.length === 1) best = candidates[0];

    let inspection: Restaurant["inspection"] = null;
    let safety: SafetyStatus = "unknown";
    let lat = b.location?.coordinates?.[1] ?? null;
    let lng = b.location?.coordinates?.[0] ?? null;
    if (best) {
      matched++;
      const graded = best.filter((r) => r.facility_rating_status); // newest first
      const recent = graded.filter((r) => r.inspection_date >= cutoff);
      const closures = recent.filter((r) => r.facility_rating_status === "Closure").length;
      const conditional = recent.filter((r) => r.facility_rating_status === "Conditional Pass").length;
      const last = graded[0] ?? best[0];
      inspection = {
        lastDate: last.inspection_date.slice(0, 10),
        lastStatus: last.facility_rating_status ?? "Not rated",
        closuresLast12mo: closures,
        conditionalLast12mo: conditional,
      };
      safety = closures > 0 ? "blocked" : conditional > 0 ? "caution" : graded.length ? "ok" : "unknown";
      if (lat == null && best[0].latitude) {
        lat = Number(best[0].latitude);
        lng = Number(best[0].longitude);
      }
    }

    restaurants.push({
      id: b.uniqueid,
      name: titleCase(b.dba_name || b.ownership_name || "Unknown"),
      owner: b.ownership_name ?? null,
      address: b.full_business_address ?? "",
      zip: b.business_zip ?? null,
      neighborhood: b.neighborhoods_analysis_boundaries ?? null,
      lat,
      lng,
      naics: b.self_reported_naics_code,
      segment: NAICS[b.self_reported_naics_code],
      permitType: best?.[0].permit_type ?? null,
      inspection,
      safety,
      preparedFoodAllowed: safety === "ok" || safety === "unknown",
    });
  }

  mkdirSync("data", { recursive: true });
  const meta = {
    generatedAt: today.toISOString(),
    sources: [
      "https://data.sf.gov/resource/g8m3-pdis.json (Registered Business Locations)",
      "https://data.sf.gov/resource/tvy3-wexg.json (Health Inspections 2023–Present)",
    ],
    notes:
      "NAICS codes are self-reported and unverified (Prop M). Inspection matches are by " +
      "address and name, so some are wrong. Safety uses inspections from the last 12 months.",
  };
  writeFileSync("data/sf-restaurants.json", JSON.stringify({ meta, restaurants }, null, 1));

  const counts = restaurants.reduce<Record<string, number>>((m, r) => ((m[r.safety] = (m[r.safety] ?? 0) + 1), m), {});
  console.log(`Wrote data/sf-restaurants.json: ${restaurants.length} restaurants, ${matched} matched to inspections`);
  console.log(`  safety: ${JSON.stringify(counts)}`);

  if (demoCount > 0) {
    // Demo set: geocoded, inspection-matched, mostly full-service, plus a few
    // caution/blocked donors so the food-safety rule shows up in the demo.
    const pool = restaurants.filter((r) => r.lat && r.inspection);
    const pick = (f: (r: Restaurant) => boolean, n: number) => pool.filter(f).slice(0, n);
    const flagged = [...pick((r) => r.safety === "blocked", 2), ...pick((r) => r.safety === "caution", 2)];
    const nCaterer = Math.round(demoCount * 0.1);
    const rest = [
      ...pick((r) => r.safety === "ok" && r.segment === "caterer", nCaterer),
      ...pick((r) => r.safety === "ok" && r.segment === "full_service", demoCount),
    ].slice(0, demoCount - flagged.length);
    const demo = [...rest, ...flagged];
    writeFileSync("data/demo-restaurants.json", JSON.stringify({ meta, restaurants: demo }, null, 1));
    console.log(`Wrote data/demo-restaurants.json: ${demo.length} restaurants`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
