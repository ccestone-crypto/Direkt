// Turns the merged tracks' records into routing input for one service date.
// Anything that can't be routed truthfully (missing coordinates, receiver
// closed that day, outside SF) is excluded and reported in `issues`, not guessed.

import type { Job, RoutingInput, Site, Vehicle } from "./types.ts";
import type { MatchRecord, ReceiverRecord, RestaurantRecord, SurplusBatchRecord } from "./contracts.ts";
import { WEEKDAYS } from "./contracts.ts";
import { parseTime } from "./routing.ts";

// Generous box around San Francisco (incl. Treasure Island); we're SF-only for now.
export const SF_BOUNDS = { minLat: 37.70, maxLat: 37.84, minLng: -122.53, maxLng: -122.35 };

export function inSanFrancisco(lat: number, lng: number): boolean {
  return lat >= SF_BOUNDS.minLat && lat <= SF_BOUNDS.maxLat && lng >= SF_BOUNDS.minLng && lng <= SF_BOUNDS.maxLng;
}

export interface AdapterIssue {
  kind: "restaurant" | "receiver" | "batch" | "match";
  id: string;
  message: string;
}

export interface BuildInputArgs {
  serviceDate: string; // YYYY-MM-DD (SF local)
  restaurants: RestaurantRecord[];
  receivers: ReceiverRecord[];
  batches: SurplusBatchRecord[];
  matches: MatchRecord[];
  vehicles?: Vehicle[]; // fleet partners; gig drivers are added by lib/drivers.ts
}

export function buildRoutingInput(args: BuildInputArgs): { input: RoutingInput; issues: AdapterIssue[] } {
  const issues: AdapterIssue[] = [];
  const weekday = weekdayOf(args.serviceDate);
  const sites = new Map<string, Site>();
  const restaurants = new Map<string, RestaurantRecord>();

  for (const r of args.restaurants) {
    if (!validCoord(r.lat, r.lng)) {
      issues.push({ kind: "restaurant", id: r.id, message: "Missing or invalid coordinates" });
      continue;
    }
    if (!inSanFrancisco(r.lat!, r.lng!)) {
      issues.push({ kind: "restaurant", id: r.id, message: "Outside San Francisco service area" });
      continue;
    }
    restaurants.set(r.id, r);
    sites.set(r.id, {
      id: r.id,
      kind: "supplier",
      name: r.name,
      address: /san francisco/i.test(r.address) ? r.address : `${r.address}, San Francisco, CA${r.zip ? ` ${r.zip}` : ""}`,
      lat: r.lat!,
      lng: r.lng!,
      instructions: r.instructions,
    });
  }

  const receivers = new Map<string, ReceiverRecord>();
  for (const r of args.receivers) {
    if (!validCoord(r.lat, r.lng)) {
      issues.push({ kind: "receiver", id: r.id, message: "Missing coordinates; geocode the address first" });
      continue;
    }
    if (!inSanFrancisco(r.lat!, r.lng!)) {
      issues.push({ kind: "receiver", id: r.id, message: "Outside San Francisco service area" });
      continue;
    }
    if (!r.acceptsDropoff) {
      issues.push({ kind: "receiver", id: r.id, message: "Doesn't accept drop-offs; only receiver pickup can serve it" });
    }
    receivers.set(r.id, r);
    sites.set(r.id, { id: r.id, kind: "receiver", name: r.name, address: r.address, lat: r.lat!, lng: r.lng!, contact: r.contact, instructions: r.instructions });
  }

  const batches = new Map(args.batches.map((b) => [b.id, b]));
  const jobs: Job[] = [];
  for (const m of args.matches) {
    if (m.receiverId === "compost") continue; // handled by the compost hauler, not routing
    const b = batches.get(m.batchId);
    if (!b) {
      issues.push({ kind: "match", id: m.batchId, message: "Match refers to an unknown batch" });
      continue;
    }
    const rcv = receivers.get(m.receiverId);
    if (!rcv || !sites.has(b.restaurantId)) {
      issues.push({ kind: "batch", id: b.id, message: !rcv ? `Receiver ${m.receiverId} unavailable` : `Restaurant ${b.restaurantId} unavailable` });
      continue;
    }
    const donor = restaurants.get(b.restaurantId)!;
    const prepared = b.prepared ?? b.temp !== "ambient";
    if (prepared && (!donor.preparedFoodAllowed || donor.safety === "blocked")) {
      issues.push({ kind: "batch", id: b.id, message: `${donor.name} can't donate prepared food right now (recent inspection: ${donor.safety})` });
      continue;
    }
    if (!rcv.acceptsTemps.includes(b.temp)) {
      issues.push({ kind: "batch", id: b.id, message: `${rcv.name} doesn't accept ${b.temp} food` });
      continue;
    }
    if (b.temp === "cold" && !rcv.hasColdStorage) {
      issues.push({ kind: "batch", id: b.id, message: `${rcv.name} has no cold storage` });
      continue;
    }
    const ready = parseTime(b.readyAt);
    const deadline = b.mustDeliverBy ? parseTime(b.mustDeliverBy) : Infinity;
    const window = (rcv.receivingHours[weekday] ?? [])
      .map((h) => ({ open: parseTime(h.open), close: Math.min(parseTime(h.close), deadline) }))
      .find((h) => h.close > ready && h.close > h.open);
    if (!window) {
      issues.push({ kind: "batch", id: b.id, message: `${rcv.name} isn't receiving on ${weekday} after ${b.readyAt}` });
      continue;
    }
    jobs.push({
      id: `job-${b.id}`,
      batchId: b.id,
      description: b.description,
      pickupSiteId: b.restaurantId,
      dropoffSiteId: rcv.id,
      lbs: b.lbs,
      temp: b.temp,
      cuFt: b.cuFt,
      pickupWindow: { start: b.readyAt, end: b.availableUntil },
      dropoffWindow: { start: hhmm(window.open), end: hhmm(window.close) },
      maxRideMinutes: b.maxRideMinutes,
    });
  }

  // Only ship sites that a job actually touches.
  const used = new Set(jobs.flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  return {
    input: { sites: [...sites.values()].filter((s) => used.has(s.id)), vehicles: args.vehicles ?? [], jobs },
    issues,
  };
}

export function weekdayOf(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad serviceDate "${date}" (expected YYYY-MM-DD)`);
  return WEEKDAYS[d.getUTCDay()];
}

function validCoord(lat?: number | null, lng?: number | null): boolean {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng);
}

function hhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(Math.round(min % 60)).padStart(2, "0")}`;
}
