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
  };
  solver: { iterations: number; ms: number; seed: number };
}
