/**
 * Shared data model across tracks. Track A (surplus entry) creates SurplusEntry,
 * and Track B (matching) and Track C (dispatch) read it.
 */

export type FoodCategory =
  | "hot_prepared"
  | "cold_prepared"
  | "protein"
  | "dairy"
  | "frozen"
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
  frozen: { label: "Frozen", tempControlled: true, prepared: false, dot: "#5BA4C4" },
  produce: { label: "Produce", tempControlled: false, prepared: false, dot: "#3E8A4F" },
  bakery: { label: "Bakery", tempControlled: false, prepared: false, dot: "#C98E12" },
  packaged: { label: "Packaged", tempControlled: false, prepared: false, dot: "#6B7378" },
};

/** Which kind of donor sells the item: restaurant menus and grocery shelves list different items. */
export type Channel = "restaurant" | "grocery";

/** Donor segments from the DataSF business registry (scripts/fetch-restaurants.ts). */
export const GROCERY_SEGMENTS = ["grocery", "specialty_market", "food_wholesaler"];

export function channelOf(segment: string): Channel {
  return GROCERY_SEGMENTS.includes(segment) ? "grocery" : "restaurant";
}

export interface MenuItem {
  sku: string;
  channel: Channel;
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
  /** FMV per unit (the menu or shelf price). */
  unitFmv: number;
  /** Basis per unit (plate cost or wholesale cost). Ignored when the entry uses the safe harbor. */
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

/** A donor location: a restaurant, caterer, grocery store or wholesaler from DataSF. */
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

export type DayKey = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";

/** A receiver's rules, stored as structured fields so the matching filters can use them. */
export interface Receiver {
  id: string;
  name: string;
  /**
   * "carrier" is a food rescue service such as ExtraFood: it collects at the donor and places
   * the food with its own partner agencies, so Direkt hands the batch over instead of routing it.
   */
  type: "meal_program" | "shelter" | "food_bank" | "pantry" | "carrier";
  address: string;
  lat: number;
  lng: number;
  accepts: FoodCategory[];
  coldStorage: boolean;
  freezer: boolean;
  /** Has its own van and can collect. */
  ownVan: boolean;
  /** Won't take batches smaller than this. */
  minLbs?: number;
  /** Collects for free at or above this weight (e.g. the food bank over 300 lb). Needs ownVan. */
  freePickupMinLbs?: number;
  /** Carriers: what the service charges per pickup. */
  handoffFee?: number;
  /** Carriers: how long after booking a driver can be at the donor. */
  handoffLeadMinutes?: number;
  /** Receiving windows in SF local time, "HH:MM". */
  hours: Partial<Record<DayKey, [string, string][]>>;
  capacityLbsTonight: number;
  /** Dollar-equivalent bonus for higher-need receivers (0 to 3). */
  needPriority: number;
  /** Categories the receiver is short on; batches in these get an extra bonus. */
  needs: FoodCategory[];
  /** Share of past pickups completed as planned (0 to 1). */
  reliability: number;
  notes?: string;
}

// ---------------------------------------------------------------------------
// Shared routing types. Times are "HH:MM" in local SF time; hours may exceed 23
// for windows that run past midnight (e.g. "24:30" = 12:30am the next day).

export type Temp = "ambient" | "hot" | "cold";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Site extends LatLng {
  id: string;
  name: string;
  address: string;
  kind: "supplier" | "receiver" | "depot";
  contact?: string;
  instructions?: string; // e.g. "Loading dock on Mason St, ring kitchen bell"
}

export interface TimeWindow {
  start: string;
  end: string;
}

/** One surplus batch that must move from a supplier to an already-matched receiver. */
export interface Job {
  id: string;
  batchId: string;
  description: string;
  pickupSiteId: string;
  dropoffSiteId: string;
  lbs: number;
  temp: Temp;
  pickupWindow: TimeWindow; // when the kitchen can hand it over
  dropoffWindow: TimeWindow; // when the receiver can accept it
  maxRideMinutes?: number; // max time in the vehicle (food safety)
  cuFt?: number; // volume, for trunk-space limits (omit to skip the volume check)
  vehicleIds?: string[]; // only these vehicles may carry it (e.g. already committed to a driver's trip)
  pickupServiceMinutes?: number; // overrides the plan default (0 for food already on board)
  dropoffServiceMinutes?: number;
  priority?: number; // weights the penalty for leaving it unrouted (default 1)
}

export type VehicleType = "gig_car" | "volunteer_car" | "reefer_van" | "receiver_van" | "cargo_bike";

export interface Vehicle {
  id: string;
  label: string;
  type: VehicleType;
  carrier: string; // who you hand the manifest to
  start: LatLng & { label: string };
  shift: TimeWindow;
  capacityLbs: number;
  capacityCuFt?: number; // trunk / cargo volume
  canCarry: { hot: boolean; cold: boolean };
  tempCapacityLbs?: { hot?: number; cold?: number }; // e.g. cooler / hot-bag limits; omit = no extra limit
  maxStops?: number; // keep offers short enough that drivers accept them
  costPerMile: number;
  costPerHour: number;
  fixedCost: number; // dispatch fee if the vehicle is used at all
  allowedDropoffSiteIds?: string[]; // e.g. a receiver's own van only delivers home
}

export interface RoutingInput {
  sites: Site[];
  vehicles: Vehicle[];
  jobs: Job[];
}

/** Travel matrix between coordinates (same order as `coords`). */
export interface Matrix {
  coords: LatLng[];
  minutes: number[][];
  miles: number[][];
  source: "osrm" | "haversine" | "cached";
  traffic?: TrafficSlices; // time-dependent travel times; when present the solver uses these instead of `minutes`
}

/** Traffic-aware travel minutes sampled at departures startMin, startMin+stepMin, … (minutes after local midnight). */
export interface TrafficSlices {
  provider: "google" | "tomtom";
  startMin: number;
  stepMin: number;
  minutes: number[][][]; // [slice][from][to], same order as Matrix.coords
  fetchedAt: string; // ISO time the provider was asked
}

export interface PlannedStop {
  seq: number;
  type: "pickup" | "dropoff";
  jobId: string;
  batchId: string;
  description: string;
  siteId: string;
  siteName: string;
  address: string;
  lat: number;
  lng: number;
  instructions?: string;
  window: TimeWindow;
  arrive: string;
  serviceStart: string;
  depart: string;
  arriveMin: number;
  serviceStartMin: number;
  departMin: number;
  waitMinutes: number;
  lbs: number;
  temp: Temp;
  loadAfterLbs: number;
  /** Same address as the previous stop: handled on the same visit, no extra arrival. */
  sameVisit: boolean;
}

export interface LineString {
  type: "LineString";
  coordinates: [number, number][]; // [lng, lat]
}

export interface PlannedRoute {
  vehicleId: string;
  vehicleLabel: string;
  vehicleType: VehicleType;
  carrier: string;
  color: string;
  start: { label: string; lat: number; lng: number; departAt: string };
  stops: PlannedStop[];
  endAt: string;
  totalMiles: number;
  totalMinutes: number;
  costUsd: number;
  peakLoadLbs: number;
  /** Distinct addresses visited (batches at one address count once). */
  physicalStops: number;
  capacityLbs: number;
  capacityCuFt?: number;
  geometry?: LineString;
  geometrySource?: "osrm" | "straight-line";
}

export interface UnassignedJob {
  jobId: string;
  batchId: string;
  description: string;
  pickupSiteId: string;
  dropoffSiteId: string;
  lbs: number;
  temp: Temp;
  reason: string;
}

export interface RoutePlan {
  generatedAt: string;
  matrixSource: Matrix["source"];
  /** Live/predicted traffic used for travel times, or null if times are free-flow × trafficFactor. */
  traffic: { provider: TrafficSlices["provider"]; fetchedAt: string; samples: number; stepMin: number } | null;
  trafficError?: string; // why traffic was requested but not used (key missing, provider error)
  routes: PlannedRoute[];
  unassigned: UnassignedJob[];
  totals: {
    jobs: number;
    jobsRouted: number;
    lbsRouted: number;
    miles: number;
    vehicleMinutes: number;
    costUsd: number;
    vehiclesUsed: number;
    physicalStops: number;
  };
  solver: { iterations: number; ms: number; seed: number };
}
