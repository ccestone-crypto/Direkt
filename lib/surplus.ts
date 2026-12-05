/**
 * Turns a surplus entry into what the entry screen shows: the deduction per
 * item, the items held back for food safety, the running total, and room left
 * under the 15% cap.
 */
import {
  applyEntityCap,
  cents,
  estimatedTaxSavings,
  lineDeduction,
  type CapResult,
  type Carryforward,
  type EntityType,
  type LineResult,
} from "./deduction.ts";
import { CATEGORIES, type Restaurant, type SurplusItem } from "./types.ts";

export interface SummaryLine extends LineResult {
  itemId: string;
  category: SurplusItem["category"];
  pounds: number;
  /** Not donated, so it earns no deduction. */
  heldBack: boolean;
  heldBackReason: string | null;
}

export interface EntrySummary {
  lines: SummaryLine[];
  /** Deduction for the items that can be donated. */
  totalDeduction: number;
  totalPounds: number;
  heldBackPounds: number;
  taxSavings: number;
  /** Year to date plus tonight, run through the 15% cap. */
  cap: CapResult;
  /** How much more the group can deduct this year before reaching the cap. */
  capRoomLeft: number;
}

export interface TaxProfile {
  entityType: EntityType;
  taxYear: number;
  taxableIncome: number;
  marginalRate: number;
  ytdDeductions: number;
  carryforwards: Carryforward[];
}

/** Why prepared food from this location can't be routed, or null if it can. */
export function preparedFoodHold(location: Pick<Restaurant, "safety" | "inspection">): string | null {
  const insp = location.inspection;
  if (location.safety === "blocked") {
    return `Prepared food held back: health inspection closure in the last 12 months${insp ? ` (last inspected ${insp.lastDate})` : ""}.`;
  }
  if (location.safety === "caution") {
    return "Prepared food held back: conditional pass on a health inspection in the last 12 months.";
  }
  return null;
}

export function summarizeEntry(
  items: SurplusItem[],
  opts: { safeHarbor: boolean; location: Pick<Restaurant, "safety" | "inspection">; tax: TaxProfile },
): EntrySummary {
  const hold = preparedFoodHold(opts.location);
  const lines: SummaryLine[] = items.map((item) => {
    const line = lineDeduction(
      { name: item.name, quantity: item.quantity, unitBasis: item.unitBasis, unitFmv: item.unitFmv },
      { safeHarbor: opts.safeHarbor },
    );
    const heldBack = Boolean(hold) && CATEGORIES[item.category].prepared;
    return {
      ...line,
      itemId: item.id,
      category: item.category,
      pounds: item.pounds,
      heldBack,
      heldBackReason: heldBack ? hold : null,
    };
  });

  const donated = lines.filter((l) => !l.heldBack);
  const totalDeduction = cents(donated.reduce((s, l) => s + l.deduction, 0));
  const totalPounds = Math.round(lines.reduce((s, l) => s + l.pounds, 0) * 10) / 10;
  const heldBackPounds = Math.round(lines.filter((l) => l.heldBack).reduce((s, l) => s + l.pounds, 0) * 10) / 10;

  const { tax } = opts;
  const cap = applyEntityCap(tax.ytdDeductions + totalDeduction, tax.taxableIncome, {
    year: tax.taxYear,
    entityType: tax.entityType,
    carryforwards: tax.carryforwards,
  });

  return {
    lines,
    totalDeduction,
    totalPounds,
    heldBackPounds,
    taxSavings: estimatedTaxSavings(totalDeduction, tax.marginalRate),
    cap,
    capRoomLeft: cents(Math.max(0, cap.limit - cap.allowed)),
  };
}
