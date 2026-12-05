/**
 * Builds data/sf-restaurants.json from two DataSF datasets (no API key needed):
 *
 *   g8m3-pdis  Registered Business Locations: the base list of food businesses and addresses
 *   tvy3-wexg  Health Inspections, 2023–Present: coordinates and a food-safety signal
 *
 * Uses data.sf.gov. The old data.sfgov.org domain stopped working after Nov. 20, 2026.
 *
 * Donors are restaurants, caterers and contract food service, plus grocery stores,
 * specialty food markets and grocery wholesalers (SB 1383 Tier 1 generators).
 * The file names still say "restaurants" for compatibility.
 *
 * Usage: node scripts/fetch-restaurants.ts [--demo 40]
 *   --demo N  also writes data/demo-restaurants.json: the locations already in
 *             data/group.json and the current demo file (so IDs stay stable),
 *             filled up to N restaurants, plus a few grocers and wholesalers
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { GROCERY_SEGMENTS as GROCERY_SEGMENT_LIST } from "../lib/types.ts";

const BASE = "https://data.sf.gov/resource";

// Since Prop M this column holds only the self-reported code, so some entries are misclassified.
const NAICS: Record<string, string> = {
  "722511": "full_service",
  "722513": "limited_service",
  "722320": "caterer",
  "722310": "food_service_contractor",
  // Grocery retail and wholesale. Liquor and convenience stores are left out.
  "445110": "grocery",
  "445100": "grocery",
  "445230": "specialty_market", // fruit and vegetable markets
  "445240": "specialty_market", // meat markets
  "424410": "food_wholesaler", // general-line grocery wholesalers
  "424490": "food_wholesaler", // other grocery wholesalers
};
const GROCERY_SEGMENTS = new Set(GROCERY_SEGMENT_LIST);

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
  const bySeg = restaurants.reduce<Record<string, number>>((m, r) => ((m[r.segment] = (m[r.segment] ?? 0) + 1), m), {});
  console.log(`Wrote data/sf-restaurants.json: ${restaurants.length} locations, ${matched} matched to inspections`);
  console.log(`  segments: ${JSON.stringify(bySeg)}`);
  console.log(`  safety: ${JSON.stringify(counts)}`);

  if (demoCount > 0) {
    // Keep every location the demo already uses, so group.json and scenarios keep working.
    const readIds = (path: string, f: (j: any) => string[]) =>
      existsSync(path) ? f(JSON.parse(readFileSync(path, "utf8"))) : [];
    const keep = new Set([
      ...readIds("data/group.json", (j) => j.locationIds),
      ...readIds("data/demo-restaurants.json", (j) => j.restaurants.map((r: Restaurant) => r.id)),
    ]);
    const byId = new Map(restaurants.map((r) => [r.id, r]));
    const demo: Restaurant[] = [...keep].map((id) => byId.get(id)).filter((r): r is Restaurant => Boolean(r));
    const missing = [...keep].filter((id) => !byId.has(id));
    if (missing.length) console.warn(`  ${missing.length} demo locations are no longer open in DataSF: ${missing.join(", ")}`);

    // Fill up: geocoded and inspection-matched, mostly full-service, plus a few
    // caution/blocked donors so the food-safety rule shows up in the demo.
    const pool = restaurants.filter((r) => r.lat && r.inspection && !demo.includes(r));
    const pick = (f: (r: Restaurant) => boolean, n: number) => pool.filter(f).slice(0, Math.max(0, n));
    const isFood = (r: Restaurant) => !GROCERY_SEGMENTS.has(r.segment);
    const nFood = demo.filter(isFood).length;
    if (nFood < demoCount) {
      const flagged = [...pick((r) => r.safety === "blocked" && isFood(r), 2), ...pick((r) => r.safety === "caution" && isFood(r), 2)];
      demo.push(...flagged, ...pick((r) => r.safety === "ok" && r.segment === "full_service", demoCount - nFood - flagged.length));
    }
    // A few grocers and wholesalers with clean inspections. NAICS codes are self-reported
    // (coffee shops call themselves grocers), so also require a market or wholesale
    // health permit, largest stores first: they're the likely SB 1383 Tier 1 generators.
    const has = (seg: string) => demo.filter((r) => r.segment === seg).length;
    const sizeRank = (p: string | null) =>
      !p ? 9 : /SUPERMARKET/.test(p) ? 0 : /10001|20001/.test(p) ? 1 : /5001 - 10000/.test(p) ? 2 : /RETAIL MKTS|WHOLESALE|PROCESS|WAREHOUSE/.test(p) ? 3 : 9;
    const pickGrocer = (seg: string, n: number) =>
      pool
        .filter((r) => r.safety === "ok" && r.segment === seg && sizeRank(r.permitType) < 9)
        .filter((r) => seg !== "food_wholesaler" || /WHOLESALE/.test(r.permitType ?? ""))
        .sort((a, b) => sizeRank(a.permitType) - sizeRank(b.permitType))
        .slice(0, Math.max(0, n));
    demo.push(
      ...pickGrocer("grocery", 3 - has("grocery")),
      ...pickGrocer("food_wholesaler", 2 - has("food_wholesaler")),
      ...pickGrocer("specialty_market", 1 - has("specialty_market")),
    );
    writeFileSync("data/demo-restaurants.json", JSON.stringify({ meta, restaurants: demo }, null, 1));
    const segs = demo.reduce<Record<string, number>>((m, r) => ((m[r.segment] = (m[r.segment] ?? 0) + 1), m), {});
    console.log(`Wrote data/demo-restaurants.json: ${demo.length} locations ${JSON.stringify(segs)}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
