// Supplier-facing outputs: what a restaurant group hands to its logistics carriers.

import type { PlannedRoute, RoutePlan, Temp, UnassignedJob } from "./types.ts";

export interface SupplierPickup {
  siteName: string;
  address: string;
  batchId: string;
  description: string;
  lbs: number;
  temp: Temp;
  carrier: string;
  vehicleLabel: string;
  pickupWindow: string;
  pickupEta: string;
  deliverTo: string;
  deliverEta: string;
}

export interface CarrierPacket {
  carrier: string;
  routes: PlannedRoute[];
  csv: string;
}

export interface SupplierManifest {
  generatedAt: string;
  supplierSiteIds: string[] | "all";
  pickups: SupplierPickup[];
  carriers: CarrierPacket[];
  unassigned: UnassignedJob[];
}

/**
 * The supplier's view of a plan: every pickup at their sites, grouped into one
 * packet per carrier. Pass no site ids to include every supplier in the plan.
 */
export function supplierManifest(plan: RoutePlan, supplierSiteIds?: string[]): SupplierManifest {
  const mine = (siteId: string) => !supplierSiteIds || supplierSiteIds.includes(siteId);
  const pickups: SupplierPickup[] = [];
  const byCarrier = new Map<string, PlannedRoute[]>();

  for (const r of plan.routes) {
    const ours = r.stops.filter((s) => s.type === "pickup" && mine(s.siteId));
    if (ours.length === 0) continue;
    for (const p of ours) {
      const drop = r.stops.find((s) => s.type === "dropoff" && s.jobId === p.jobId)!;
      pickups.push({
        siteName: p.siteName,
        address: p.address,
        batchId: p.batchId,
        description: p.description,
        lbs: p.lbs,
        temp: p.temp,
        carrier: r.carrier,
        vehicleLabel: r.vehicleLabel,
        pickupWindow: `${p.window.start}–${p.window.end}`,
        pickupEta: p.serviceStart,
        deliverTo: drop.siteName,
        deliverEta: drop.serviceStart,
      });
    }
    const list = byCarrier.get(r.carrier) ?? [];
    list.push(r);
    byCarrier.set(r.carrier, list);
  }

  pickups.sort((a, b) => a.siteName.localeCompare(b.siteName) || a.pickupEta.localeCompare(b.pickupEta));
  return {
    generatedAt: plan.generatedAt,
    supplierSiteIds: supplierSiteIds ?? "all",
    pickups,
    carriers: [...byCarrier].map(([carrier, routes]) => ({ carrier, routes, csv: routesToCSV(routes) })),
    unassigned: plan.unassigned.filter((u) => mine(u.pickupSiteId)),
  };
}

/** One row per stop — the format most dispatch tools and spreadsheets accept. */
export function routesToCSV(routes: PlannedRoute[]): string {
  const header = [
    "carrier", "vehicle", "vehicle_type", "stop_seq", "stop_type", "site", "address", "lat", "lng",
    "window_start", "window_end", "eta", "depart", "batch_id", "description", "lbs", "temp",
    "load_after_lbs", "instructions",
  ];
  const rows = [header.join(",")];
  for (const r of routes) {
    rows.push(
      [r.carrier, r.vehicleLabel, r.vehicleType, 0, "start", r.start.label, "", r.start.lat, r.start.lng, "", "", r.start.departAt, r.start.departAt, "", "", "", "", 0, ""]
        .map(csvCell)
        .join(","),
    );
    for (const s of r.stops) {
      rows.push(
        [
          r.carrier, r.vehicleLabel, r.vehicleType, s.seq, s.type, s.siteName, s.address, s.lat, s.lng,
          s.window.start, s.window.end, s.serviceStart, s.depart, s.batchId, s.description, s.lbs, s.temp,
          s.loadAfterLbs, s.instructions ?? "",
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return rows.join("\n") + "\n";
}

/** GeoJSON FeatureCollection for Leaflet/Mapbox: route lines, stops, vehicle starts. */
export function planToGeoJSON(plan: RoutePlan) {
  const features: any[] = [];
  for (const r of plan.routes) {
    const line = r.geometry ?? {
      type: "LineString",
      coordinates: [[r.start.lng, r.start.lat], ...r.stops.map((s) => [s.lng, s.lat])],
    };
    features.push({
      type: "Feature",
      geometry: line,
      properties: { kind: "route", vehicleId: r.vehicleId, vehicle: r.vehicleLabel, carrier: r.carrier, color: r.color, miles: r.totalMiles, minutes: r.totalMinutes },
    });
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [r.start.lng, r.start.lat] },
      properties: { kind: "start", vehicleId: r.vehicleId, vehicle: r.vehicleLabel, label: r.start.label, departAt: r.start.departAt, color: r.color },
    });
    for (const s of r.stops) {
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lng, s.lat] },
        properties: { kind: s.type, vehicleId: r.vehicleId, vehicle: r.vehicleLabel, seq: s.seq, site: s.siteName, eta: s.serviceStart, lbs: s.lbs, temp: s.temp, batchId: s.batchId, color: r.color },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

/** Plain-text packet per carrier, ready to print or paste into an email. */
export function carrierPacketText(manifest: SupplierManifest): string {
  const out: string[] = [];
  const tempLabel = (t: Temp) => (t === "cold" ? "COLD ≤41°F" : t === "hot" ? "HOT ≥135°F" : "ambient");
  for (const c of manifest.carriers) {
    out.push(`=== ${c.carrier} ===`);
    for (const r of c.routes) {
      out.push(`\n${r.vehicleLabel}: depart ${r.start.label} at ${r.start.departAt}; ${r.stops.length} stops, ${r.totalMiles} mi, done ~${r.endAt}`);
      for (const s of r.stops) {
        const verb = s.type === "pickup" ? "PICK UP" : "DROP OFF";
        out.push(`  ${s.seq}. ${s.serviceStart}  ${verb}  ${s.siteName}, ${s.address}`);
        out.push(`     ${s.lbs} lbs ${s.description} [${tempLabel(s.temp)}], batch ${s.batchId}; window ${s.window.start}–${s.window.end}; on board after: ${s.loadAfterLbs} lbs`);
        if (s.instructions) out.push(`     Note: ${s.instructions}`);
      }
    }
    out.push("");
  }
  if (manifest.unassigned.length) {
    out.push("=== NOT ROUTED: needs another plan (hold, staff meal, or compost) ===");
    for (const u of manifest.unassigned) out.push(`  ${u.batchId}: ${u.lbs} lbs ${u.description}. ${u.reason}`);
  }
  return out.join("\n") + "\n";
}

function csvCell(v: unknown): string {
  const raw = String(v ?? "");
  const s = typeof v === "string" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw; // spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
