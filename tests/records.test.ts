import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildAllRecords,
  buildDonationRecord,
  cfoProjection,
  form8283Annual,
  form8283Csv,
  form8283Line,
  form8283Requirement,
  californiaCorporateDeduction,
  sb1383Csv,
  sb1383Monthly,
  type DonationHistory,
  type DonorProfile,
} from "../lib/records.ts";
import { CATEGORIES, type Restaurant } from "../lib/types.ts";
import { preparedFoodHold } from "../lib/surplus.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const history: DonationHistory = read("data/history.json");
const group = read("data/group.json");
const all: Restaurant[] = read("data/demo-restaurants.json").restaurants;
const locations = (group.locationIds as string[]).map((id) => all.find((r) => r.id === id)!);
const donor: DonorProfile = { legalName: group.name, ein: null, entityType: group.entityType, taxYear: 2026, taxableIncome: group.taxableIncome, marginalRate: group.marginalRate, carryforwards: group.carryforwards };
const records = buildAllRecords(history, { donor, locations });

const receivers = [{ id: "r1", name: "Test Kitchen", address: "1 Test St", ein: "12-3456789", kind: "meal_program" as const }];
const one = buildDonationRecord(
  {
    id: "D1", locationId: locations[0].id, receiverId: "r1", date: "2026-10-02", pickedUpAt: "", deliveredAt: "", safeHarbor: false,
    items: [
      { id: "a", sku: null, name: "Curry", category: "hot_prepared", quantity: 2, unit: "pan", pounds: 24, unitFmv: 140, unitBasis: 38 },
      { id: "b", sku: null, name: "Bread", category: "bakery", quantity: 10, unit: "loaf", pounds: 10, unitFmv: 4, unitBasis: 3 },
    ],
    pickupTempF: 150, dropoffTempF: 141, receivedBy: "J. Doe", acknowledgedAt: "2026-10-02T21:00:00-07:00",
  },
  { donor, locations, receivers, demo: false },
);

test("record totals use the §170(e)(3) formula per line", () => {
  // Curry: min(38 + 51, 76) = 76/unit → 152. Bread: min(3 + 0.5, 6) = 3.5/unit → 35.
  assert.deepEqual(one.lines.map((l) => l.deduction), [152, 35]);
  assert.deepEqual(one.totals, { pounds: 34, fmv: 320, basis: 106, deduction: 187, excessOverBasis: 81 });
  assert.equal(one.basisMethod, "actual");
  assert.deepEqual(one.foodTypes, ["Hot prepared", "Bakery"]);
  assert.equal(one.acknowledgment.receivedBy, "J. Doe");
  assert.ok(one.acknowledgment.statement.some((s) => /No goods or services/.test(s)));
  assert.ok(one.acknowledgment.statement.some((s) => /books and records/.test(s)), "1.170A-4A(b)(4)(i)(D)");
  assert.ok(one.donorCertification.some((s) => /180 days/.test(s)), "FDCA is the donor's representation");
});

test("Form 8283 line carries every Section A field, and flags a missing EIN", () => {
  const f = Object.fromEntries(form8283Line(one));
  assert.equal(f["Donee EIN (for your records)"], "12-3456789");
  assert.equal(f["(d) Date of the contribution"], "2026-10-02");
  assert.equal(f["(g) Donor's cost or adjusted basis"], "$106.00");
  assert.match(f["(h) Fair market value, reduced to the deduction"]!, /^\$187\.00 \(FMV \$320\.00/);
  assert.doesNotMatch(f["(e) Date acquired by donor"]!, /Various/, "Various is only for items held 12+ months");
  const demo = Object.fromEntries(form8283Line(records[0]));
  assert.equal(demo["Donee EIN (for your records)"], null);
});

test("annual Form 8283: one row per contribution, each with its own date", () => {
  const rows = form8283Annual(records, 2026);
  assert.equal(rows.length, records.length);
  assert.equal(new Set(rows.map((r) => r.donationId)).size, rows.length);
  for (const r of rows) {
    assert.match(r.date, /^2026-\d\d-\d\d$/);
    assert.ok(Math.abs(r.fmv - r.deduction - r.reduction) < 0.011);
  }
  assert.deepEqual(rows.map((r) => r.date), [...rows.map((r) => r.date)].sort());
  assert.equal(form8283Annual(records, 2025).length, 0);
  const csv = form8283Csv(rows).split("\n");
  assert.match(csv[0], /g_cost_or_adjusted_basis,h_amount_claimed_reduced_from_fmv,fmv_before_reduction,reduction,i_fmv_method/);
  assert.equal(csv.length, rows.length + 2);
});

test("Form 8283 requirement: $5,000 for widely held C corps, $500 otherwise, measured as deduction minus COGS", () => {
  const small = [one]; // excess over basis $81
  assert.equal(form8283Requirement(small, { ...donor, closelyHeld: false }, 2026).required, false);
  assert.ok(form8283Requirement(small, { ...donor, closelyHeld: false }, 2026).attach.some((a) => /Deduction for Donation of Inventory/.test(a)));
  const big = records; // tens of thousands over basis
  const wide = form8283Requirement(big, { ...donor, closelyHeld: false }, 2026);
  assert.equal(wide.threshold, 5000);
  assert.equal(wide.required, true);
  const unknown = form8283Requirement(big, donor, 2026);
  assert.equal(unknown.threshold, 500);
  assert.match(unknown.reason, /stricter \$500/);
  assert.ok(unknown.attach.some((a) => /line 19/.test(a)));
  const s = form8283Requirement(big, { ...donor, entityType: "s_corp" }, 2026);
  assert.ok(s.attach.some((a) => /Schedule K-1/.test(a)));
});

test("California allows only basis, capped at 10% of income", () => {
  assert.deepEqual(californiaCorporateDeduction([one], 1_000_000), { basis: 106, limit: 100000, allowed: 106 });
  assert.equal(californiaCorporateDeduction([one], 500).allowed, 50);
});

test("SB 1383 table: per month × location × organization, pounds add up", () => {
  const rows = sb1383Monthly(records);
  const total = rows.reduce((s, r) => s + r.pounds, 0);
  const expect = records.reduce((s, r) => s + r.totals.pounds, 0);
  assert.ok(Math.abs(total - expect) < 1, `${total} vs ${expect}`);
  assert.deepEqual([...new Set(rows.map((r) => r.month))], ["2026-09", "2026-10", "2026-11"]);
  for (const r of rows) assert.match(r.frequency, /^\d+ collections? \(≈[\d.]+\/week\)$/);
  assert.match(sb1383Csv(rows).split("\n")[0], /pounds_recovered,collections,frequency,food_types/);
});

test("CFO projection annualizes each location and applies the 15% cap", () => {
  const p = cfoProjection(records, history, donor, locations);
  assert.equal(p.locations.length, 12);
  assert.equal(p.period.days, 91);
  for (const l of p.locations) assert.ok(Math.abs(l.annualDeduction - (l.periodDeduction * 365) / 91) < 0.01);
  assert.ok(Math.abs(p.annualDeduction - p.locations.reduce((s, l) => s + l.annualDeduction, 0)) < 0.05);
  assert.equal(p.cap.limit, 570000);
  assert.ok(p.cap.allowed <= p.cap.limit);
  assert.equal(p.savings.federalRate, 0.21);
  // California counts basis only, so its savings are far below 8.84% of the federal deduction.
  assert.ok(p.savings.california < p.annualDeduction * 0.0884 * 0.6);
  assert.ok(Math.abs(p.savings.total - p.savings.federal - p.savings.california) < 0.011);
  assert.equal(p.demo, true);
});

test("demo history respects food-safety holds and is marked synthetic", () => {
  assert.equal(history.demo, true);
  for (const d of history.donations) {
    const loc = locations.find((l) => l.id === d.locationId)!;
    if (preparedFoodHold(loc)) for (const it of d.items) assert.ok(!CATEGORIES[it.category].prepared, `${d.id} has prepared food from a held location`);
  }
  for (const r of history.receivers) assert.match(r.name, /\(demo\)$/);
});

test("grocery account: records use shelf-price and resale wording, and every donation has a known store", () => {
  const g = read("data/grocery-group.json");
  const gHistory: DonationHistory = read("data/history-grocery.json");
  const gLocations = (g.locationIds as string[]).map((id) => all.find((r) => r.id === id)!);
  const gDonor: DonorProfile = { ...donor, legalName: g.name, taxableIncome: g.taxableIncome, carryforwards: g.carryforwards, channel: "grocery" };
  const gRecords = buildAllRecords(gHistory, { donor: gDonor, locations: gLocations });
  assert.ok(gRecords.length > 100);
  assert.ok(gRecords.every((r) => r.id.startsWith("GRO-")), "IDs don't collide with the restaurant group's DON- records");
  assert.match(gRecords[0].fmvMethod, /^Shelf price/);
  assert.equal(form8283Line(gRecords[0]).find(([k]) => k.startsWith("(f)"))![1], "Purchase (bought as inventory for resale)");
  assert.match(one.fmvMethod, /^Menu price/);
  // Only grocery products, and frozen-only loads travel frozen.
  for (const r of gRecords) {
    if (r.lines.every((l) => l.category === "frozen")) assert.ok(r.temperatures.pickupF! <= 10);
  }
  const p = cfoProjection(gRecords, gHistory, gDonor, gLocations);
  assert.equal(p.locations.length, gLocations.length);
  assert.ok(p.locations.every((l) => l.donations > 0));
});
