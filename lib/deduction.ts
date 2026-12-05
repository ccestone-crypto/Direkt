/**
 * Deduction engine (Track A, Step 1).
 *
 * Enhanced deduction for donated food inventory under IRC §170(e)(3)(C):
 *
 *   deduction = min( B + ½(FMV − B), 2B )        (never more than FMV)
 *
 *   B   = basis (the donor's cost)
 *   FMV = fair market value: the price the donor normally charges for the same
 *         item at or near the donation date, even if this batch couldn't be sold.
 *
 * Donors that don't use inventory accounting (most restaurants) may elect the
 * safe harbor B = 25% of FMV, so the deduction works out to 50% of FMV.
 *
 * The total for the year is capped at 15% of taxable income (C corps) or 15%
 * of net income from the donating business (all other entities). The excess
 * carries forward 5 years. Current-year gifts are used before carryovers, and
 * the oldest carryovers are used first.
 *
 * Sources: 26 U.S.C. §170(e)(3); 26 C.F.R. §1.170A-4A; OBBBA (P.L. 119-21) for
 * the 2026 floors. This is an estimate, not tax advice. See DEDUCTION_DISCLAIMER.
 */

export const ENHANCED_CAP_RATE = 0.15;
export const SAFE_HARBOR_BASIS_RATE = 0.25;
export const CARRYFORWARD_YEARS = 5;
/** OBBBA: corporate charitable deductions count only above 1% of taxable income (2026+). */
export const CORPORATE_FLOOR_RATE = 0.01;
export const CORPORATE_FLOOR_FIRST_YEAR = 2026;

export const DEDUCTION_DISCLAIMER =
  "Estimate only, not tax advice. Starting in 2026, the One Big Beautiful Bill Act " +
  "(P.L. 119-21) added a 1% of taxable income floor on corporate charitable deductions " +
  "and a 0.5% of AGI floor for individuals who itemize. How these floors apply to " +
  "enhanced food-inventory deductions under §170(e)(3) is still being clarified, so " +
  "these figures leave the floors out. " +
  "Confirm with a CPA before filing.";

export type EntityType = "c_corp" | "s_corp" | "partnership" | "sole_prop";

/** Round to cents so the displayed totals match the sum of the displayed lines. */
export const cents = (n: number): number => Math.round(n * 100) / 100;

function assertAmount(name: string, n: number): void {
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`${name} must be a non-negative number, got ${n}`);
  }
}

/** Safe-harbor basis: 25% of FMV, for donors without inventory accounting. */
export function safeHarborBasis(fmv: number): number {
  assertAmount("fmv", fmv);
  return fmv * SAFE_HARBOR_BASIS_RATE;
}

/**
 * Enhanced deduction for one unit: min(B + ½(FMV − B), 2B), never above FMV.
 * If FMV ≤ basis there is no appreciation to share, so the deduction is FMV.
 */
export function itemDeduction(basis: number, fmv: number): number {
  assertAmount("basis", basis);
  assertAmount("fmv", fmv);
  if (fmv <= basis) return fmv;
  return Math.min(basis + 0.5 * (fmv - basis), 2 * basis);
}

export interface DonatedItem {
  name: string;
  quantity: number;
  /** Unit cost. Ignored when the safe harbor is on, and required when it is off. */
  unitBasis?: number;
  /** Unit retail price at the time of donation. */
  unitFmv: number;
  category?: string;
  pounds?: number;
}

export interface LineOptions {
  /** Use B = 25% of FMV instead of the item's recorded cost. */
  safeHarbor?: boolean;
}

export interface LineResult {
  name: string;
  quantity: number;
  unitBasis: number;
  unitFmv: number;
  unitDeduction: number;
  /** quantity × unitDeduction */
  deduction: number;
  /** Total basis. It comes out of cost of goods sold so the cost isn't deducted twice (§1.170A-4A(c)(3)). */
  cogsAdjustment: number;
  /** Deduction minus basis. The C-corp statement for Form 8283 reports this figure. */
  excessOverBasis: number;
  basisMethod: "actual" | "safe_harbor";
}

/** Deduction for one line of a donation (quantity × unit values). */
export function lineDeduction(item: DonatedItem, opts: LineOptions = {}): LineResult {
  assertAmount("quantity", item.quantity);
  const safeHarbor = opts.safeHarbor ?? false;
  if (!safeHarbor && item.unitBasis === undefined) {
    throw new Error(`"${item.name}" has no unit cost. Enter one or use the 25% safe harbor.`);
  }
  const unitBasis = safeHarbor ? safeHarborBasis(item.unitFmv) : item.unitBasis!;
  const unitDeduction = itemDeduction(unitBasis, item.unitFmv);
  const deduction = cents(unitDeduction * item.quantity);
  const cogsAdjustment = cents(unitBasis * item.quantity);
  return {
    name: item.name,
    quantity: item.quantity,
    unitBasis: cents(unitBasis),
    unitFmv: cents(item.unitFmv),
    unitDeduction: cents(unitDeduction),
    deduction,
    cogsAdjustment,
    excessOverBasis: cents(deduction - cogsAdjustment),
    basisMethod: safeHarbor ? "safe_harbor" : "actual",
  };
}

export interface DonationResult {
  lines: LineResult[];
  totalDeduction: number;
  totalCogsAdjustment: number;
  totalFmv: number;
}

/** Deduction for a whole donation. This is what the surplus entry screen shows as the running total. */
export function donationDeduction(items: DonatedItem[], opts: LineOptions = {}): DonationResult {
  const lines = items.map((i) => lineDeduction(i, opts));
  const sum = (f: (l: LineResult) => number) => cents(lines.reduce((s, l) => s + f(l), 0));
  return {
    lines,
    totalDeduction: sum((l) => l.deduction),
    totalCogsAdjustment: sum((l) => l.cogsAdjustment),
    totalFmv: sum((l) => l.unitFmv * l.quantity),
  };
}

export interface Carryforward {
  /** Tax year in which the excess contribution was made. */
  year: number;
  amount: number;
}

export interface CapOptions {
  /** Tax year being computed. Needed to expire carryovers and to apply the 2026 floor. Defaults to 2026. */
  year?: number;
  /** Unused excess from earlier years. */
  carryforwards?: Carryforward[];
  entityType?: EntityType;
  /**
   * Turn on the 1% corporate floor (C corps, 2026+). Off by default because how it
   * applies to §170(e)(3) is unsettled. When on, the first 1% of taxable income in
   * contributions isn't deductible.
   */
  estimateCorporateFloor?: boolean;
}

export interface CapResult {
  /** 15% of taxable income (or of business net income for entities other than C corps). */
  limit: number;
  /** Total deductible this year: current-year amount plus carryovers used. */
  allowed: number;
  allowedFromCurrent: number;
  allowedFromCarryforward: number;
  /** Current-year excess that carries forward. */
  carryforward: number;
  /** Every carryover still open after this year, oldest first, including this year's new excess. */
  carryforwards: Carryforward[];
  /** Carryovers that reached their 5-year limit without being used. */
  expired: Carryforward[];
  /** Amount disallowed by the 1% floor estimate (0 unless the estimate is on). */
  floorReduction: number;
}

/**
 * Apply the 15% cap at the entity level and return any carryforward.
 *
 * Use taxable income for a C corp. For other entities, pass net income from
 * the business that made the donation.
 */
export function applyEntityCap(
  total: number,
  taxableIncome: number,
  opts: CapOptions = {},
): CapResult {
  assertAmount("total", total);
  if (!Number.isFinite(taxableIncome)) throw new RangeError("taxableIncome must be a number");
  const year = opts.year ?? CORPORATE_FLOOR_FIRST_YEAR;
  const income = Math.max(0, taxableIncome);

  // 1% corporate floor estimate: remove it from this year's gifts before applying the cap.
  let floorReduction = 0;
  let current = total;
  if (
    opts.estimateCorporateFloor &&
    (opts.entityType ?? "c_corp") === "c_corp" &&
    year >= CORPORATE_FLOOR_FIRST_YEAR
  ) {
    floorReduction = Math.min(current, income * CORPORATE_FLOOR_RATE);
    current -= floorReduction;
  }

  const limit = income * ENHANCED_CAP_RATE;

  // Keep carryovers made within the last 5 years; anything older has expired.
  const prior = [...(opts.carryforwards ?? [])]
    .filter((c) => c.amount > 0 && c.year < year)
    .sort((a, b) => a.year - b.year);
  const expired = prior.filter((c) => year - c.year > CARRYFORWARD_YEARS);
  const live = prior.filter((c) => year - c.year <= CARRYFORWARD_YEARS);

  // Use this year's gifts first.
  const allowedFromCurrent = Math.min(current, limit);
  let room = limit - allowedFromCurrent;

  // Then use carryovers, oldest first.
  let allowedFromCarryforward = 0;
  const remaining: Carryforward[] = [];
  for (const c of live) {
    const used = Math.min(c.amount, room);
    room -= used;
    allowedFromCarryforward += used;
    if (c.amount - used > 0) remaining.push({ year: c.year, amount: cents(c.amount - used) });
  }

  const carryforward = cents(current - allowedFromCurrent);
  if (carryforward > 0) remaining.push({ year, amount: carryforward });

  return {
    limit: cents(limit),
    allowed: cents(allowedFromCurrent + allowedFromCarryforward),
    allowedFromCurrent: cents(allowedFromCurrent),
    allowedFromCarryforward: cents(allowedFromCarryforward),
    carryforward,
    carryforwards: remaining,
    expired: expired.map((c) => ({ year: c.year, amount: cents(c.amount) })),
    floorReduction: cents(floorReduction),
  };
}

/**
 * Estimated tax savings: deduction × marginal rate. A deduction lowers taxable
 * income; it isn't a cash rebate. The matching engine (Track B) uses this for
 * its score.
 */
export function estimatedTaxSavings(deduction: number, marginalRate: number): number {
  assertAmount("deduction", deduction);
  if (!(marginalRate >= 0 && marginalRate <= 1)) {
    throw new RangeError(`marginalRate must be between 0 and 1, got ${marginalRate}`);
  }
  return cents(deduction * marginalRate);
}
