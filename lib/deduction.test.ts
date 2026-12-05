import { test } from "node:test";
import assert from "node:assert/strict";
import {
  itemDeduction,
  safeHarborBasis,
  lineDeduction,
  donationDeduction,
  applyEntityCap,
  estimatedTaxSavings,
  DEDUCTION_DISCLAIMER,
} from "./deduction.ts";

test("itemDeduction: hand-checked numbers", () => {
  // Example from the research doc: cost $100, sells for $300 → min(200, 200) = 200
  assert.equal(itemDeduction(100, 300), 200);
  // Small markup: min(100 + 25, 200) = 125
  assert.equal(itemDeduction(100, 150), 125);
  // Big markup, so 2B binds: min(100 + 450, 200) = 200
  assert.equal(itemDeduction(100, 1000), 200);
  // Restaurant entrée: cost $6, menu price $24 → min(6 + 9, 12) = 12
  assert.equal(itemDeduction(6, 24), 12);
  // Cost $8, price $10 → min(8 + 1, 16) = 9
  assert.equal(itemDeduction(8, 10), 9);
  // FMV below cost: deduct FMV
  assert.equal(itemDeduction(100, 80), 80);
  assert.equal(itemDeduction(0, 50), 0);
  assert.throws(() => itemDeduction(-1, 10));
});

test("safe harbor: basis = 25% of FMV, so the deduction is 50% of FMV", () => {
  assert.equal(safeHarborBasis(20), 5);
  // B = 5, FMV = 20 → min(5 + 7.5, 10) = 10
  assert.equal(itemDeduction(safeHarborBasis(20), 20), 10);
  const line = lineDeduction({ name: "Lasagna tray", quantity: 4, unitFmv: 60 }, { safeHarbor: true });
  assert.equal(line.unitBasis, 15);
  assert.equal(line.unitDeduction, 30);
  assert.equal(line.deduction, 120);
  assert.equal(line.cogsAdjustment, 60);
  assert.equal(line.excessOverBasis, 60);
  assert.equal(line.basisMethod, "safe_harbor");
});

test("lineDeduction requires a cost unless the safe harbor is on", () => {
  assert.throws(() => lineDeduction({ name: "Soup", quantity: 1, unitFmv: 9 }), /unit cost/);
});

test("donationDeduction totals the lines", () => {
  const r = donationDeduction([
    { name: "Roast chicken", quantity: 10, unitBasis: 6, unitFmv: 24 }, // 12 each → 120
    { name: "Bread loaf", quantity: 20, unitBasis: 1.5, unitFmv: 5 }, // min(3.25, 3) = 3 → 60
    { name: "Salad", quantity: 3, unitBasis: 4.1, unitFmv: 11.5 }, // min(7.8, 8.2) = 7.8 → 23.40
  ]);
  assert.deepEqual(r.lines.map((l) => l.deduction), [120, 60, 23.4]);
  assert.equal(r.totalDeduction, 203.4);
  assert.equal(r.totalCogsAdjustment, 60 + 30 + 12.3);
  assert.equal(r.totalFmv, 240 + 100 + 34.5);
});

test("applyEntityCap: 15% cap and carryforward", () => {
  // Income $100k → cap $15k; $20k donated → $15k allowed, $5k carried forward
  const r = applyEntityCap(20_000, 100_000, { year: 2026 });
  assert.equal(r.limit, 15_000);
  assert.equal(r.allowed, 15_000);
  assert.equal(r.carryforward, 5_000);
  assert.deepEqual(r.carryforwards, [{ year: 2026, amount: 5_000 }]);

  // Under the cap: everything allowed
  const u = applyEntityCap(8_000, 100_000);
  assert.equal(u.allowed, 8_000);
  assert.equal(u.carryforward, 0);
  assert.deepEqual(u.carryforwards, []);

  // A loss year: nothing allowed, everything carried forward
  const loss = applyEntityCap(3_000, -50_000, { year: 2026 });
  assert.equal(loss.allowed, 0);
  assert.equal(loss.carryforward, 3_000);
});

test("applyEntityCap: current year first, then carryovers oldest first, expired after 5 years", () => {
  const r = applyEntityCap(10_000, 100_000, {
    year: 2027,
    carryforwards: [
      { year: 2024, amount: 4_000 },
      { year: 2021, amount: 9_999 }, // 6 years old, so expired
      { year: 2022, amount: 2_000 }, // 5 years old, still usable
    ],
  });
  // Cap $15k: $10k current, then $2k (2022) and $3k of 2024
  assert.equal(r.allowedFromCurrent, 10_000);
  assert.equal(r.allowedFromCarryforward, 5_000);
  assert.equal(r.allowed, 15_000);
  assert.deepEqual(r.carryforwards, [{ year: 2024, amount: 1_000 }]);
  assert.deepEqual(r.expired, [{ year: 2021, amount: 9_999 }]);
});

test("applyEntityCap: optional 1% corporate floor estimate", () => {
  // Income $1M → floor $10k; $50k donated → $40k remains, below the $150k cap
  const r = applyEntityCap(50_000, 1_000_000, { year: 2026, estimateCorporateFloor: true });
  assert.equal(r.floorReduction, 10_000);
  assert.equal(r.allowed, 40_000);
  // Doesn't apply to S corps or before 2026
  assert.equal(applyEntityCap(50_000, 1_000_000, { year: 2026, entityType: "s_corp", estimateCorporateFloor: true }).floorReduction, 0);
  assert.equal(applyEntityCap(50_000, 1_000_000, { year: 2025, estimateCorporateFloor: true }).floorReduction, 0);
  // Off by default
  assert.equal(applyEntityCap(50_000, 1_000_000).floorReduction, 0);
});

test("estimatedTaxSavings and disclaimer", () => {
  assert.equal(estimatedTaxSavings(203.4, 0.21), 42.71);
  assert.throws(() => estimatedTaxSavings(100, 21));
  assert.match(DEDUCTION_DISCLAIMER, /2026/);
  assert.match(DEDUCTION_DISCLAIMER, /being clarified/);
});
