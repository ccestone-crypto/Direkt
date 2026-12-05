/**
 * Donation records (Step 7): the per-donation record, Form 8283 support, the
 * SB 1383 monthly recovery table, and the CFO's annual projection.
 *
 * Pure functions over plain data, so the Next.js pages, the Base44 function and
 * the CSV exports all produce the same numbers. Money comes from lib/deduction.ts.
 */
import {
  applyEntityCap,
  cents,
  DEDUCTION_DISCLAIMER,
  estimatedTaxSavings,
  lineDeduction,
  type CapResult,
  type Carryforward,
  type EntityType,
  type LineResult,
} from "./deduction.ts";
import { CATEGORIES, type Channel, type FoodCategory, type Restaurant, type SurplusItem, type Temp } from "./types.ts";
import type { OrderEvent } from "./orders.ts";
import { CATEGORY_TEMP } from "./adapters.ts";
import { aggregate, annualOutlook, forecastRange, type AnnualOutlook, type DailyActual, type Range } from "./forecast.ts";

// ---------- input data ----------

export interface HistoryReceiver {
  id: string;
  name: string;
  address: string;
  ein: string | null; // the donee's EIN; needed on the record and on Form 8283
  kind: "meal_program" | "pantry";
  contact?: string | null; // SB 1383 records need the organization's contact information
  agreementOnFile?: boolean; // SB 1383: a contract or written agreement with this organization
}

export interface HistoryDonation {
  id: string;
  locationId: string;
  receiverId: string;
  date: string; // YYYY-MM-DD, date of contribution (delivery)
  pickedUpAt: string;
  deliveredAt: string;
  safeHarbor: boolean;
  items: SurplusItem[];
  pickupTempF: number | null;
  dropoffTempF: number | null;
  receivedBy: string; // receiver's staff member who signed
  acknowledgedAt: string;
  batchId?: string; // links to the Order (lib/orders.ts) that moved this batch
  order?: OrderProofSource; // or embed the order's public part directly
}

/** The parts of an Order a record may cite. Never the pickup code or delivery PIN. */
export interface OrderProofSource {
  orderNumber: string;
  batchId: string;
  status: string;
  history: OrderEvent[];
}

export interface TransferProof {
  orderNumber: string;
  complete: boolean; // both the handoff code and the delivery PIN were verified
  events: { type: string; label: string; at: string; by: OrderEvent["by"]; note?: string }[];
}

const PROOF_EVENTS: Record<string, string> = {
  arrived_pickup: "Driver checked in at the restaurant",
  handoff: "Restaurant verified the driver's pickup code and released the food",
  loaded: "Driver confirmed loading",
  arrived_dropoff: "Driver checked in at the receiver",
  delivered: "Receiver's delivery PIN verified: food received",
};

/** Proof of transfer and receipt from an order's history (three-party handoff in lib/orders.ts). */
export function transferProof(order: OrderProofSource): TransferProof {
  const events = order.history
    .filter((e) => e.type in PROOF_EVENTS)
    .map((e) => ({ type: e.type, label: PROOF_EVENTS[e.type], at: e.at, by: e.by, ...(e.note ? { note: e.note } : {}) }));
  const has = (t: string) => events.some((e) => e.type === t);
  return { orderNumber: order.orderNumber, complete: has("handoff") && has("delivered") && order.status === "delivered", events };
}

export interface DonationHistory {
  _note?: string;
  demo: boolean; // true = synthetic; every record is watermarked and must never be filed
  period: { from: string; to: string };
  receivers: HistoryReceiver[];
  donations: HistoryDonation[];
}

export interface DonorProfile {
  legalName: string;
  ein: string | null;
  entityType: EntityType;
  taxYear: number;
  taxableIncome: number;
  marginalRate: number;
  carryforwards: Carryforward[];
  /** Closely held or personal service C corps file Form 8283 above $500; other C corps above $5,000. Unknown = treated as closely held (stricter). */
  closelyHeld?: boolean;
  federalRate?: number; // default 21% for C corps
  californiaRate?: number; // default 8.84% (CA franchise tax); CA allows only basis, not the enhanced amount
  /** Restaurants price food on the menu and cook it; grocers resell it. Changes the FMV and "how acquired" wording. Default restaurant. */
  channel?: Channel;
}

// ---------- the per-donation record ----------

/**
 * What the receiver signs on each record. Covers the donee statement for food inventory
 * (26 CFR §1.170A-4A(b)(4)(i)(A)–(D)) and the contemporaneous written acknowledgment
 * (IRC §170(f)(8); 26 CFR §1.170A-13(f)(2)). Must be in hand by the return's due date.
 */
export const DONEE_STATEMENT = [
  "Received the food described on this record on the date shown.",
  "No goods or services were provided in return for this contribution.",
  "The donee is an organization described in IRC §501(c)(3) and is not a private foundation (other than an operating foundation).",
  "The food will be used in compliance with IRC §170(e)(3): only for purposes related to the donee's exempt purpose, solely for the " +
    "care of the ill, the needy or infants, and it will not be transferred in exchange for money, other property or services.",
  "The donee will keep adequate books and records and make them available to the Internal Revenue Service on request.",
];

/** What the donor certifies (26 CFR §1.170A-4A(b)(5); IRC §170(e)(3)(C)(i)). */
export const DONOR_CERTIFICATION = [
  "The food was apparently wholesome food when donated.",
  "The food complied with the Federal Food, Drug, and Cosmetic Act on the date of the contribution and for the 180 days before it.",
];

export const FMV_METHOD = "Menu price charged for the same item at or near the date of contribution (POS)";
export const FMV_METHOD_GROCERY = "Shelf price charged for the same item at or near the date of contribution (POS)";

export interface RecordLine extends LineResult {
  sku: string | null;
  category: FoodCategory;
  categoryLabel: string;
  unit: string;
  pounds: number;
  fmv: number; // quantity × unitFmv
}

export interface DonationRecord {
  id: string;
  demo: boolean;
  date: string;
  donor: { legalName: string; ein: string | null; entityType: EntityType; location: { id: string; name: string; address: string } };
  receiver: HistoryReceiver;
  pickedUpAt: string;
  deliveredAt: string;
  lines: RecordLine[];
  totals: { pounds: number; fmv: number; basis: number; deduction: number; excessOverBasis: number };
  basisMethod: "actual" | "safe_harbor";
  fmvMethod: string;
  howAcquired: string; // Form 8283 column (f)
  foodTypes: string[];
  temperatures: { pickupF: number | null; dropoffF: number | null };
  acknowledgment: { receivedBy: string; acknowledgedAt: string; statement: string[] };
  donorCertification: string[];
  proof: TransferProof | null; // null when no order was recorded for this batch
  disclaimer: string;
}

export function buildDonationRecord(
  d: HistoryDonation,
  ctx: { donor: DonorProfile; locations: Pick<Restaurant, "id" | "name" | "address">[]; receivers: HistoryReceiver[]; demo: boolean; orders?: OrderProofSource[] },
): DonationRecord {
  const order = d.order ?? (d.batchId ? ctx.orders?.find((o) => o.batchId === d.batchId) : undefined);
  const loc = ctx.locations.find((l) => l.id === d.locationId);
  const rcv = ctx.receivers.find((r) => r.id === d.receiverId);
  if (!loc) throw new Error(`Donation ${d.id}: unknown location ${d.locationId}`);
  if (!rcv) throw new Error(`Donation ${d.id}: unknown receiver ${d.receiverId}`);
  const lines: RecordLine[] = d.items.map((it) => {
    const l = lineDeduction({ name: it.name, quantity: it.quantity, unitBasis: it.unitBasis, unitFmv: it.unitFmv }, { safeHarbor: d.safeHarbor });
    return {
      ...l,
      sku: it.sku,
      category: it.category,
      categoryLabel: CATEGORIES[it.category].label,
      unit: it.unit,
      pounds: it.pounds,
      fmv: cents(it.unitFmv * it.quantity),
    };
  });
  const sum = (f: (l: RecordLine) => number) => cents(lines.reduce((s, l) => s + f(l), 0));
  return {
    id: d.id,
    demo: ctx.demo,
    date: d.date,
    donor: { legalName: ctx.donor.legalName, ein: ctx.donor.ein, entityType: ctx.donor.entityType, location: { id: loc.id, name: loc.name, address: loc.address } },
    receiver: rcv,
    pickedUpAt: d.pickedUpAt,
    deliveredAt: d.deliveredAt,
    lines,
    totals: {
      pounds: Math.round(lines.reduce((s, l) => s + l.pounds, 0) * 10) / 10,
      fmv: sum((l) => l.fmv),
      basis: sum((l) => l.cogsAdjustment),
      deduction: sum((l) => l.deduction),
      excessOverBasis: sum((l) => l.excessOverBasis),
    },
    basisMethod: d.safeHarbor ? "safe_harbor" : "actual",
    fmvMethod: ctx.donor.channel === "grocery" ? FMV_METHOD_GROCERY : FMV_METHOD,
    howAcquired: ctx.donor.channel === "grocery" ? HOW_ACQUIRED_GROCERY : HOW_ACQUIRED,
    foodTypes: [...new Set(lines.map((l) => l.categoryLabel))],
    temperatures: { pickupF: d.pickupTempF, dropoffF: d.dropoffTempF },
    acknowledgment: { receivedBy: d.receivedBy, acknowledgedAt: d.acknowledgedAt, statement: DONEE_STATEMENT },
    donorCertification: DONOR_CERTIFICATION,
    proof: order ? transferProof(order) : null,
    disclaimer: DEDUCTION_DISCLAIMER,
  };
}

export function buildAllRecords(history: DonationHistory, ctx: { donor: DonorProfile; locations: Pick<Restaurant, "id" | "name" | "address">[]; orders?: OrderProofSource[] }) {
  return history.donations.map((d) => buildDonationRecord(d, { ...ctx, receivers: history.receivers, demo: history.demo }));
}

// ---------- SB 1383 monthly table ----------

export interface Sb1383Row {
  month: string; // YYYY-MM
  locationName: string;
  receiverName: string;
  receiverKind: HistoryReceiver["kind"];
  receiverAddress: string;
  receiverContact: string | null;
  agreementOnFile: boolean | null; // null = not recorded
  pounds: number;
  collections: number; // pickups that month
  frequency: string; // e.g. "13 collections (≈3/week)"
  foodTypes: string[];
}

/** Pounds, frequency and food types recovered per month, per location and receiving organization. */
export function sb1383Monthly(records: DonationRecord[]): Sb1383Row[] {
  const rows = new Map<string, Sb1383Row & { types: Set<string> }>();
  for (const r of records) {
    const month = r.date.slice(0, 7);
    const key = `${month}|${r.donor.location.id}|${r.receiver.id}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        month, locationName: r.donor.location.name, receiverName: r.receiver.name, receiverKind: r.receiver.kind,
        receiverAddress: r.receiver.address, receiverContact: r.receiver.contact ?? null, agreementOnFile: r.receiver.agreementOnFile ?? null, pounds: 0, collections: 0, frequency: "", foodTypes: [], types: new Set() };
      rows.set(key, row);
    }
    row.pounds += r.totals.pounds;
    row.collections += 1;
    for (const t of r.foodTypes) row.types.add(t);
  }
  return [...rows.values()]
    .map(({ types, ...row }) => {
      const weeks = daysInMonth(row.month) / 7;
      return {
        ...row,
        pounds: Math.round(row.pounds * 10) / 10,
        frequency: `${row.collections} collection${row.collections === 1 ? "" : "s"} (≈${Math.round((row.collections / weeks) * 10) / 10}/week)`,
        foodTypes: [...types].sort(),
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month) || a.locationName.localeCompare(b.locationName) || a.receiverName.localeCompare(b.receiverName));
}

function daysInMonth(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// ---------- CFO projection ----------

export interface LocationProjection {
  locationId: string;
  name: string;
  donations: number;
  pounds: number;
  periodDeduction: number;
  annualDeduction: number;
  annualBasis: number;
  annualPounds: number;
}

export interface CfoProjection {
  period: { from: string; to: string; days: number };
  locations: LocationProjection[];
  annualDeduction: number; // projected, before the 15% cap
  annualPounds: number;
  cap: CapResult; // the projected year run through the entity-level 15% cap
  /** Federal: capped §170(e)(3) deduction × federal rate. California (C corps): basis only, ≤10% of income, × CA rate. */
  savings: { federal: number; california: number; total: number; federalRate: number; californiaRate: number; californiaDeduction: number };
  demo: boolean;
}

/** Annualize the history: each location's deduction per day × 365, then the entity-level cap. */
export function cfoProjection(
  records: DonationRecord[],
  history: Pick<DonationHistory, "period" | "demo">,
  donor: DonorProfile,
  locations: Pick<Restaurant, "id" | "name">[],
): CfoProjection {
  const days = Math.round((Date.parse(history.period.to) - Date.parse(history.period.from)) / 86_400_000) + 1;
  const scale = 365 / days;
  const per = locations.map((l) => {
    const mine = records.filter((r) => r.donor.location.id === l.id);
    const periodDeduction = cents(mine.reduce((s, r) => s + r.totals.deduction, 0));
    const periodBasis = mine.reduce((s, r) => s + r.totals.basis, 0);
    const pounds = mine.reduce((s, r) => s + r.totals.pounds, 0);
    return {
      locationId: l.id,
      name: l.name,
      donations: mine.length,
      pounds: Math.round(pounds),
      periodDeduction,
      annualDeduction: cents(periodDeduction * scale),
      annualBasis: cents(periodBasis * scale),
      annualPounds: Math.round(pounds * scale),
    };
  });
  const annualDeduction = cents(per.reduce((s, l) => s + l.annualDeduction, 0));
  const cap = applyEntityCap(annualDeduction, donor.taxableIncome, { year: donor.taxYear, entityType: donor.entityType, carryforwards: donor.carryforwards });
  const isC = donor.entityType === "c_corp";
  const federalRate = donor.federalRate ?? (isC ? 0.21 : donor.marginalRate);
  const californiaRate = isC ? (donor.californiaRate ?? 0.0884) : 0;
  // California taxable income isn't in the profile; federal taxable income stands in for the 10% limit.
  const californiaDeduction = isC ? Math.min(per.reduce((s, l) => s + l.annualBasis, 0), donor.taxableIncome * 0.1) : 0;
  const federal = estimatedTaxSavings(cap.allowed, federalRate);
  const california = cents(californiaDeduction * californiaRate);
  return {
    period: { ...history.period, days },
    locations: per.sort((a, b) => b.annualDeduction - a.annualDeduction),
    annualDeduction,
    annualPounds: per.reduce((s, l) => s + l.annualPounds, 0),
    cap,
    savings: { federal, california, total: cents(federal + california), federalRate, californiaRate, californiaDeduction: cents(californiaDeduction) },
    demo: history.demo,
  };
}

// ---------- CSV ----------

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const cell = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

export function sb1383Csv(rows: Sb1383Row[]): string {
  return toCsv(
    ["month", "location", "food_recovery_organization", "organization_type", "address", "contact", "written_agreement_on_file", "pounds_recovered", "collections", "frequency", "food_types"],
    rows.map((r) => [r.month, r.locationName, r.receiverName, r.receiverKind, r.receiverAddress, r.receiverContact ?? "", r.agreementOnFile == null ? "not recorded" : r.agreementOnFile ? "yes" : "NO", r.pounds, r.collections, r.frequency, r.foodTypes.join("; ")]),
  );
}

/** Every line of every donation: the detail a CPA or auditor asks for. */
export function donationLinesCsv(records: DonationRecord[]): string {
  return toCsv(
    ["donation_id", "date", "location", "receiver", "receiver_ein", "item", "category", "quantity", "unit", "pounds", "unit_fmv", "fmv", "unit_basis", "basis", "basis_method", "deduction", "excess_over_basis", "received_by", "demo"],
    records.flatMap((r) =>
      r.lines.map((l) => [
        r.id, r.date, r.donor.location.name, r.receiver.name, r.receiver.ein ?? "", l.name, l.categoryLabel, l.quantity, l.unit, l.pounds,
        l.unitFmv, l.fmv, l.unitBasis, l.cogsAdjustment, l.basisMethod, l.deduction, l.excessOverBasis, r.acknowledgment.receivedBy, r.demo ? "DEMO" : "",
      ]),
    ),
  );
}

// ---------- Form 8283 support ----------
// Form 8283 instructions (Rev. 12/2025): food inventory (§1221(a)(1) property) goes in Section A at any
// amount, with no qualified appraisal (IRC §170(f)(11)(A)(ii)(I)). Each contribution gets its own row with
// its own date. Because the §170(e)(3) deduction is below FMV, column (h) carries the reduced amount and a
// statement showing FMV and the computation is attached.

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export const HOW_ACQUIRED = "Purchase (ingredients bought and prepared as inventory for sale)";
export const HOW_ACQUIRED_GROCERY = "Purchase (bought as inventory for resale)";
export const FMV_METHOD_8283 = "Comparable sales: the donor's own selling price for the same item (IRC §170(e)(3)(C)(v))";

function describe(r: DonationRecord): string {
  return `Food inventory, ${r.totals.pounds} lbs: ${r.lines.map((l) => `${l.quantity} ${l.unit} ${l.name}`).join("; ")}. Apparently wholesome, fit for human consumption.`;
}

/** One donation, laid out as its row on Form 8283 Section A, Part I, line 1. */
export function form8283Line(r: DonationRecord): [string, string | null][] {
  return [
    ["(a) Donee name and address", `${r.receiver.name}, ${r.receiver.address}`],
    ["Donee EIN (for your records)", r.receiver.ein],
    ["(c) Description and condition", describe(r)],
    ["(d) Date of the contribution", r.date],
    ["(e) Date acquired by donor", `${r.date} (approximate: prepared or bought for this service)`],
    ["(f) How acquired by donor", r.howAcquired],
    ["(g) Donor's cost or adjusted basis", `${money(r.totals.basis)}${r.basisMethod === "safe_harbor" ? " (25% of FMV safe harbor, §170(e)(3)(C)(iv))" : ""}`],
    ["(h) Fair market value, reduced to the deduction", `${money(r.totals.deduction)} (FMV ${money(r.totals.fmv)}; see reduction statement)`],
    ["(i) Method used to determine FMV", FMV_METHOD_8283],
  ];
}

export interface Form8283Row {
  donationId: string;
  doneeName: string;
  doneeAddress: string;
  doneeEin: string | null;
  description: string;
  date: string;
  dateAcquired: string;
  howAcquired: string;
  basis: number;
  fmv: number;
  deduction: number; // goes in column (h), reduced from FMV
  reduction: number; // fmv - deduction, explained on the reduction statement
  excessOverBasis: number; // deduction - basis: the Form 8283 threshold measure for inventory
  fmvMethod: string;
}

/** Every contribution in the tax year as a Form 8283 Section A row, in date order. */
export function form8283Annual(records: DonationRecord[], taxYear: number): Form8283Row[] {
  return records
    .filter((r) => r.date.startsWith(String(taxYear)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .map((r) => ({
      donationId: r.id,
      doneeName: r.receiver.name,
      doneeAddress: r.receiver.address,
      doneeEin: r.receiver.ein,
      description: describe(r),
      date: r.date,
      dateAcquired: r.date,
      howAcquired: r.howAcquired,
      basis: r.totals.basis,
      fmv: r.totals.fmv,
      deduction: r.totals.deduction,
      reduction: cents(r.totals.fmv - r.totals.deduction),
      excessOverBasis: r.totals.excessOverBasis,
      fmvMethod: FMV_METHOD_8283,
    }));
}

export interface Form8283Requirement {
  required: boolean;
  threshold: number;
  measure: number; // the year's deduction minus what would have been cost of goods sold
  reason: string;
  attach: string[]; // what goes with the return
}

/**
 * Is Form 8283 required? For inventory, the test uses deduction minus COGS (26 CFR §1.170A-13(c)(1)(ii)),
 * with similar items given during the year counted together. C corps other than closely held or personal
 * service corps file only above $5,000; everyone else above $500.
 */
export function form8283Requirement(records: DonationRecord[], donor: DonorProfile, taxYear: number): Form8283Requirement {
  const mine = records.filter((r) => r.date.startsWith(String(taxYear)));
  const measure = cents(mine.reduce((s, r) => s + r.totals.excessOverBasis, 0));
  const widelyHeldC = donor.entityType === "c_corp" && donor.closelyHeld === false;
  const threshold = widelyHeldC ? 5000 : 500;
  const required = measure > threshold;
  const attach: string[] = [];
  if (required) {
    attach.push("Form 8283, Section A, one row per contribution (use continuation sheets as needed)");
    attach.push("Statement for column (h): each contribution's FMV, the deduction claimed and how the reduction was computed (the reduction statement in this packet)");
  } else if (mine.length) {
    attach.push('Statement titled "Deduction for Donation of Inventory": contribution deduction, minus cost of goods sold if sold instead, equals the amount tested (in this packet)');
  }
  if (donor.entityType === "c_corp") {
    attach.push("Form 1120 line 19 statement: the kind of property contributed (food inventory) and the method used to determine its FMV");
  }
  if (donor.entityType === "s_corp" || donor.entityType === "partnership") {
    attach.push("A copy of the completed Form 8283 to each shareholder or partner with their Schedule K-1");
  }
  const who = widelyHeldC ? "a C corporation that isn't closely held or a personal service corporation" : donor.entityType === "c_corp" ? "a closely held (or personal service) C corporation" : "this entity type";
  return {
    required,
    threshold,
    measure,
    reason: `Deduction minus cost of goods sold for the year's food inventory is ${money(measure)}; the threshold for ${who} is ${money(threshold)}.` +
      (donor.entityType === "c_corp" && donor.closelyHeld === undefined ? " Ownership not recorded, so the stricter $500 threshold is used." : ""),
    attach,
  };
}

export function form8283Csv(rows: Form8283Row[]): string {
  return toCsv(
    ["donation_id", "a_donee_name", "a_donee_address", "donee_ein", "c_description_and_condition", "d_date_of_contribution", "e_date_acquired", "f_how_acquired",
      "g_cost_or_adjusted_basis", "h_amount_claimed_reduced_from_fmv", "fmv_before_reduction", "reduction", "i_fmv_method", "excess_over_basis"],
    rows.map((r) => [r.donationId, r.doneeName, r.doneeAddress, r.doneeEin ?? "", r.description, r.date, r.dateAcquired, r.howAcquired, r.basis, r.deduction, r.fmv, r.reduction, r.fmvMethod, r.excessOverBasis]),
  );
}

// ---------- California ----------

/**
 * California corporations don't get the enhanced deduction: the deduction is limited to the adjusted basis of
 * the property and to 10% of California net income (FTB Form 100 instructions, line 14; R&TC §24357).
 */
export function californiaCorporateDeduction(records: DonationRecord[], californiaNetIncome: number) {
  const basis = cents(records.reduce((s, r) => s + r.totals.basis, 0));
  const limit = cents(Math.max(0, californiaNetIncome) * 0.1);
  return { basis, limit, allowed: Math.min(basis, limit) };
}

// ---------- CFO forecast ----------

/**
 * Restaurant-nights for the forecaster. Every night in the history period counts for every location, so a
 * night with no donation is a real zero. Leaving those nights out would make every night look like a donation night.
 */
export function dailyActualsFromRecords(records: DonationRecord[], period: { from: string; to: string }, locationIds: string[]): DailyActual[] {
  const zero = (): Record<Temp, number> => ({ ambient: 0, hot: 0, cold: 0 });
  const byKey = new Map<string, DailyActual>();
  for (let d = period.from; d <= period.to; d = nextDay(d)) {
    for (const id of locationIds) byKey.set(`${id}|${d}`, { locationId: id, date: d, lbs: zero(), deductionUsd: zero() });
  }
  for (const r of records) {
    const a = byKey.get(`${r.donor.location.id}|${r.date}`);
    if (!a) continue;
    for (const l of r.lines) {
      const t = CATEGORY_TEMP[l.category];
      a.lbs[t] += l.pounds;
      a.deductionUsd[t] += l.deduction;
    }
  }
  return [...byKey.values()].sort((x, y) => x.date.localeCompare(y.date) || x.locationId.localeCompare(y.locationId));
}

function nextDay(d: string): string {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

function datesFrom(from: string, n: number): string[] {
  const out = [from];
  while (out.length < n) out.push(nextDay(out[out.length - 1]));
  return out;
}

export interface CfoForecast {
  demo: boolean;
  history: { from: string; to: string; days: number };
  horizon: { from: string; to: string; days: number }; // the 12 months after the history ends
  total: Range; // projected deduction over the horizon, before the 15% limit
  locations: { locationId: string; name: string; range: Range; nightsForecast: number; nightsWithoutHistory: number }[];
  nightsWithoutHistory: number;
  runRate: number; // the simple check: history × 365 / days
  taxYear: {
    year: number;
    recorded: number; // deductions in the records so far this tax year
    recordedFrom: string | null;
    restOfYear: Range;
    outlook: AnnualOutlook;
    savings: { federal: number; california: number; total: number; federalRate: number; californiaRate: number; californiaDeduction: number };
  };
  notes: string[];
}

/** CFO projection from the forecaster (lib/forecast.ts): weekday patterns, holidays and a p10–p90 range per location. */
export function cfoForecast(
  records: DonationRecord[],
  history: Pick<DonationHistory, "period" | "demo">,
  donor: DonorProfile,
  locations: Pick<Restaurant, "id" | "name" | "lat" | "lng">[],
): CfoForecast {
  const ids = locations.map((l) => l.id);
  const days = Math.round((Date.parse(history.period.to) - Date.parse(history.period.from)) / 86_400_000) + 1;
  const ctx = { history: dailyActualsFromRecords(records, history.period, ids), locations };
  const start = nextDay(history.period.to);
  const horizon = datesFrom(start, 365);
  const fc = forecastRange(ctx, ids, horizon);
  // Add nights as expected values and variances, not by summing each night's p10/p90.
  const sumRange = (xs: typeof fc): Range => {
    const { p10, p50, p90 } = aggregate(xs);
    return { p10, p50, p90 };
  };
  const per = locations
    .map((l) => {
      const mine = fc.filter((f) => f.locationId === l.id);
      return { locationId: l.id, name: l.name, range: sumRange(mine), nightsForecast: mine.length, nightsWithoutHistory: mine.filter((f) => f.status !== "ok").length };
    })
    .sort((a, b) => b.range.p50 - a.range.p50);

  // This tax year: what's recorded, plus the forecast for the nights left in the year.
  const year = donor.taxYear;
  const inYear = records.filter((r) => r.date.startsWith(String(year)));
  const recorded = cents(inYear.reduce((s, r) => s + r.totals.deduction, 0));
  const rest = fc.filter((f) => f.date.startsWith(String(year)));
  const outlook = annualOutlook(
    { entityType: donor.entityType, taxYear: year, taxableIncome: donor.taxableIncome, marginalRate: donor.marginalRate, ytdDeductions: recorded, carryforwards: donor.carryforwards },
    rest,
  );
  const isC = donor.entityType === "c_corp";
  const federalRate = donor.federalRate ?? (isC ? 0.21 : donor.marginalRate);
  const californiaRate = isC ? (donor.californiaRate ?? 0.0884) : 0;
  // Forecasts are in deduction dollars; carry the records' basis-to-deduction ratio over to estimate basis.
  const dedAll = records.reduce((s, r) => s + r.totals.deduction, 0);
  const basisRatio = dedAll > 0 ? records.reduce((s, r) => s + r.totals.basis, 0) / dedAll : 0;
  const yearBasis = (recorded + outlook.projectedRemaining.p50) * basisRatio;
  const californiaDeduction = isC ? Math.min(yearBasis, donor.taxableIncome * 0.1) : 0;
  const federal = estimatedTaxSavings(outlook.cap.allowed, federalRate);
  const california = cents(californiaDeduction * californiaRate);

  const missing = per.reduce((s, l) => s + l.nightsWithoutHistory, 0);
  const notes = [...outlook.notes.filter((n) => !/restaurant-nights/.test(n))];
  if (missing > 0) notes.push(`${missing} restaurant-nights have too little history to forecast and are left out, not estimated.`);
  if (inYear.length && inYear.reduce((a, r) => (r.date < a ? r.date : a), inYear[0].date) > `${year}-01-01`) {
    notes.push(`Recorded ${year} donations start ${inYear.reduce((a, r) => (r.date < a ? r.date : a), inYear[0].date)}; anything donated earlier in the year isn't in the records, so the year's total is understated.`);
  }
  return {
    demo: history.demo,
    history: { ...history.period, days },
    horizon: { from: horizon[0], to: horizon[horizon.length - 1], days: horizon.length },
    total: sumRange(fc),
    locations: per,
    nightsWithoutHistory: missing,
    runRate: cents((records.reduce((s, r) => s + (r.date >= history.period.from && r.date <= history.period.to ? r.totals.deduction : 0), 0) * 365) / days),
    taxYear: {
      year,
      recorded,
      recordedFrom: inYear.length ? inYear.reduce((a, r) => (r.date < a ? r.date : a), inYear[0].date) : null,
      restOfYear: outlook.projectedRemaining,
      outlook,
      savings: { federal, california, total: cents(federal + california), federalRate, californiaRate, californiaDeduction: cents(californiaDeduction) },
    },
    notes,
  };
}
