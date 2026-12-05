/**
 * Matching engine (Track B, Step 3).
 *
 * A logged surplus entry is split into batches, one per food category. Each
 * batch goes through hard filters for every receiver:
 *
 *   1. the receiver accepts the category
 *   2. it has cold storage if the food must stay cold, and a freezer for frozen food
 *   3. it has room tonight, and the batch meets its minimum weight
 *   4. it's open when the food arrives (or opens later, while the food is still safe)
 *   5. the trip fits the food's spoil window (3 hours for hot food, 48 for produce)
 *
 * Receivers that pass are scored in dollars:
 *
 *   score = deduction × marginalRate − trip cost + need priority + reliability bonus − wait
 *
 *   trip cost = fixed cost per trip + road miles × cost per mile, or
 *               0 when the receiver collects for free (the food bank over 300 lb), or
 *               the carrier's fee when a food rescue service such as ExtraFood takes it
 *   wait      = hours the food sits at the restaurant waiting for the receiver to open × a small
 *               penalty, so tonight's delivery beats tomorrow morning's when scores are close
 *
 * Carriers collect at the donor and place the food with their own partner agencies,
 * so a batch handed to a carrier is not sent to lib/routing.ts. The highest score wins. If nothing passes the filters, or the best score
 * isn't above zero, the batch goes to compost on site with the reason. Compost
 * isn't a charitable gift, so the batch earns no deduction.
 *
 * Distances are straight-line (haversine) × 1.3. The routing step (lib/routing.ts)
 * refines them with real road times.
 */
import { cents } from "./deduction.ts";
import { haversineMiles } from "./osrm.ts";
import { summarizeEntry, type TaxProfile } from "./surplus.ts";
import {
  CATEGORIES,
  type DayKey,
  type FoodCategory,
  type Job,
  type LatLng,
  type Receiver,
  type Restaurant,
  type Site,
  type SurplusEntry,
  type Temp,
} from "./types.ts";

// ---------- batches ----------

/** How long each category stays safe to donate after it's ready. */
export const SPOIL_HOURS: Record<FoodCategory, number> = {
  hot_prepared: 3,
  cold_prepared: 24,
  protein: 24,
  dairy: 72,
  frozen: 24 * 30, // while it stays frozen; it travels in a refrigerated vehicle
  produce: 48,
  bakery: 48,
  packaged: 24 * 30,
};

export function tempOf(category: FoodCategory): Temp {
  if (category === "hot_prepared") return "hot";
  return CATEGORIES[category].tempControlled ? "cold" : "ambient";
}

export interface BatchItem {
  name: string;
  quantity: number;
  unit: string;
  pounds: number;
  deduction: number;
}

export interface Batch {
  id: string;
  entryId: string;
  locationId: string;
  category: FoodCategory;
  temp: Temp;
  items: BatchItem[];
  pounds: number;
  /** Deduction if the batch is donated. */
  deduction: number;
  readyAt: string;
  spoilBy: string;
  /** Held back by the food-safety rule. It goes straight to compost. */
  heldBack: boolean;
  heldBackReason: string | null;
}

/** Split a logged entry into one batch per food category. Held-back food becomes its own batch. */
export function buildBatches(
  entry: SurplusEntry,
  location: Pick<Restaurant, "safety" | "inspection">,
  tax: TaxProfile,
): Batch[] {
  const summary = summarizeEntry(entry.items, { safeHarbor: entry.safeHarbor, location, tax });
  const groups = new Map<string, Batch>();
  for (const item of entry.items) {
    const line = summary.lines.find((l) => l.itemId === item.id)!;
    const key = `${item.category}${line.heldBack ? ":held" : ""}`;
    let b = groups.get(key);
    if (!b) {
      const readyMs = Date.parse(entry.readyAt);
      b = {
        id: `${entry.id}-${item.category}${line.heldBack ? "-held" : ""}`,
        entryId: entry.id,
        locationId: entry.locationId,
        category: item.category,
        temp: tempOf(item.category),
        items: [],
        pounds: 0,
        deduction: 0,
        readyAt: entry.readyAt,
        spoilBy: new Date(readyMs + SPOIL_HOURS[item.category] * 3_600_000).toISOString(),
        heldBack: line.heldBack,
        heldBackReason: line.heldBackReason,
      };
      groups.set(key, b);
    }
    b.items.push({ name: item.name, quantity: item.quantity, unit: item.unit, pounds: item.pounds, deduction: line.deduction });
    b.pounds = Math.round((b.pounds + item.pounds) * 10) / 10;
    b.deduction = cents(b.deduction + line.deduction);
  }
  return [...groups.values()];
}

// ---------- distance and time ----------

export const ROAD_FACTOR = 1.3;

export function roadMiles(a: LatLng, b: LatLng): number {
  return haversineMiles(a, b) * ROAD_FACTOR;
}

const DAYS: DayKey[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const SF_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Day of week and minutes since midnight in San Francisco. */
export function sfClock(d: Date): { day: number; minutes: number } {
  const parts = Object.fromEntries(SF_CLOCK.formatToParts(d).map((p) => [p.type, p.value]));
  const day = DAYS.indexOf(parts.weekday.toLowerCase().slice(0, 3) as DayKey);
  return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function hhmmToMin(s: string): number {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
}

/** "HH:MM" that keeps counting past 24:00, as lib/routing.ts expects for windows that run past midnight. */
export function minToHHMM(min: number): string {
  const m = Math.round(min);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export interface Opening {
  /** When the food can be handed over: arrival, or opening time if it arrives early. */
  at: Date;
  closes: Date;
  opens: Date;
}

/** First time at or after `arrival` that the receiver is open, looking up to a week ahead. */
export function nextOpening(receiver: Pick<Receiver, "hours">, arrival: Date): Opening | null {
  const { day, minutes } = sfClock(arrival);
  const dayStart = arrival.getTime() - minutes * 60_000 - arrival.getUTCSeconds() * 1000 - arrival.getUTCMilliseconds();
  for (let offset = 0; offset <= 7; offset++) {
    const windows = [...(receiver.hours[DAYS[(day + offset) % 7]] ?? [])].sort((a, b) => hhmmToMin(a[0]) - hhmmToMin(b[0]));
    for (const [s, e] of windows) {
      const opens = dayStart + offset * 86_400_000 + hhmmToMin(s) * 60_000;
      const closes = dayStart + offset * 86_400_000 + hhmmToMin(e) * 60_000;
      if (closes < arrival.getTime()) continue;
      return { at: new Date(Math.max(arrival.getTime(), opens)), opens: new Date(opens), closes: new Date(closes) };
    }
  }
  return null;
}

export function formatSF(d: Date | string): string {
  return new Date(d).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

// ---------- matching ----------

export interface MatchOptions {
  marginalRate: number;
  /** Cost per road mile for food that needs a refrigerated or insulated vehicle. */
  costPerMileTempControlled?: number;
  /** Cost per road mile for shelf-stable food (volunteer car). */
  costPerMileAmbient?: number;
  /** Fixed cost of sending anyone at all: driver time, handling, the stop itself. */
  tripFixedCost?: number;
  /** Dollars added per point of reliability (0 to 1). */
  reliabilityWeight?: number;
  /** Extra dollars when the batch is in a category the receiver says it needs. */
  needsBonus?: number;
  /** Dollars per hour the food waits at the restaurant for the receiver to open. */
  waitPenaltyPerHour?: number;
  speedMph?: number;
  handlingMinutes?: number;
}

const DEFAULTS = {
  costPerMileTempControlled: 1.25,
  costPerMileAmbient: 0.7,
  tripFixedCost: 6,
  reliabilityWeight: 1,
  needsBonus: 1,
  waitPenaltyPerHour: 0.15,
  speedMph: 15,
  handlingMinutes: 10,
};

export interface ScoreBreakdown {
  taxValue: number;
  tripCost: number;
  need: number;
  reliability: number;
  wait: number;
  score: number;
}

/**
 * How the batch reaches the receiver:
 *   deliver          a driver takes it from the donor (lib/routing.ts plans the trip)
 *   receiver_pickup  the receiver collects for free with its own van (e.g. the food bank over 300 lb)
 *   carrier          a food rescue service collects and places it with its own partners
 */
export type Handoff = "deliver" | "receiver_pickup" | "carrier";

export interface Candidate {
  receiverId: string;
  receiverName: string;
  handoff: Handoff;
  /** Road miles from the donor (0 for carriers, which come to the donor). */
  miles: number;
  /** When the food would be handed over, if it can be. */
  deliverAt: string | null;
  passed: boolean;
  /** Why it failed the hard filters (empty if it passed). */
  failures: string[];
  breakdown: ScoreBreakdown | null;
}

export type Destination =
  | {
      kind: "receiver";
      receiverId: string;
      receiverName: string;
      handoff: Handoff;
      miles: number;
      /** When the food leaves the donor's hands: delivery time, or the carrier's pickup time. */
      deliverAt: string;
      /** Receiving window that delivery falls in. */
      opens: string;
      closes: string;
      breakdown: ScoreBreakdown;
      /** True when delivery waits for the receiver to open (e.g. the food bank tomorrow morning). */
      waitsForOpening: boolean;
    }
  | {
      kind: "compost";
      reason: string;
      reasonCode: "food_safety_hold" | "no_receiver" | "not_worth_trip";
    };

export interface BatchMatch {
  batch: Batch;
  destination: Destination;
  /** Every receiver considered, best first. */
  candidates: Candidate[];
  /** Deduction actually earned: the batch deduction if donated, 0 if composted. */
  deductionKept: number;
}

export interface MatchResult {
  matches: BatchMatch[];
  totals: {
    batches: number;
    donated: number;
    composted: number;
    poundsDonated: number;
    poundsComposted: number;
    deductionKept: number;
    deductionLost: number;
  };
  /** Capacity left at each receiver after these assignments. */
  capacityLeft: Record<string, number>;
}

/**
 * Match batches to receivers. Batches are taken in order of deduction value, so
 * when receivers are short on room the most valuable food gets it first.
 */
export function matchBatches(
  batches: Batch[],
  receivers: Receiver[],
  origins: Record<string, LatLng>,
  options: MatchOptions,
  capacityUsed: Record<string, number> = {},
): MatchResult {
  const o = { ...DEFAULTS, ...options };
  const capacityLeft: Record<string, number> = Object.fromEntries(
    receivers.map((r) => [r.id, Math.max(0, r.capacityLbsTonight - (capacityUsed[r.id] ?? 0))]),
  );

  const order = [...batches].sort((a, b) => Number(b.heldBack) - Number(a.heldBack) || b.deduction - a.deduction);
  const results = new Map<string, BatchMatch>();

  for (const batch of order) {
    if (batch.heldBack) {
      results.set(batch.id, {
        batch,
        destination: { kind: "compost", reasonCode: "food_safety_hold", reason: batch.heldBackReason ?? "Held back for food safety." },
        candidates: [],
        deductionKept: 0,
      });
      continue;
    }

    const origin = origins[batch.locationId];
    if (!origin) throw new Error(`No coordinates for location ${batch.locationId}`);
    const label = CATEGORIES[batch.category].label.toLowerCase();
    const ready = new Date(batch.readyAt);
    const spoilBy = new Date(batch.spoilBy);
    const perMile = CATEGORIES[batch.category].tempControlled ? o.costPerMileTempControlled : o.costPerMileAmbient;

    const candidates: Candidate[] = receivers.map((r) => {
      const isCarrier = r.type === "carrier";
      const handoff: Handoff = isCarrier
        ? "carrier"
        : r.ownVan && r.freePickupMinLbs !== undefined && batch.pounds >= r.freePickupMinLbs
          ? "receiver_pickup"
          : "deliver";
      const miles = isCarrier ? 0 : Math.round(roadMiles(origin, r) * 10) / 10;
      const failures: string[] = [];
      if (!r.accepts.includes(batch.category)) failures.push(`Doesn't take ${label}`);
      if (batch.temp === "cold" && !r.coldStorage) failures.push("No cold storage");
      if (batch.category === "frozen" && !r.freezer) failures.push("No freezer");
      if (r.minLbs !== undefined && batch.pounds < r.minLbs) failures.push(`Takes at least ${r.minLbs} lb`);
      const room = capacityLeft[r.id];
      if (room < batch.pounds) failures.push(room <= 0 ? "At capacity" : `Room for only ${room} lb`);

      // A carrier's driver comes to the donor; everyone else is a drive away.
      const travelMin = isCarrier ? (r.handoffLeadMinutes ?? 60) : (miles / o.speedMph) * 60 + o.handlingMinutes;
      const arrival = new Date(ready.getTime() + travelMin * 60_000);
      const opening = nextOpening(r, arrival);
      let deliverAt: string | null = null;
      if (!opening) {
        failures.push("No receiving hours this week");
      } else if (opening.at > spoilBy) {
        failures.push(`Next open ${formatSF(opening.at)}, after the food's safe window ends ${formatSF(spoilBy)}`);
      } else {
        deliverAt = opening.at.toISOString();
      }

      let breakdown: ScoreBreakdown | null = null;
      if (failures.length === 0) {
        const taxValue = cents(batch.deduction * o.marginalRate);
        const tripCost = cents(
          handoff === "carrier" ? (r.handoffFee ?? 0) : handoff === "receiver_pickup" ? 0 : o.tripFixedCost + miles * perMile,
        );
        const need = cents(r.needPriority + (r.needs.includes(batch.category) ? o.needsBonus : 0));
        const reliability = cents(r.reliability * o.reliabilityWeight);
        const waitHours = Math.max(0, (Date.parse(deliverAt!) - arrival.getTime()) / 3_600_000);
        const wait = cents(waitHours * o.waitPenaltyPerHour);
        breakdown = { taxValue, tripCost, need, reliability, wait, score: cents(taxValue - tripCost + need + reliability - wait) };
      }
      return { receiverId: r.id, receiverName: r.name, handoff, miles, deliverAt, passed: failures.length === 0, failures, breakdown };
    });

    candidates.sort(
      (a, b) =>
        Number(b.passed) - Number(a.passed) ||
        (b.breakdown?.score ?? 0) - (a.breakdown?.score ?? 0) ||
        a.miles - b.miles,
    );

    const best = candidates[0];
    let destination: Destination;
    if (best?.passed && best.breakdown!.score > 0) {
      const r = receivers.find((x) => x.id === best.receiverId)!;
      const opening = nextOpening(r, new Date(best.deliverAt!))!;
      capacityLeft[r.id] = Math.round((capacityLeft[r.id] - batch.pounds) * 10) / 10;
      destination = {
        kind: "receiver",
        receiverId: r.id,
        receiverName: r.name,
        handoff: best.handoff,
        miles: best.miles,
        deliverAt: best.deliverAt!,
        opens: opening.opens.toISOString(),
        closes: opening.closes.toISOString(),
        breakdown: best.breakdown!,
        waitsForOpening: opening.opens.getTime() > ready.getTime() + 60 * 60_000,
      };
    } else if (best?.passed) {
      const b = best.breakdown!;
      const where = best.handoff === "carrier" ? "charges" : `is ${best.miles} mi away:`;
      destination = {
        kind: "compost",
        reasonCode: "not_worth_trip",
        reason:
          `Not worth the trip. The best option, ${best.receiverName}, ${where} ` +
          `$${b.tripCost.toFixed(2)} to get there for $${b.taxValue.toFixed(2)} in tax savings.`,
      };
    } else {
      const takers = candidates
        .filter((c) => !c.failures.some((f) => f.startsWith("Doesn't take")))
        .sort((a, b) => a.miles - b.miles);
      const tooLate = takers.length > 0 && takers.every((c) => c.failures.some((f) => f.startsWith("Next open") || f.startsWith("No receiving")));
      destination = {
        kind: "compost",
        reasonCode: "no_receiver",
        reason:
          takers.length === 0
            ? `No receiver on the list takes ${label}.`
            : (tooLate
                ? `No receiver that takes ${label} can receive it before it spoils at ${formatSF(spoilBy)}. `
                : `No receiver that takes ${label} can take this batch. `) +
              `Closest: ${takers[0].receiverName} (${takers[0].failures.join("; ").toLowerCase()}).`,
      };
    }

    results.set(batch.id, {
      batch,
      destination,
      candidates,
      deductionKept: destination.kind === "receiver" ? batch.deduction : 0,
    });
  }

  // Return in the caller's order.
  const matches = batches.map((b) => results.get(b.id)!);
  const donated = matches.filter((m) => m.destination.kind === "receiver");
  const composted = matches.filter((m) => m.destination.kind === "compost");
  const sumLbs = (ms: BatchMatch[]) => Math.round(ms.reduce((s, m) => s + m.batch.pounds, 0) * 10) / 10;
  return {
    matches,
    totals: {
      batches: matches.length,
      donated: donated.length,
      composted: composted.length,
      poundsDonated: sumLbs(donated),
      poundsComposted: sumLbs(composted),
      deductionKept: cents(donated.reduce((s, m) => s + m.deductionKept, 0)),
      deductionLost: cents(composted.filter((m) => !m.batch.heldBack).reduce((s, m) => s + m.batch.deduction, 0)),
    },
    capacityLeft,
  };
}

/** Convenience wrapper: logged entries in, matches out. */
export function matchEntries(
  entries: SurplusEntry[],
  locations: Restaurant[],
  receivers: Receiver[],
  tax: TaxProfile,
  options: Partial<MatchOptions> = {},
): MatchResult {
  const batches: Batch[] = [];
  const origins: Record<string, LatLng> = {};
  for (const e of entries) {
    const loc = locations.find((l) => l.id === e.locationId);
    if (!loc || loc.lat == null || loc.lng == null) throw new Error(`Unknown or ungeocoded location ${e.locationId}`);
    origins[loc.id] = { lat: loc.lat, lng: loc.lng };
    batches.push(...buildBatches(e, loc, tax));
  }
  return matchBatches(batches, receivers, origins, { marginalRate: tax.marginalRate, ...options });
}

// ---------- hand-off to routing (lib/routing.ts) ----------

/** Sites for the router: each donor location and each receiver (carriers excluded). */
export function toRoutingSites(locations: Restaurant[], receivers: Receiver[]): Site[] {
  return [
    ...locations
      .filter((l) => l.lat != null && l.lng != null)
      .map((l): Site => ({ id: l.id, kind: "supplier", name: l.name, address: `${l.address}, San Francisco, CA`, lat: l.lat!, lng: l.lng! })),
    ...receivers
      .filter((r) => r.type !== "carrier")
      .map((r): Site => ({ id: r.id, kind: "receiver", name: r.name, address: r.address, lat: r.lat, lng: r.lng, instructions: r.notes })),
  ];
}

export interface CarrierHandoff {
  carrierId: string;
  carrierName: string;
  batchId: string;
  locationId: string;
  description: string;
  lbs: number;
  temp: Temp;
  /** When the carrier's driver should be at the donor. */
  pickupAt: string;
  fee: number;
}

/** Batches handed to food rescue carriers: one booking request per batch, grouped by carrier. */
export function carrierHandoffs(result: MatchResult): CarrierHandoff[] {
  return result.matches.flatMap((m) => {
    const d = m.destination;
    if (d.kind !== "receiver" || d.handoff !== "carrier") return [];
    return [{
      carrierId: d.receiverId,
      carrierName: d.receiverName,
      batchId: m.batch.id,
      locationId: m.batch.locationId,
      description: m.batch.items.map((i) => `${i.quantity} ${i.unit} ${i.name}`).join(", "),
      lbs: m.batch.pounds,
      temp: m.batch.temp,
      pickupAt: d.deliverAt,
      fee: d.breakdown.tripCost,
    }];
  });
}

/**
 * Turn donated batches into routing jobs. Times are "HH:MM" from midnight of
 * the day the food is ready, and run past 24:00 for the next day, as lib/routing.ts expects.
 */
export function toRoutingJobs(result: MatchResult, pickupWindowMinutes = 60): Job[] {
  const jobs: Job[] = [];
  for (const m of result.matches) {
    const d = m.destination;
    // Carriers run their own pickups, so they don't go to the router.
    if (d.kind !== "receiver" || d.handoff === "carrier") continue;
    const ready = new Date(m.batch.readyAt);
    const base = ready.getTime() - sfClock(ready).minutes * 60_000;
    const rel = (iso: string) => (Date.parse(iso) - base) / 60_000;
    const readyMin = rel(m.batch.readyAt);
    const spoilMin = rel(m.batch.spoilBy);
    // Food that waits for the receiver to open (e.g. the food bank tomorrow) is picked up near opening time.
    const pickupStart = d.waitsForOpening ? Math.max(readyMin, rel(d.opens) - 60) : readyMin;
    jobs.push({
      id: `job-${m.batch.id}`,
      batchId: m.batch.id,
      description: m.batch.items.map((i) => i.name).join(", "),
      pickupSiteId: m.batch.locationId,
      dropoffSiteId: d.receiverId,
      lbs: m.batch.pounds,
      temp: m.batch.temp,
      pickupWindow: { start: minToHHMM(pickupStart), end: minToHHMM(Math.min(pickupStart + pickupWindowMinutes, spoilMin)) },
      dropoffWindow: { start: minToHHMM(Math.max(rel(d.opens), pickupStart)), end: minToHHMM(Math.min(rel(d.closes), spoilMin)) },
      maxRideMinutes: m.batch.temp === "hot" ? 45 : undefined,
      // Leaving a batch unrouted forfeits its deduction, so weight by value ($100 ≈ +1), as lib/adapters.ts does.
      priority: 1 + m.batch.deduction / 100,
    });
  }
  return jobs;
}
