/**
 * Step 6: logged surplus → matching → routing → dispatch map.
 *
 * Matching decides where each batch goes (lib/matching.ts): it already knows receiving hours,
 * capacity, cold storage and freezers, minimum weights, free pickups and carriers. Routing
 * (lib/routing.ts) then plans the vehicles for every batch that needs one, and the dispatch
 * view (lib/dispatch.ts) turns the plan into map pins and route lines.
 *
 * Pure and synchronous, so it runs in the browser, in Node and in tests. Travel times are
 * straight-line estimates (haversine × road factor); the page can add road geometry afterwards.
 */
import type { Receiver, Restaurant, RoutePlan, RoutingInput, SurplusEntry, Vehicle } from "./types.ts";
import type { TaxProfile } from "./surplus.ts";
import {
  buildBatches,
  carrierHandoffs,
  matchBatches,
  toRoutingJobs,
  toRoutingSites,
  type Batch,
  type BatchMatch,
  type CarrierHandoff,
  type MatchOptions,
  type MatchResult,
} from "./matching.ts";
import { haversineMatrix } from "./osrm.ts";
import { routingCoords, solveRoutes, type RoutingOptions } from "./routing.ts";
import { buildDispatchView, type DispatchSite, type DispatchView } from "./dispatch.ts";

export interface PlanAccount {
  id: string;
  tax: TaxProfile;
  locationIds: string[];
}

export interface DayPlanArgs {
  entries: SurplusEntry[];
  /** Matched in this order; receiver capacity used by one account isn't offered to the next. */
  accounts: PlanAccount[];
  locations: Restaurant[];
  receivers: Receiver[];
  fleet: Vehicle[];
  match?: Partial<MatchOptions>;
  routing?: RoutingOptions;
}

export type PlannedMatch = BatchMatch & { accountId: string };

export interface DayPlan {
  serviceDate: string;
  matches: PlannedMatch[];
  totals: MatchResult["totals"];
  carrierBookings: CarrierHandoff[];
  input: RoutingInput;
  plan: RoutePlan;
  view: DispatchView;
  /**
   * Batches whose receiver doesn't open until a later day (the food bank on a Saturday, say).
   * They're matched, but they go on that day's run, not this one.
   */
  later: { batchId: string; receiverName: string; opens: string }[];
  /** Which vehicle picks up each routed batch, by batch id. */
  vehicleFor: Record<string, { vehicleId: string; label: string; color: string; pickupAt: string; dropoffAt: string }>;
}

/** The SF calendar date (YYYY-MM-DD) an entry's food is ready on. */
export function serviceDateOf(entry: Pick<SurplusEntry, "readyAt">): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(entry.readyAt),
  );
}

/** Groups entries by service date, newest first. Routing plans one day at a time. */
export function entriesByDate(entries: SurplusEntry[]): [string, SurplusEntry[]][] {
  const byDate = new Map<string, SurplusEntry[]>();
  for (const e of entries) byDate.set(serviceDateOf(e), [...(byDate.get(serviceDateOf(e)) ?? []), e]);
  return [...byDate].sort(([a], [b]) => b.localeCompare(a));
}

export function planDay(args: DayPlanArgs): DayPlan {
  const dates = new Set(args.entries.map(serviceDateOf));
  if (dates.size > 1) throw new Error(`planDay plans one service date at a time; got ${[...dates].join(", ")}`);
  const serviceDate = [...dates][0] ?? "";

  const locById = new Map(args.locations.map((l) => [l.id, l]));
  const matches: PlannedMatch[] = [];
  const capacityUsed: Record<string, number> = {};
  const capacityLeft: Record<string, number> = {};

  for (const account of args.accounts) {
    const mine = args.entries.filter((e) => account.locationIds.includes(e.locationId));
    if (!mine.length) continue;
    const batches: Batch[] = [];
    const origins: Record<string, { lat: number; lng: number }> = {};
    for (const e of mine) {
      const loc = locById.get(e.locationId);
      if (!loc || loc.lat == null || loc.lng == null) throw new Error(`Unknown or ungeocoded location ${e.locationId}`);
      origins[loc.id] = { lat: loc.lat, lng: loc.lng };
      batches.push(...buildBatches(e, loc, account.tax));
    }
    const result = matchBatches(batches, args.receivers, origins, { marginalRate: account.tax.marginalRate, ...args.match } as MatchOptions, capacityUsed);
    for (const r of args.receivers) {
      capacityLeft[r.id] = result.capacityLeft[r.id];
      capacityUsed[r.id] = r.capacityLbsTonight - result.capacityLeft[r.id];
    }
    matches.push(...result.matches.map((m) => ({ ...m, accountId: account.id })));
  }
  const unknown = args.entries.filter((e) => !args.accounts.some((a) => a.locationIds.includes(e.locationId)));
  if (unknown.length) throw new Error(`No account for location ${unknown[0].locationId}`);

  const combined: MatchResult = { matches, totals: totalsOf(matches), capacityLeft };
  // Routing plans one day; anything that can't be collected before midnight waits for that day's run.
  const allJobs = toRoutingJobs(combined);
  const jobs = allJobs.filter((j) => minutes(j.pickupWindow.start) < 24 * 60);
  const later = matches.flatMap((m) => {
    const d = m.destination;
    const job = allJobs.find((j) => j.batchId === m.batch.id);
    return d.kind === "receiver" && job && !jobs.includes(job) ? [{ batchId: m.batch.id, receiverName: d.receiverName, opens: d.opens }] : [];
  });
  const usedSites = new Set(jobs.flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  const receiverType = new Map(args.receivers.map((r) => [r.id, r.type]));
  const sites: DispatchSite[] = toRoutingSites(args.locations, args.receivers)
    .filter((s) => usedSites.has(s.id))
    .map((s) => {
      const t = receiverType.get(s.id);
      return t ? { ...s, receiverType: t === "food_bank" || t === "pantry" ? "pantry" : "meal_program" } : s;
    });
  const input: RoutingInput = { sites, vehicles: args.fleet, jobs };
  const plan = solveRoutes(input, haversineMatrix(routingCoords(input)), { timeLimitMs: 1500, ...args.routing });

  const vehicleFor: DayPlan["vehicleFor"] = {};
  for (const r of plan.routes) {
    for (const s of r.stops) {
      const v = (vehicleFor[s.batchId] ??= { vehicleId: r.vehicleId, label: r.vehicleLabel, color: r.color, pickupAt: "", dropoffAt: "" });
      if (s.type === "pickup") v.pickupAt = s.serviceStart;
      else v.dropoffAt = s.serviceStart;
    }
  }

  return {
    serviceDate,
    matches,
    totals: combined.totals,
    carrierBookings: carrierHandoffs(combined),
    input,
    plan,
    view: buildDispatchView(plan, sites),
    later,
    vehicleFor,
  };
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function totalsOf(matches: BatchMatch[]): MatchResult["totals"] {
  const round = (n: number) => Math.round(n * 100) / 100;
  const donated = matches.filter((m) => m.destination.kind === "receiver");
  const composted = matches.filter((m) => m.destination.kind === "compost");
  const lbs = (ms: BatchMatch[]) => Math.round(ms.reduce((s, m) => s + m.batch.pounds, 0) * 10) / 10;
  return {
    batches: matches.length,
    donated: donated.length,
    composted: composted.length,
    poundsDonated: lbs(donated),
    poundsComposted: lbs(composted),
    deductionKept: round(matches.reduce((s, m) => s + m.deductionKept, 0)),
    deductionLost: round(composted.filter((m) => !m.batch.heldBack).reduce((s, m) => s + m.batch.deduction, 0)),
  };
}

