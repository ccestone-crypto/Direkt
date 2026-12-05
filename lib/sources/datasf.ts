// Receiver candidates from DataSF (DPH health inspections, 2024–present).
// Restaurants come from Track A's scripts/fetch-restaurants.ts; this file only
// finds meal programs. Uses data.sf.gov (data.sfgov.org stopped working Nov 20, 2026).
// Each facility appears once per inspection, so rows are de-duplicated by permit
// number, keeping the most recent inspection.

import type { SourceRef } from "../contracts.ts";

export const SF_HEALTH_INSPECTIONS = {
  name: "DataSF Health Inspection Scores (2024-Present)",
  domain: "data.sf.gov",
  datasetId: "tvy3-wexg",
  url: "https://data.sf.gov/d/tvy3-wexg",
};

function squash(s: string) {
  return s.replace(/\s+/g, " ").trim();
}

function titleCase(s: string) {
  return squash(s)
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/'S\b/g, "'s");
}

/** DPH permit types held by meal programs, which makes them receiver candidates. */
export const CHARITABLE_FEEDING_PERMITS = [
  "Limited Service Charitable Feeding Operation",
  "Senior Nutrition Center",
];

export interface ReceiverCandidate {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  permitType: string;
  source: SourceRef;
  /** Fields routing needs that DPH doesn't publish; fill from SF Environment / HSA lists or a call. */
  needsVerification: ["receivingHours", "acceptsTemps", "hasColdStorage", "acceptsDropoff", "canPickUp"];
}

/** Real meal-program locations. Not routable until their hours and food rules are confirmed. */
export async function fetchSfCharitableFeedingSites(opts: { appToken?: string } = {}): Promise<ReceiverCandidate[]> {
  const list = CHARITABLE_FEEDING_PERMITS.map((p) => `'${p}'`).join(",");
  const params = new URLSearchParams({
    $select: "permit_number,dba,permit_type,street_address_clean,latitude,longitude,inspection_date",
    $where: `permit_type in (${list}) AND latitude IS NOT NULL`,
    $order: "inspection_date DESC",
    $limit: "5000",
  });
  const url = `https://${SF_HEALTH_INSPECTIONS.domain}/resource/${SF_HEALTH_INSPECTIONS.datasetId}.json?${params}`;
  const res = await fetch(url, { headers: opts.appToken ? { "X-App-Token": opts.appToken } : {}, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`DataSF HTTP ${res.status}`);
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const seen = new Map<string, ReceiverCandidate>();
  for (const r of (await res.json()) as any[]) {
    if (!r.permit_number || seen.has(r.permit_number)) continue;
    if (r.inspection_date && Date.parse(r.inspection_date) > now) continue; // a few rows are future-dated typos
    const lat = Number(r.latitude);
    const lng = Number(r.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0) continue;
    seen.set(r.permit_number, {
      id: `dph-${r.permit_number}`,
      name: titleCase(r.dba ?? ""),
      address: `${squash(r.street_address_clean ?? "")}, San Francisco, CA`,
      lat,
      lng,
      permitType: r.permit_type,
      source: { name: SF_HEALTH_INSPECTIONS.name, url: SF_HEALTH_INSPECTIONS.url, recordId: r.permit_number, retrievedOn: today },
      needsVerification: ["receivingHours", "acceptsTemps", "hasColdStorage", "acceptsDropoff", "canPickUp"],
    });
  }
  return [...seen.values()];
}
