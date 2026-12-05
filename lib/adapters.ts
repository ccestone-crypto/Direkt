// Turns the merged tracks' records into routing input for one service date.
// Anything that can't be routed truthfully (missing coordinates, receiver
// closed that day, outside SF) is excluded and reported in `issues`, not guessed.

import type { FoodCategory, Job, Restaurant, RoutingInput, Site, SurplusEntry, Temp, Vehicle } from "./types.ts";
import { CATEGORIES } from "./types.ts";
import { lineDeduction } from "./deduction.ts";
import { preparedFoodHold } from "./surplus.ts";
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
      const sfo = r.zip === "94128" || /airport/i.test(r.address);
      issues.push({ kind: "restaurant", id: r.id, message: sfo ? "At SFO (San Mateo County), outside the SF service area" : "Outside San Francisco service area" });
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
      // Leaving a batch unrouted forfeits its deduction, so weight by value ($100 ≈ +1).
      priority: b.deductionUsd != null ? 1 + b.deductionUsd / 100 : undefined,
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

// ---------- Track A surplus entries → routable batches ----------

/** Which temperature class a food category travels in. */
export const CATEGORY_TEMP: Record<FoodCategory, Temp> = {
  hot_prepared: "hot",
  cold_prepared: "cold",
  protein: "cold",
  dairy: "cold",
  frozen: "cold", // travels in a refrigerated vehicle, like other chilled food
  produce: "ambient",
  bakery: "ambient",
  packaged: "ambient",
};

export interface EntryBatchOptions {
  handoffMinutes?: number; // how long after readyAt the kitchen can hand food over (default 120)
  hotMaxRideMinutes?: number; // food-safety limit for hot food in a vehicle (default 60)
  timeZone?: string; // default America/Los_Angeles
}

/**
 * Splits one surplus entry (Clara's entry screen) into one batch per temperature
 * class, since hot, cold and ambient food ride differently. Items held back for food
 * safety stay out and are reported. Each batch carries its deduction so routing can
 * favor high-value batches when capacity is short.
 */
export function batchesFromEntry(
  entry: SurplusEntry,
  location: Pick<Restaurant, "id" | "safety" | "inspection">,
  opts: EntryBatchOptions = {},
): { batches: SurplusBatchRecord[]; issues: AdapterIssue[] } {
  const issues: AdapterIssue[] = [];
  const hold = preparedFoodHold(location);
  const ready = localHHMM(entry.readyAt, opts.timeZone ?? "America/Los_Angeles");
  const until = hhmm(parseTime(ready) + (opts.handoffMinutes ?? 120));
  const groups = new Map<Temp, { lbs: number; names: string[]; deduction: number; prepared: boolean }>();
  for (const item of entry.items) {
    if (hold && CATEGORIES[item.category].prepared) {
      issues.push({ kind: "batch", id: `${entry.id}:${item.id}`, message: hold });
      continue;
    }
    const temp = CATEGORY_TEMP[item.category];
    const g = groups.get(temp) ?? { lbs: 0, names: [], deduction: 0, prepared: false };
    g.lbs += item.pounds;
    g.names.push(item.name);
    g.deduction += lineDeduction(
      { name: item.name, quantity: item.quantity, unitBasis: item.unitBasis, unitFmv: item.unitFmv },
      { safeHarbor: entry.safeHarbor },
    ).deduction;
    g.prepared ||= CATEGORIES[item.category].prepared;
    groups.set(temp, g);
  }
  const batches: SurplusBatchRecord[] = [...groups].map(([temp, g]) => ({
    id: `${entry.id}-${temp}`,
    restaurantId: entry.locationId,
    description: g.names.join(", "),
    lbs: Math.round(g.lbs * 10) / 10,
    temp,
    prepared: g.prepared,
    readyAt: ready,
    availableUntil: until,
    maxRideMinutes: temp === "hot" ? (opts.hotMaxRideMinutes ?? 60) : undefined,
    deductionUsd: Math.round(g.deduction * 100) / 100,
  }));
  return { batches, issues };
}

/** Fills missing restaurant coordinates from a geocode overlay (data/restaurant-geocodes.json). */
export function applyGeocodes<T extends { id: string; lat: number | null; lng: number | null }>(
  restaurants: T[],
  overlay: Record<string, { lat: number; lng: number }>,
): T[] {
  return restaurants.map((r) => (r.lat == null && overlay[r.id] ? { ...r, lat: overlay[r.id].lat, lng: overlay[r.id].lng } : r));
}

function localHHMM(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad readyAt "${iso}"`);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = parts.find((p) => p.type === "hour")!.value;
  const m = parts.find((p) => p.type === "minute")!.value;
  return `${h}:${m}`;
}
