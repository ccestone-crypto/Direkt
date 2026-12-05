import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeEntry, preparedFoodHold, type TaxProfile } from "./surplus.ts";
import type { SurplusItem } from "./types.ts";

const tax: TaxProfile = {
  entityType: "c_corp",
  taxYear: 2026,
  taxableIncome: 1_000_000, // cap $150k
  marginalRate: 0.28,
  ytdDeductions: 10_000,
  carryforwards: [],
};

const items: SurplusItem[] = [
  // min(31 + 32.5, 62) = 62 per pan → 124
  { id: "a", sku: "HP-01", name: "Short rib", category: "hot_prepared", quantity: 2, unit: "half pan", pounds: 12, unitFmv: 96, unitBasis: 31 },
  // min(2.2 + 3.4, 4.4) = 4.4 per loaf → 44
  { id: "b", sku: "BK-01", name: "Sourdough", category: "bakery", quantity: 10, unit: "loaf", pounds: 15, unitFmv: 9, unitBasis: 2.2 },
];

const okLocation = { safety: "ok" as const, inspection: null };
const blockedLocation = {
  safety: "blocked" as const,
  inspection: { lastDate: "2026-10-26", lastStatus: "Pass", closuresLast12mo: 1, conditionalLast12mo: 0 },
};

test("summarizeEntry totals deductions, pounds, savings and cap room", () => {
  const s = summarizeEntry(items, { safeHarbor: false, location: okLocation, tax });
  assert.deepEqual(s.lines.map((l) => l.deduction), [124, 44]);
  assert.equal(s.totalDeduction, 168);
  assert.equal(s.totalPounds, 27);
  assert.equal(s.taxSavings, 47.04);
  assert.equal(s.cap.allowed, 10_168);
  assert.equal(s.capRoomLeft, 150_000 - 10_168);
});

test("safe harbor: deduction is half the menu price", () => {
  const s = summarizeEntry(items, { safeHarbor: true, location: okLocation, tax });
  assert.deepEqual(s.lines.map((l) => l.deduction), [96, 45]);
});

test("prepared food from a location with a recent closure is held back and earns no deduction", () => {
  const s = summarizeEntry(items, { safeHarbor: false, location: blockedLocation, tax });
  assert.equal(s.lines[0].heldBack, true);
  assert.match(s.lines[0].heldBackReason!, /closure/);
  assert.equal(s.lines[1].heldBack, false);
  assert.equal(s.totalDeduction, 44);
  assert.equal(s.heldBackPounds, 12);
  assert.equal(preparedFoodHold(okLocation), null);
});
