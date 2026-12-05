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

  // Learn: compare each special day's amount to the amount the model would have predicted.
  // Only donation nights count here; whether a restaurant donates at all is the baseline's p.
  const resid: number[] = [];
  for (const [loc, list] of byLoc) {
    for (const a of list) {
      const total = sum(a.lbs);
      if (total <= 0) continue;
      const b = baseline(m, loc, a.date);
      const base = b ? sum(b.amount) : 0;
      if (!b || base <= 0) continue;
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
    m.sigma = Math.min(1.2, Math.max(0.1, Math.sqrt(resid.reduce((a, b) => a + (b - mean) ** 2, 0) / (resid.length - 1))));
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

interface Baseline {
  p: number; // chance this restaurant donates on a night like this
  amount: Record<Temp, number>; // average lbs on nights it does donate
  usdPerLb: Record<Temp, number>;
  days: number;
}

/**
 * Two parts, so restaurants that donate only some nights aren't averaged into
 * "a little every night": p = share of comparable nights with a donation (same
 * weekday, recency-weighted, shrunk toward the restaurant's overall rate), and
 * amount = average lbs on the nights it donated. Special days are excluded.
 * The lookback is measured from the end of the history, so dates far past the
 * last record still use the most recent weeks.
 */
function baseline(m: Model, loc: string, date: string): Baseline | null {
  const list = (m.byLoc.get(loc) ?? []).filter((a) => a.date < date && dayKeys(m, loc, a.date).length === 0);
  if (list.length === 0) return null;
  const anchor = list[list.length - 1].date < date ? addDays(list[list.length - 1].date, 1) : date;
  const wd = weekdayIndex(date);
  const lookback = addDays(anchor, -7 * (m.ctx.lookbackWeeks ?? 8));
  const recent = list.filter((a) => a.date >= addDays(anchor, -7 * 12));
  const same = list.filter((a) => weekdayIndex(a.date) === wd && a.date >= lookback).reverse();
  const pool = same.length >= 3 ? same : [...recent].reverse();
  if (pool.length === 0) return null;

  const pAll = recent.length ? recent.filter((a) => sum(a.lbs) > 0).length / recent.length : 0;
  let w1 = 0;
  let wsum = 0;
  const lbs = zero();
  const usd = zero();
  let wPos = 0;
  pool.forEach((a, i) => {
    const w = 0.85 ** i;
    wsum += w;
    if (sum(a.lbs) <= 0) return;
    w1 += w;
    wPos += w;
    for (const t of TEMPS) {
      lbs[t] += w * a.lbs[t];
      usd[t] += w * a.deductionUsd[t];
    }
  });
  const p = (w1 + 2 * pAll) / (wsum + 2);
  if (wPos === 0) {
    // No donation in this weekday's window: borrow the amount from recent donation nights.
    recent.filter((a) => sum(a.lbs) > 0).forEach((a) => {
      wPos += 1;
      for (const t of TEMPS) {
        lbs[t] += a.lbs[t];
        usd[t] += a.deductionUsd[t];
      }
    });
  }
  const amount = zero();
  const usdPerLb = zero();
  for (const t of TEMPS) {
    usdPerLb[t] = lbs[t] > 0 ? usd[t] / lbs[t] : 0;
    amount[t] = wPos > 0 ? lbs[t] / wPos : 0;
  }
  return { p: wPos > 0 ? p : 0, amount, usdPerLb, days: pool.length };
}

// ---------- forecasts ----------

export interface Range {
  p10: number;
  p50: number;
  p90: number;
}

/** Mean and standard deviation, for adding nights and restaurants together. */
export interface Moments {
  mean: number;
  sd: number;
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
  /** Chance of any surplus that night. */
  donateProbability: number;
  /** One night's range. p10/p50 can be 0 for restaurants that donate only some nights. */
  lbs: Record<Temp, Range>;
  totalLbs: Range;
  deductionUsd: Range;
  /** Use these (not p10/p90) to add nights or restaurants: see aggregate(). */
  expected: { lbs: Record<Temp, Moments>; totalLbs: Moments; deductionUsd: Moments };
  factors: Factor[];
  historyDays: number;
}

const Z90 = 1.2816;

export function forecastLocation(ctx: ForecastContext, locationId: string, date: string, model?: Model): LocationForecast {
  const m = model ?? buildModel(ctx, date, date);
  const b = baseline(m, locationId, date);
  const empty = { p10: 0, p50: 0, p90: 0 };
  const none = { mean: 0, sd: 0 };
  if (!b) {
    return {
      locationId, date, status: "insufficient_history", donateProbability: 0,
      lbs: { ambient: empty, hot: empty, cold: empty }, totalLbs: empty, deductionUsd: empty,
      expected: { lbs: { ambient: none, hot: none, cold: none }, totalLbs: none, deductionUsd: none },
      factors: [], historyDays: 0,
    };
  }
  const factors: Factor[] = dayKeys(m, locationId, date).map((k) => {
    const e = effectMultiplier(m, k.key, locationId);
    const mult = 1 + (e.mult - 1) * k.weight; // partial weight near the edge of an event's radius
    return { key: k.key, name: k.name, multiplier: round3(mult), basis: e.source, observations: e.n };
  });
  const mult = factors.reduce((a, f) => a * f.multiplier, 1);
  // Effects that are still priors add uncertainty.
  const sigma = Math.sqrt(m.sigma ** 2 + factors.filter((f) => f.basis === "prior").length * 0.2 ** 2);
  const amt = TEMPS.reduce((a, t) => a + b.amount[t] * mult, 0);
  const usdAmt = TEMPS.reduce((a, t) => a + b.amount[t] * mult * b.usdPerLb[t], 0);
  const p = b.p;

  // Night = donates (prob p) × lognormal amount with mean `amt` and log-sd `sigma`.
  const q = (x: number) => mixtureQuantile(x, p, amt, sigma);
  const tot: Range = { p10: round1(q(0.1)), p50: round1(q(0.5)), p90: round1(q(0.9)) };
  const scale = (r: Range, k: number, round: (x: number) => number): Range => ({ p10: round(r.p10 * k), p50: round(r.p50 * k), p90: round(r.p90 * k) });
  const lbs = {} as Record<Temp, Range>;
  const lbsM = {} as Record<Temp, Moments>;
  const totM = mixtureMoments(p, amt, sigma);
  for (const t of TEMPS) {
    const share = amt > 0 ? (b.amount[t] * mult) / amt : 0;
    lbs[t] = scale(tot, share, round1);
    lbsM[t] = { mean: round1(totM.mean * share), sd: round1(totM.sd * share) };
  }
  const usdK = amt > 0 ? usdAmt / amt : 0;
  return {
    locationId, date, status: "ok", donateProbability: round3(p), lbs, totalLbs: tot,
    deductionUsd: scale(tot, usdK, cents),
    expected: {
      lbs: lbsM,
      totalLbs: { mean: round1(totM.mean), sd: round1(totM.sd) },
      deductionUsd: { mean: cents(totM.mean * usdK), sd: cents(totM.sd * usdK) },
    },
    factors, historyDays: b.days,
  };
}

/**
 * Adds many restaurant-nights into one range. Two sources of spread:
 *   - night-to-night noise, independent across nights (variances add), and
 *   - each restaurant's weekday baseline is itself estimated from a handful of nights,
 *     an error shared by all of that restaurant's nights on that weekday.
 * Summing each night's p10/p90 would make a year look far wider than it is; treating
 * everything as independent would make it look far too certain.
 */
export function aggregate(forecasts: LocationForecast[], pick: (f: LocationForecast) => Moments = (f) => f.expected.deductionUsd): Range & Moments {
  const ok = forecasts.filter((f) => f.status === "ok");
  let mean = 0;
  let nightVar = 0;
  const byLoc = new Map<string, { mean: number; relErr: number }>();
  for (const f of ok) {
    const m = pick(f);
    mean += m.mean;
    nightVar += m.sd ** 2;
    const cv = m.mean > 0 ? m.sd / m.mean : 0;
    const rel = cv / Math.sqrt(Math.max(1, f.historyDays));
    // Each weekday's baseline is estimated from its own nights, so errors group by restaurant × weekday.
    const key = `${f.locationId}|${weekdayIndex(f.date)}`;
    const l = byLoc.get(key) ?? { mean: 0, relErr: 0 };
    l.mean += m.mean;
    l.relErr = Math.max(l.relErr, rel);
    byLoc.set(key, l);
  }
  let levelVar = 0;
  for (const l of byLoc.values()) levelVar += (l.mean * l.relErr) ** 2;
  const sd = Math.sqrt(nightVar + levelVar);
  return { p10: cents(Math.max(0, mean - Z90 * sd)), p50: cents(mean), p90: cents(mean + Z90 * sd), mean: cents(mean), sd: cents(sd) };
}

function mixtureMoments(p: number, mean: number, sigma: number): Moments {
  const m2 = mean * mean * Math.exp(sigma * sigma); // E[A²] for a lognormal with this mean
  const mu = p * mean;
  return { mean: mu, sd: Math.sqrt(Math.max(0, p * m2 - mu * mu)) };
}

function mixtureQuantile(q: number, p: number, mean: number, sigma: number): number {
  if (p <= 0 || mean <= 0 || q <= 1 - p) return 0;
  const qq = (q - (1 - p)) / p;
  return Math.exp(Math.log(mean) - (sigma * sigma) / 2 + sigma * normInv(qq));
}

/** Inverse standard normal CDF (Acklam's approximation, |error| < 1.2e-9). */
function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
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
      // Add restaurants' expected amounts and variances; plan to the combined p90.
      const r = aggregate(fs, (f) => f.expected.lbs[t]);
      lbs[t] = { p10: round1(r.p10), p50: round1(r.p50), p90: round1(r.p90) };
    }
    // Small cold volumes fit in cooler-equipped cars; past that a refrigerated van is cheaper and safer.
    const coldInCoolers = lbs.cold.p90 <= a.coolerLbsPerDriver * a.maxCoolerDrivers;
    const coolerDrivers = coldInCoolers ? Math.ceil(lbs.cold.p90 / a.coolerLbsPerDriver) : 0;
    const reeferVans = coldInCoolers ? 0 : Math.ceil(lbs.cold.p90 / a.reeferVanLbs);
    const hotBagDrivers = Math.ceil(lbs.hot.p90 / a.hotBagLbsPerDriver);
    const carLbs = lbs.ambient.p90 + lbs.hot.p90 + (coldInCoolers ? lbs.cold.p90 : 0);
    const drivers = Math.max(coolerDrivers + hotBagDrivers, Math.ceil(carLbs / a.driverLoadLbs));
    const expected = aggregate(fs).mean;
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
  const { p10, p50, p90 } = aggregate(ok);
  const r = { p10, p50, p90 };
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
