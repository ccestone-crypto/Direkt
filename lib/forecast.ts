// Demand-side forecasting: how much surplus each restaurant will have on a given
// night, by temperature class, with a range. It uses that to book capacity ahead
// of spikes (holidays, games, conventions) so less deductible food is lost, and
// projects the year's deduction against the 15% cap.
//
// Model (per restaurant × temperature class):
//   baseline  = recency-weighted average of the same weekday, special days excluded
//   effects   = one multiplier per holiday / nearby event type, learned from past
//               occurrences (citywide first, then this restaurant), shrunk toward a prior
//   range     = p10–p90 from how much normal days scatter around the baseline
// With no history it reports "insufficient_history" rather than inventing numbers.
//
// This is meant to capture the deduction on surplus that happens anyway. It shouldn't
// reward cooking extra food: persistent surplus is flagged as a prep-reduction
// opportunity (see preventionHints).

import type { LatLng, Restaurant, SurplusEntry, Temp } from "./types.ts";
import type { CapResult, Carryforward, EntityType } from "./deduction.ts";
import { applyEntityCap, cents, estimatedTaxSavings, lineDeduction } from "./deduction.ts";
import { CATEGORY_TEMP } from "./adapters.ts";
import { haversineMiles } from "./osrm.ts";
import type { SfEvent, SpecialDay } from "./calendar.ts";
import { addDays, eventLocation, specialDaysBetween, weekdayIndex } from "./calendar.ts";

const TEMPS: Temp[] = ["ambient", "hot", "cold"];

// ---------- history ----------

/** One restaurant-night of actual surplus. */
export interface DailyActual {
  locationId: string;
  date: string; // YYYY-MM-DD, SF local
  lbs: Record<Temp, number>;
  deductionUsd: Record<Temp, number>;
}

/** Aggregates Track A surplus entries into restaurant-nights. */
export function dailyActualsFromEntries(entries: SurplusEntry[], timeZone = "America/Los_Angeles"): DailyActual[] {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const byKey = new Map<string, DailyActual>();
  for (const e of entries) {
    const date = fmt.format(new Date(e.readyAt));
    const key = `${e.locationId}|${date}`;
    const a = byKey.get(key) ?? { locationId: e.locationId, date, lbs: zero(), deductionUsd: zero() };
    for (const item of e.items) {
      const t = CATEGORY_TEMP[item.category];
      a.lbs[t] += item.pounds;
      a.deductionUsd[t] += lineDeduction(
        { name: item.name, quantity: item.quantity, unitBasis: item.unitBasis, unitFmv: item.unitFmv },
        { safeHarbor: e.safeHarbor },
      ).deduction;
    }
    byKey.set(key, a);
  }
  return [...byKey.values()].sort((x, y) => x.date.localeCompare(y.date));
}

// ---------- effects ----------

/**
 * Starting assumptions for each effect, used until history includes that day.
 * These are unvalidated estimates, not measurements. Each counts as `PRIOR_WEIGHT`
 * observations and gets outvoted as real data arrives. Tune them with partner data.
 */
export const DEFAULT_PRIORS: Record<string, number> = {
  thanksgiving_eve: 1.3,
  thanksgiving: 0.7,
  black_friday: 1.1,
  christmas_eve: 1.3,
  christmas: 0.6,
  new_years_eve: 1.4,
  new_years_day: 0.8,
  valentines: 1.2,
  mothers_day: 1.25,
  super_bowl: 1.15,
  lunar_new_year: 1.2,
  sf_pride: 1.2,
  independence_day: 1.1,
  halloween: 1.05,
  "event:sports": 1.3,
  "event:convention": 1.3,
  "event:festival": 1.25,
  "event:concert": 1.2,
  "event:parade": 1.15,
  "event:other": 1.1,
};
export const PRIOR_WEIGHT = 3;

export interface ForecastContext {
  history: DailyActual[];
  locations: Pick<Restaurant, "id" | "lat" | "lng">[];
  events?: SfEvent[];
  priors?: Record<string, number>;
  lookbackWeeks?: number; // default 8
}

interface Model {
  ctx: ForecastContext;
  priors: Record<string, number>;
  byLoc: Map<string, DailyActual[]>;
  coords: Map<string, LatLng>;
  special: Map<string, SpecialDay[]>; // date → holidays
  effects: Map<string, { pooled: EffectStat; byLoc: Map<string, EffectStat> }>;
  sigma: number; // log-scale scatter of normal days
}

interface EffectStat {
  sumLogRatio: number;
  n: number;
}

/** Event effects that apply to a restaurant on a date (within the event radius). */
function eventKeys(m: Model, locationId: string, date: string): { key: string; name: string; weight: number }[] {
  const at = m.coords.get(locationId);
  if (!at) return [];
  const out: { key: string; name: string; weight: number }[] = [];
  for (const e of m.ctx.events ?? []) {
    if (e.date !== date) continue;
    const where = eventLocation(e);
    if (!where) continue;
    const r = e.radiusMiles ?? 1;
    const d = haversineMiles(at, where);
    if (d > r) continue;
    out.push({ key: `event:${e.type}`, name: `${e.name} (${d.toFixed(1)} mi away)`, weight: 1 - (d / r) * 0.5 });
  }
  return out;
}

function dayKeys(m: Model, locationId: string, date: string) {
  return [
    ...(m.special.get(date) ?? []).map((s) => ({ key: s.key, name: s.name, weight: 1 })),
    ...eventKeys(m, locationId, date),
  ];
}

function buildModel(ctx: ForecastContext, horizonFrom: string, horizonTo: string): Model {
  const byLoc = new Map<string, DailyActual[]>();
  for (const a of ctx.history) {
    const list = byLoc.get(a.locationId) ?? [];
    list.push(a);
    byLoc.set(a.locationId, list);
  }
  for (const list of byLoc.values()) list.sort((x, y) => x.date.localeCompare(y.date));
  const from = ctx.history.reduce((min, a) => (a.date < min ? a.date : min), horizonFrom);
  const special = new Map<string, SpecialDay[]>();
  for (const s of specialDaysBetween(from, horizonTo)) special.set(s.date, [...(special.get(s.date) ?? []), s]);
  const coords = new Map<string, LatLng>();
  for (const l of ctx.locations) if (l.lat != null && l.lng != null) coords.set(l.id, { lat: l.lat, lng: l.lng });
  const m: Model = { ctx, priors: { ...DEFAULT_PRIORS, ...(ctx.priors ?? {}) }, byLoc, coords, special, effects: new Map(), sigma: 0.35 };

  // Learn: compare each special day to the baseline the model would have predicted.
  const resid: number[] = [];
  for (const [loc, list] of byLoc) {
    for (const a of list) {
      const total = sum(a.lbs);
      const base = baselineTotal(m, loc, a.date);
      if (base == null || base <= 0 || total <= 0) continue;
      const keys = dayKeys(m, loc, a.date);
      const lr = Math.log(total / base);
      if (keys.length === 0) {
        resid.push(lr);
        continue;
      }
      for (const k of keys) {
        const e = m.effects.get(k.key) ?? { pooled: { sumLogRatio: 0, n: 0 }, byLoc: new Map() };
        e.pooled.sumLogRatio += lr / keys.length;
        e.pooled.n += 1;
        const l = e.byLoc.get(loc) ?? { sumLogRatio: 0, n: 0 };
        l.sumLogRatio += lr / keys.length;
        l.n += 1;
        e.byLoc.set(loc, l);
        m.effects.set(k.key, e);
      }
    }
  }
  if (resid.length >= 5) {
    const mean = resid.reduce((a, b) => a + b, 0) / resid.length;
    m.sigma = Math.max(0.1, Math.sqrt(resid.reduce((a, b) => a + (b - mean) ** 2, 0) / (resid.length - 1)));
  }
  return m;
}

/** Shrunk multiplier: prior (weight PRIOR_WEIGHT) → citywide → this restaurant. */
function effectMultiplier(m: Model, key: string, loc: string): { mult: number; n: number; source: "learned" | "prior" } {
  const priorLog = Math.log(m.priors[key] ?? 1);
  const e = m.effects.get(key);
  if (!e || e.pooled.n === 0) return { mult: Math.exp(priorLog), n: 0, source: "prior" };
  const pooledLog = (priorLog * PRIOR_WEIGHT + e.pooled.sumLogRatio) / (PRIOR_WEIGHT + e.pooled.n);
  const l = e.byLoc.get(loc);
  const locLog = l ? (pooledLog * PRIOR_WEIGHT + l.sumLogRatio) / (PRIOR_WEIGHT + l.n) : pooledLog;
  return { mult: Math.exp(locLog), n: e.pooled.n, source: "learned" };
}

/** Same-weekday, recency-weighted, special days excluded, using only data before `date`. */
function baseline(m: Model, loc: string, date: string): { lbs: Record<Temp, number>; usdPerLb: Record<Temp, number>; days: number } | null {
  const list = (m.byLoc.get(loc) ?? []).filter((a) => a.date < date && dayKeys(m, loc, a.date).length === 0);
  if (list.length === 0) return null;
  const wd = weekdayIndex(date);
  const lookback = addDays(date, -7 * (m.ctx.lookbackWeeks ?? 8));
  const same = list.filter((a) => weekdayIndex(a.date) === wd && a.date >= lookback).reverse();
  const pool = same.length >= 2 ? same : list.filter((a) => a.date >= addDays(date, -7 * 12)).reverse();
  if (pool.length === 0) return null;
  const lbs = zero();
  const usd = zero();
  let wsum = 0;
  pool.forEach((a, i) => {
    const w = 0.85 ** i;
    wsum += w;
    for (const t of TEMPS) {
      lbs[t] += w * a.lbs[t];
      usd[t] += w * a.deductionUsd[t];
    }
  });
  const usdPerLb = zero();
  for (const t of TEMPS) {
    usdPerLb[t] = lbs[t] > 0 ? usd[t] / lbs[t] : 0;
    lbs[t] /= wsum;
  }
  return { lbs, usdPerLb, days: pool.length };
}

function baselineTotal(m: Model, loc: string, date: string): number | null {
  const b = baseline(m, loc, date);
  return b ? sum(b.lbs) : null;
}

// ---------- forecasts ----------

export interface Range {
  p10: number;
  p50: number;
  p90: number;
}

export interface Factor {
  key: string;
  name: string;
  multiplier: number;
  basis: "learned" | "prior";
  observations: number;
}

export interface LocationForecast {
  locationId: string;
  date: string;
  status: "ok" | "insufficient_history";
  lbs: Record<Temp, Range>;
  totalLbs: Range;
  deductionUsd: Range;
  factors: Factor[];
  historyDays: number;
}

const Z90 = 1.2816;

export function forecastLocation(ctx: ForecastContext, locationId: string, date: string, model?: Model): LocationForecast {
  const m = model ?? buildModel(ctx, date, date);
  const b = baseline(m, locationId, date);
  const empty = { p10: 0, p50: 0, p90: 0 };
  if (!b) {
    return {
      locationId, date, status: "insufficient_history",
      lbs: { ambient: empty, hot: empty, cold: empty }, totalLbs: empty, deductionUsd: empty, factors: [], historyDays: 0,
    };
  }
  const factors: Factor[] = dayKeys(m, locationId, date).map((k) => {
    const e = effectMultiplier(m, k.key, locationId);
    // Partial weight for events near the edge of their radius.
    const mult = 1 + (e.mult - 1) * k.weight;
    return { key: k.key, name: k.name, multiplier: round3(mult), basis: e.source, observations: e.n };
  });
  const mult = factors.reduce((a, f) => a * f.multiplier, 1);
  // Effects that are still priors add uncertainty.
  const sigma = Math.sqrt(m.sigma ** 2 + factors.filter((f) => f.basis === "prior").length * 0.2 ** 2);
  const lo = Math.exp(-Z90 * sigma);
  const hi = Math.exp(Z90 * sigma);

  const lbs = {} as Record<Temp, Range>;
  let usd50 = 0;
  for (const t of TEMPS) {
    const p50 = b.lbs[t] * mult;
    lbs[t] = { p10: round1(p50 * lo), p50: round1(p50), p90: round1(p50 * hi) };
    usd50 += p50 * b.usdPerLb[t];
  }
  const tot = TEMPS.reduce((a, t) => a + b.lbs[t] * mult, 0);
  return {
    locationId, date, status: "ok", lbs,
    totalLbs: { p10: round1(tot * lo), p50: round1(tot), p90: round1(tot * hi) },
    deductionUsd: { p10: cents(usd50 * lo), p50: cents(usd50), p90: cents(usd50 * hi) },
    factors, historyDays: b.days,
  };
}

/** Forecast every location for each date (one model build). */
export function forecastRange(ctx: ForecastContext, locationIds: string[], dates: string[]): LocationForecast[] {
  const first = dates.reduce((a, d) => (d < a ? d : a), dates[0]);
  const last = dates.reduce((a, d) => (d > a ? d : a), dates[0]);
  const m = buildModel(ctx, first, last);
  return dates.flatMap((d) => locationIds.map((id) => forecastLocation(ctx, id, d, m)));
}

/** Next special days and events coming up for these restaurants. */
export function upcomingSpikes(ctx: ForecastContext, locationIds: string[], from: string, days = 60, minMultiplier = 1.1) {
  const to = addDays(from, days);
  const m = buildModel(ctx, from, to);
  const out: { date: string; locationId: string; factors: Factor[]; multiplier: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const id of locationIds) {
      const keys = dayKeys(m, id, d);
      if (!keys.length) continue;
      const factors = keys.map((k) => {
        const e = effectMultiplier(m, k.key, id);
        return { key: k.key, name: k.name, multiplier: round3(1 + (e.mult - 1) * k.weight), basis: e.source, observations: e.n };
      });
      const mult = factors.reduce((a, f) => a * f.multiplier, 1);
      if (mult >= minMultiplier) out.push({ date: d, locationId: id, factors, multiplier: round3(mult) });
    }
  }
  return out;
}

// ---------- capacity planning (capture more deductible food) ----------

export interface CapacityAssumptions {
  driverLoadLbs: number; // typical gig/volunteer car load
  coolerLbsPerDriver: number; // cold food a cooler-equipped car carries
  hotBagLbsPerDriver: number;
  reeferVanLbs: number;
  maxCoolerDrivers: number; // above this many cooler runs, book a refrigerated van instead
}

export const DEFAULT_CAPACITY: CapacityAssumptions = { driverLoadLbs: 150, coolerLbsPerDriver: 50, hotBagLbsPerDriver: 40, reeferVanLbs: 1500, maxCoolerDrivers: 4 };

export interface CapacityPlan {
  date: string;
  lbs: Record<Temp, Range>;
  /** Plan to p90 so a spike isn't lost for lack of a car. */
  recommend: { drivers: number; coolerDrivers: number; hotBagDrivers: number; reeferVans: number };
  booked?: { drivers: number; reeferVans: number };
  deductionAtRiskUsd: number; // expected deduction on lbs above booked capacity
  expectedDeductionUsd: number;
}

export function capacityPlan(
  forecasts: LocationForecast[],
  opts: { booked?: Record<string, { drivers: number; reeferVans: number }>; assumptions?: CapacityAssumptions } = {},
): CapacityPlan[] {
  const a = opts.assumptions ?? DEFAULT_CAPACITY;
  const byDate = new Map<string, LocationForecast[]>();
  for (const f of forecasts) if (f.status === "ok") byDate.set(f.date, [...(byDate.get(f.date) ?? []), f]);
  return [...byDate].sort(([x], [y]) => x.localeCompare(y)).map(([date, fs]) => {
    const lbs = {} as Record<Temp, Range>;
    for (const t of TEMPS) {
      // Sum medians; combine spreads as if locations vary independently.
      const p50 = fs.reduce((s, f) => s + f.lbs[t].p50, 0);
      const up = Math.sqrt(fs.reduce((s, f) => s + (f.lbs[t].p90 - f.lbs[t].p50) ** 2, 0));
      const down = Math.sqrt(fs.reduce((s, f) => s + (f.lbs[t].p50 - f.lbs[t].p10) ** 2, 0));
      lbs[t] = { p10: round1(Math.max(0, p50 - down)), p50: round1(p50), p90: round1(p50 + up) };
    }
    // Small cold volumes fit in cooler-equipped cars; past that a refrigerated van is cheaper and safer.
    const coldInCoolers = lbs.cold.p90 <= a.coolerLbsPerDriver * a.maxCoolerDrivers;
    const coolerDrivers = coldInCoolers ? Math.ceil(lbs.cold.p90 / a.coolerLbsPerDriver) : 0;
    const reeferVans = coldInCoolers ? 0 : Math.ceil(lbs.cold.p90 / a.reeferVanLbs);
    const hotBagDrivers = Math.ceil(lbs.hot.p90 / a.hotBagLbsPerDriver);
    const carLbs = lbs.ambient.p90 + lbs.hot.p90 + (coldInCoolers ? lbs.cold.p90 : 0);
    const drivers = Math.max(coolerDrivers + hotBagDrivers, Math.ceil(carLbs / a.driverLoadLbs));
    const expected = cents(fs.reduce((s, f) => s + f.deductionUsd.p50, 0));
    const totalP50 = lbs.ambient.p50 + lbs.hot.p50 + lbs.cold.p50;
    const booked = opts.booked?.[date];
    let atRisk = 0;
    if (booked) {
      const capacity = booked.drivers * a.driverLoadLbs + booked.reeferVans * a.reeferVanLbs;
      const shortfall = Math.max(0, totalP50 - capacity);
      atRisk = totalP50 > 0 ? cents((expected * shortfall) / totalP50) : 0;
    }
    return { date, lbs, recommend: { drivers, coolerDrivers, hotBagDrivers, reeferVans }, booked, deductionAtRiskUsd: atRisk, expectedDeductionUsd: expected };
  });
}

// ---------- annual outlook against the 15% cap ----------

export interface TaxProfileLike {
  entityType: EntityType;
  taxYear: number;
  taxableIncome: number;
  marginalRate: number;
  ytdDeductions: number;
  carryforwards: Carryforward[];
}

export interface AnnualOutlook {
  ytdDeductions: number;
  projectedRemaining: Range;
  projectedTotal: number;
  cap: CapResult;
  capHeadroom: number;
  projectedTaxSavings: number;
  notes: string[];
}

/** Year-end projection: YTD + forecast for the rest of the year, through the 15% cap. */
export function annualOutlook(profile: TaxProfileLike, restOfYear: LocationForecast[]): AnnualOutlook {
  const ok = restOfYear.filter((f) => f.status === "ok");
  const r = {
    p10: cents(ok.reduce((s, f) => s + f.deductionUsd.p10, 0)),
    p50: cents(ok.reduce((s, f) => s + f.deductionUsd.p50, 0)),
    p90: cents(ok.reduce((s, f) => s + f.deductionUsd.p90, 0)),
  };
  const total = cents(profile.ytdDeductions + r.p50);
  const cap = applyEntityCap(total, profile.taxableIncome, { year: profile.taxYear, entityType: profile.entityType, carryforwards: profile.carryforwards });
  const headroom = cents(Math.max(0, cap.limit - cap.allowed));
  const notes: string[] = [];
  if (cap.carryforward > 0) {
    notes.push(`Projected donations exceed this year's 15% limit by $${cap.carryforward.toLocaleString()}. The excess carries forward up to 5 years.`);
  } else {
    notes.push(`About $${headroom.toLocaleString()} of room left under the 15% limit this year.`);
  }
  const missing = restOfYear.length - ok.length;
  if (missing > 0) notes.push(`${missing} restaurant-nights have too little history to forecast and are left out of the projection.`);
  return {
    ytdDeductions: profile.ytdDeductions,
    projectedRemaining: r,
    projectedTotal: total,
    cap,
    capHeadroom: headroom,
    projectedTaxSavings: estimatedTaxSavings(cap.allowed, profile.marginalRate),
    notes,
  };
}

// ---------- prevention ----------

/** Weekdays where a restaurant reliably over-produces: cheaper to prep less than to donate. */
export function preventionHints(history: DailyActual[], minLbs = 40, minWeeks = 4) {
  const names = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const groups = new Map<string, number[]>();
  for (const a of history) {
    const k = `${a.locationId}|${weekdayIndex(a.date)}`;
    groups.set(k, [...(groups.get(k) ?? []), sum(a.lbs)]);
  }
  const out: { locationId: string; weekday: string; medianLbs: number; weeks: number; message: string }[] = [];
  for (const [k, v] of groups) {
    if (v.length < minWeeks) continue;
    const s = [...v].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)];
    if (med < minLbs) continue;
    const [locationId, wd] = k.split("|");
    out.push({
      locationId,
      weekday: names[Number(wd)],
      medianLbs: round1(med),
      weeks: v.length,
      message: `${names[Number(wd)]}: a median of ${round1(med)} lbs left over across ${v.length} weeks. Consider prepping less; food not made saves more than its donation deduction.`,
    });
  }
  return out.sort((a, b) => b.medianLbs - a.medianLbs);
}

// ---------- helpers ----------

function zero(): Record<Temp, number> {
  return { ambient: 0, hot: 0, cold: 0 };
}
function sum(r: Record<Temp, number>) {
  return r.ambient + r.hot + r.cold;
}
const round1 = (x: number) => Math.round(x * 10) / 10;
const round3 = (x: number) => Math.round(x * 1000) / 1000;
