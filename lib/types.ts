/**
 * Shared data model across tracks. Track A (surplus entry) creates SurplusEntry,
 * and Track B (matching) and Track C (dispatch) read it.
 */

export type FoodCategory =
  | "hot_prepared"
  | "cold_prepared"
  | "protein"
  | "dairy"
  | "produce"
  | "bakery"
  | "packaged";

export interface CategoryInfo {
  label: string;
  /** Must stay at or below 41°F or at or above 135°F (FDA Food Code TCS food). Drives vehicle choice. */
  tempControlled: boolean;
  /** Cooked in the kitchen. Blocked for donors with a recent inspection closure or conditional pass. */
  prepared: boolean;
  /** Color of the kitchen day-dot label used in the UI. */
  dot: string;
}

export const CATEGORIES: Record<FoodCategory, CategoryInfo> = {
  hot_prepared: { label: "Hot prepared", tempControlled: true, prepared: true, dot: "#C2412D" },
  cold_prepared: { label: "Cold prepared", tempControlled: true, prepared: true, dot: "#7A4FA3" },
  protein: { label: "Raw protein", tempControlled: true, prepared: false, dot: "#A8324F" },
  dairy: { label: "Dairy", tempControlled: true, prepared: false, dot: "#2C6DB3" },
  produce: { label: "Produce", tempControlled: false, prepared: false, dot: "#3E8A4F" },
  bakery: { label: "Bakery", tempControlled: false, prepared: false, dot: "#C98E12" },
  packaged: { label: "Packaged", tempControlled: false, prepared: false, dot: "#6B7378" },
};

export interface MenuItem {
  sku: string;
  name: string;
  category: FoodCategory;
  unit: string;
  unitPrice: number;
  unitCost: number;
  lbsPerUnit: number;
}

export interface SurplusItem {
  id: string;
  sku: string | null;
  name: string;
  category: FoodCategory;
  quantity: number;
  unit: string;
  pounds: number;
  /** FMV per unit (menu price). */
  unitFmv: number;
  /** Basis per unit (plate cost). Ignored when the entry uses the safe harbor. */
  unitBasis: number;
}

export interface SurplusEntry {
  id: string;
  locationId: string;
  /** ISO timestamp for when the food is ready for pickup. */
  readyAt: string;
  safeHarbor: boolean;
  items: SurplusItem[];
  createdAt: string;
}

export type SafetyStatus = "ok" | "caution" | "blocked" | "unknown";

export interface Restaurant {
  id: string;
  name: string;
  owner: string | null;
  address: string;
  zip: string | null;
  neighborhood: string | null;
  lat: number | null;
  lng: number | null;
  naics: string;
  segment: string;
  permitType: string | null;
  inspection: {
    lastDate: string;
    lastStatus: string;
    closuresLast12mo: number;
    conditionalLast12mo: number;
  } | null;
  safety: SafetyStatus;
  preparedFoodAllowed: boolean;
}
