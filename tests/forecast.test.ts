import { test } from "node:test";
import assert from "node:assert/strict";
import { easter, nthWeekday, sfSpecialDays, addDays, weekdayIndex } from "../lib/calendar.ts";
import type { SfEvent } from "../lib/calendar.ts";
import {
  annualOutlook,
  capacityPlan,
  dailyActualsFromEntries,
  forecastLocation,
  forecastRange,
  preventionHints,
  upcomingSpikes,
} from "../lib/forecast.ts";
import type { DailyActual, ForecastContext } from "../lib/forecast.ts";

test("holiday rules produce the right 2026 dates", () => {
  const days = Object.fromEntries(sfSpecialDays(2026).map((d) => [d.key, d.date]));
  assert.equal(days.thanksgiving, "2026-11-26");
  assert.equal(days.thanksgiving_eve, "2026-11-25");
  assert.equal(days.mothers_day, "2026-05-10");
  assert.equal(days.memorial_day, "2026-05-25");
  assert.equal(days.super_bowl, "2026-02-08");
  assert.equal(days.sf_pride, "2026-06-28");
  assert.equal(days.lunar_new_year, "2026-02-17");
  assert.equal(easter(2026), "2026-04-05");
  assert.equal(easter(2027), "2027-03-28");
  assert.equal(nthWeekday(2025, 11, 4, 4), "2025-11-27");
});

// ---- synthetic history (test only): two restaurants, weekday pattern, holiday + event spikes ----
const NEAR_PARK = { id: "near-park", lat: 37.7775, lng: -122.3915 }; // ~0.15 mi from Oracle Park
const FAR = { id: "far", lat: 37.7599, lng: -122.4148 }; // Mission
const weekdayLbs = [20, 15, 15, 18, 22, 40, 45]; // Sun..Sat
const giantsDates = ["2025-09-05", "2025-09-12", "2025-09-19", "2026-09-04"]; // Fridays (fixture)

function history(): DailyActual[] {
  const out: DailyActual[] = [];
  for (let d = "2025-06-01"; d <= "2026-11-30"; d = addDays(d, 1)) {
    for (const loc of [NEAR_PARK, FAR]) {
      let lbs = weekdayLbs[weekdayIndex(d)] * (loc === FAR ? 0.5 : 1);
      if (d === "2025-11-26") lbs *= 1.8; // thanksgiving eve spike
      if (loc === NEAR_PARK && giantsDates.includes(d)) lbs *= 2;
      const wobble = 1 + 0.08 * Math.sin(Date.parse(d) / 8.64e7); // deterministic noise
      lbs *= wobble;
      out.push({
        locationId: loc.id, date: d,
        lbs: { ambient: lbs * 0.5, hot: lbs * 0.3, cold: lbs * 0.2 },
        deductionUsd: { ambient: lbs * 0.5 * 2, hot: lbs * 0.3 * 6, cold: lbs * 0.2 * 4 },
      });
    }
  }
  return out;
}

const events: SfEvent[] = giantsDates.concat("2026-12-11").map((date, i) => ({
  id: `g${i}`, name: "Ballgame (fixture)", date, type: "sports", venue: "oracle_park", radiusMiles: 1,
  source: { name: "test fixture", retrievedOn: "2026-12-05" },
}));
const ctx: ForecastContext = { history: history(), locations: [NEAR_PARK, FAR], events };

test("baseline follows the weekday pattern", () => {
  const sat = forecastLocation({ ...ctx, history: ctx.history.filter((h) => h.date < "2026-12-05") }, "near-park", "2026-12-05");
  const tue = forecastLocation({ ...ctx, history: ctx.history.filter((h) => h.date < "2026-12-01") }, "near-park", "2026-12-01");
  assert.equal(sat.status, "ok");
  assert.ok(Math.abs(sat.totalLbs.p50 - 45) < 6, `sat ${sat.totalLbs.p50}`);
  assert.ok(Math.abs(tue.totalLbs.p50 - 15) < 3, `tue ${tue.totalLbs.p50}`);
  assert.ok(sat.totalLbs.p10 < sat.totalLbs.p50 && sat.totalLbs.p50 < sat.totalLbs.p90);
});

test("learns the Thanksgiving-eve spike from last year", () => {
  const hist = ctx.history.filter((h) => h.date < "2026-11-25");
  const f = forecastLocation({ ...ctx, history: hist }, "far", "2026-11-25");
  const factor = f.factors.find((x) => x.key === "thanksgiving_eve")!;
  assert.equal(factor.basis, "learned");
  assert.ok(factor.multiplier > 1.4, `multiplier ${factor.multiplier}`); // prior 1.3 pulled toward observed 1.8
});

test("ballgame lifts only the restaurant near the park", () => {
  const near = forecastLocation(ctx, "near-park", "2026-12-11");
  const far = forecastLocation(ctx, "far", "2026-12-11");
  const g = near.factors.find((x) => x.key === "event:sports")!;
  assert.ok(g && g.basis === "learned" && g.multiplier > 1.5, JSON.stringify(near.factors));
  assert.equal(far.factors.length, 0);
});

test("no history → insufficient_history, never invented numbers", () => {
  const f = forecastLocation({ history: [], locations: [FAR] }, "far", "2026-12-10");
  assert.equal(f.status, "insufficient_history");
  assert.equal(f.totalLbs.p50, 0);
});

test("capacity plan books for p90 and prices the deduction at risk", () => {
  const fs = forecastRange(ctx, ["near-park", "far"], ["2026-11-25", "2026-12-02"]);
  const plan = capacityPlan(fs, { booked: { "2026-11-25": { drivers: 0, reeferVans: 0 } } });
  const eve = plan.find((p) => p.date === "2026-11-25")!;
  const normal = plan.find((p) => p.date === "2026-12-02")!;
  const total = (p: typeof eve) => p.lbs.ambient.p50 + p.lbs.hot.p50 + p.lbs.cold.p50;
  assert.ok(total(eve) > total(normal) * 1.2, `${total(eve)} vs ${total(normal)}`);
  assert.ok(eve.expectedDeductionUsd > normal.expectedDeductionUsd);
  assert.ok(eve.recommend.drivers >= normal.recommend.drivers);
  assert.ok(eve.deductionAtRiskUsd > 0 && eve.deductionAtRiskUsd <= eve.expectedDeductionUsd);
  assert.equal(normal.deductionAtRiskUsd, 0); // no booking given → not computed
});

test("annual outlook runs the projection through the 15% cap", () => {
  const dates = Array.from({ length: 26 }, (_, i) => addDays("2026-12-06", i));
  const fs = forecastRange(ctx, ["near-park", "far"], dates);
  const small = annualOutlook({ entityType: "c_corp", taxYear: 2026, taxableIncome: 3_800_000, marginalRate: 0.28, ytdDeductions: 41_250, carryforwards: [] }, fs);
  assert.equal(small.cap.carryforward, 0);
  assert.ok(small.capHeadroom > 0);
  const tight = annualOutlook({ entityType: "c_corp", taxYear: 2026, taxableIncome: 100_000, marginalRate: 0.21, ytdDeductions: 15_000, carryforwards: [] }, fs);
  assert.ok(tight.cap.carryforward > 0);
  assert.match(tight.notes[0], /carries forward/);
});

test("upcoming spikes and prevention hints", () => {
  const spikes = upcomingSpikes(ctx, ["near-park", "far"], "2026-12-06", 30);
  assert.ok(spikes.some((s) => s.date === "2026-12-11" && s.locationId === "near-park"));
  assert.ok(spikes.some((s) => s.date === "2026-12-31")); // New Year's Eve prior
  const hints = preventionHints(ctx.history, 40);
  assert.ok(hints.some((h) => h.locationId === "near-park" && h.weekday === "Saturdays"));
  assert.ok(!hints.some((h) => h.locationId === "far"));
});

test("Track A entries aggregate into restaurant-nights in SF time", () => {
  const acts = dailyActualsFromEntries([
    {
      id: "e", locationId: "far", readyAt: "2026-12-05T06:30:00.000Z", safeHarbor: true, createdAt: "",
      items: [{ id: "i", sku: null, name: "Soup", category: "hot_prepared", quantity: 2, unit: "qt", pounds: 4, unitFmv: 10, unitBasis: 0 }],
    },
  ]);
  assert.equal(acts[0].date, "2026-12-04"); // 10:30pm Friday in SF
  assert.equal(acts[0].lbs.hot, 4);
  assert.equal(acts[0].deductionUsd.hot, 10);
});

test("spikes show up from the calendar even with no history yet", () => {
  const spikes = upcomingSpikes({ history: [], locations: [FAR] }, ["far"], "2026-12-06", 30);
  assert.deepEqual(spikes.map((s) => s.date), ["2026-12-24", "2026-12-31"]);
  assert.ok(spikes.every((s) => s.factors.every((f) => f.basis === "prior")));
});

// ---- intermittent donors (donate only some nights) ----
import { aggregate } from "../lib/forecast.ts";
function intermittent(): DailyActual[] {
  const out: DailyActual[] = [];
  let k = 0;
  for (let d = "2026-09-01"; d <= "2026-11-30"; d = addDays(d, 1)) {
    const wd = weekdayIndex(d);
    // Donates every Friday and Saturday (~60 lbs), and about one other night in four (~20 lbs).
    const on = wd === 5 || wd === 6 || (k++ % 4 === 0);
    const lbs = on ? (wd >= 5 ? 60 : 20) : 0;
    out.push({ locationId: "far", date: d, lbs: { ambient: lbs, hot: 0, cold: 0 }, deductionUsd: { ambient: lbs * 3, hot: 0, cold: 0 } });
  }
  return out;
}

test("intermittent donor: zero nights are real zeros, not a tiny nightly average", () => {
  const ictx: ForecastContext = { history: intermittent(), locations: [FAR] };
  const tue = forecastLocation(ictx, "far", "2026-12-08");
  const sat = forecastLocation(ictx, "far", "2026-12-05");
  assert.ok(tue.donateProbability < 0.5 && sat.donateProbability > 0.8, `${tue.donateProbability} ${sat.donateProbability}`);
  assert.equal(tue.totalLbs.p10, 0); // most Tuesdays nothing
  assert.ok(sat.totalLbs.p50 > 45 && sat.totalLbs.p50 < 75, `sat ${sat.totalLbs.p50}`);
});

test("a year ahead stays forecastable and the yearly range matches the run-rate", () => {
  const ictx: ForecastContext = { history: intermittent(), locations: [FAR] };
  const dates = Array.from({ length: 365 }, (_, i) => addDays("2026-12-01", i));
  const fs = forecastRange(ictx, ["far"], dates);
  assert.equal(fs.filter((f) => f.status !== "ok").length, 0);
  const year = aggregate(fs);
  const hist = intermittent().reduce((s, a) => s + a.deductionUsd.ambient, 0);
  const runRate = (hist * 365) / 91;
  assert.ok(Math.abs(year.p50 - runRate) / runRate < 0.15, `${year.p50} vs ${runRate}`);
  assert.ok(year.p10 > runRate * 0.4 && year.p90 < runRate * 1.6, JSON.stringify(year)); // not a 10× fan
});
