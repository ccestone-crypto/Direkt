// Gig-driver dispatch: independent drivers earn money moving surplus food from
// restaurants to food programs, sized to their trunk.
//
// The loop works like a delivery app's:
//   1. Drivers go online with their trunk space, max load, equipment and hours.
//   2. dispatch() plans routes over online drivers (+ any fleet partners) and
//      turns each route into an Offer with upfront, guaranteed pay.
//   3. A driver accepts or declines; declines and expiries re-dispatch only the
//      affected batches to drivers who are still free.
//   4. On the trip the driver confirms each stop: weight + temperature at pickup,
//      receiver's name at drop-off. That evidence feeds the donation record.
//
// All functions are pure state-in/state-out so a Base44 backend function can
// call them and store the results in Base44 entities.

import type { Job, LatLng, PlannedRoute, PlannedStop, RoutingInput, Site, Temp, TimeWindow, UnassignedJob, Vehicle } from "./types.ts";
import type { RoutingOptions } from "./routing.ts";
import { planRoutes } from "./routing.ts";

// ---------- types ----------

export interface Driver {
  id: string;
  name: string;
  home: LatLng & { label: string }; // where they start when they go online
  availability: TimeWindow; // tonight's online window
  vehicle: { description: string; trunkCuFt: number; maxLbs: number };
  equipment: {
    insulatedBags: boolean;
    cooler: boolean; // insulated cooler with ice packs
    refrigerated: boolean; // powered fridge / reefer unit
    hotBagLbs?: number; // how much hot food the bags hold (default 40)
    coolerLbs?: number; // how much cold food the coolers hold (default 50)
  };
  rating?: number; // 0–5, from receivers and restaurants
  /** "volunteer": unpaid (e.g. students logging service hours); hours go to lib/volunteer.ts. Default "paid". */
  kind?: "paid" | "volunteer";
  volunteer?: { school?: string; studentId?: string; email?: string };
  completedTrips?: number;
}

/**
 * What a driver is paid per trip. These defaults are placeholders for the demo:
 * set them from your pricing, and set the minimums to California's current
 * Prop 22 floors (engaged-time hourly and per-mile) before paying real drivers.
 */
export interface PayRates {
  basePerTrip: number;
  perStop: number;
  perMile: number;
  perMinute: number;
  perLb: number; // bigger trunk → more food → more pay
  minimumPerTrip: number;
  minimumEngagedHourly?: number; // Prop 22: hourly floor for engaged time
  minimumPerEngagedMile?: number; // Prop 22: per-mile floor
  platformFeePct: number; // added on top of driver pay for the supplier's fee
  maxStopsPerOffer: number; // long multi-stop chains get declined; keep offers short
}

export const DEFAULT_PAY_RATES: PayRates = {
  basePerTrip: 3,
  perStop: 1,
  perMile: 0.75,
  perMinute: 0.2,
  perLb: 0.02,
  minimumPerTrip: 8,
  platformFeePct: 0.15,
  maxStopsPerOffer: 6,
};

export const DEFAULT_HOT_BAG_LBS = 40;
/** Routing weight only (nobody is charged): keeps volunteer routes compact. */
export const VOLUNTEER_ROUTING_COST_PER_MILE = 0.1;
export const DEFAULT_COOLER_LBS = 50;

export interface PayBreakdown {
  base: number;
  stops: number;
  distance: number;
  time: number;
  weight: number;
  minimumTopUp: number;
  total: number;
  miles: number;
  minutes: number;
  lbs: number;
  estHourly: number;
}

export type OfferStatus = "offered" | "accepted" | "declined" | "expired";

export interface Offer {
  id: string;
  driverId: string | null; // null for fleet partners (reefer couriers)
  vehicleId: string;
  route: PlannedRoute;
  jobIds: string[];
  pay: PayBreakdown | null; // null for fleet partners (they bill the supplier) and volunteers
  volunteer: boolean; // unpaid volunteer trip: shows estimated service hours instead of pay
  estHours: number; // planned engaged time, for volunteer-hour expectations
  supplierFee: number; // what the restaurant is charged for this trip
  status: OfferStatus;
  offeredAt: string;
  expiresAt: string;
  respondedAt?: string;
}

export interface DispatchState {
  serviceDate: string;
  sites: Site[];
  jobs: Job[];
  drivers: Driver[];
  fleet: Vehicle[];
  rates: PayRates;
  offers: Offer[];
  excludedDriverIds: string[]; // declined or let an offer expire this round
  unassigned: UnassignedJob[];
}

export interface StopProgress extends PlannedStop {
  status: "pending" | "done";
  completedAt?: string;
  actualLbs?: number;
  tempF?: number;
  photoUrl?: string;
  signedBy?: string; // receiver staff name (written acknowledgment)
  flags: string[];
}

export interface Trip {
  id: string;
  offerId: string;
  driverId: string | null;
  vehicleId: string;
  status: "active" | "completed";
  stops: StopProgress[];
  pay: PayBreakdown | null;
  volunteer: boolean;
  startedAt: string;
  completedAt?: string;
}

export interface StopEvidence {
  actualLbs?: number;
  tempF?: number;
  photoUrl?: string;
  signedBy?: string;
}

// ---------- driver → vehicle ----------

export function driverCanCarry(d: Driver): { hot: boolean; cold: boolean } {
  return {
    hot: d.equipment.insulatedBags || d.equipment.refrigerated,
    cold: d.equipment.cooler || d.equipment.refrigerated,
  };
}

export function driverToVehicle(d: Driver, rates: PayRates, reliabilityWeight = 0.5): Vehicle {
  // Optimize on what we'd actually pay, with a small nudge toward reliable drivers.
  const reliabilityNudge = d.rating == null ? 0 : Math.max(0, 5 - d.rating) * reliabilityWeight;
  return {
    id: d.id,
    label: `${d.name} · ${d.vehicle.description}`,
    type: "gig_car",
    carrier: d.kind === "volunteer" ? "Direkt volunteers" : "Direkt drivers",
    start: d.home,
    shift: d.availability,
    capacityLbs: d.vehicle.maxLbs,
    capacityCuFt: d.vehicle.trunkCuFt,
    canCarry: driverCanCarry(d),
    tempCapacityLbs: {
      // A powered fridge is limited only by the trunk; bags and coolers by their own size.
      hot: d.equipment.refrigerated ? undefined : d.equipment.insulatedBags ? (d.equipment.hotBagLbs ?? DEFAULT_HOT_BAG_LBS) : 0,
      cold: d.equipment.refrigerated ? undefined : d.equipment.cooler ? (d.equipment.coolerLbs ?? DEFAULT_COOLER_LBS) : 0,
    },
    maxStops: rates.maxStopsPerOffer,
    // Volunteers cost nothing to dispatch; a small per-mile weight still keeps their routes short.
    costPerMile: d.kind === "volunteer" ? VOLUNTEER_ROUTING_COST_PER_MILE : rates.perMile,
    costPerHour: d.kind === "volunteer" ? 0 : rates.perMinute * 60,
    fixedCost: (d.kind === "volunteer" ? 0 : rates.basePerTrip) + reliabilityNudge,
  };
}

// ---------- pay ----------

export function quotePay(route: PlannedRoute, rates: PayRates): PayBreakdown {
  const miles = route.totalMiles;
  const minutes = route.totalMinutes;
  const lbs = route.stops.filter((s) => s.type === "pickup").reduce((a, s) => a + s.lbs, 0);
  const base = rates.basePerTrip;
  const stops = rates.perStop * route.stops.length;
  const distance = rates.perMile * miles;
  const time = rates.perMinute * minutes;
  const weight = rates.perLb * lbs;
  const subtotal = base + stops + distance + time + weight;
  const floor = Math.max(
    rates.minimumPerTrip,
    (rates.minimumEngagedHourly ?? 0) * (minutes / 60) + (rates.minimumPerEngagedMile ?? 0) * miles,
  );
  const minimumTopUp = Math.max(0, floor - subtotal);
  const total = round2(subtotal + minimumTopUp);
  return {
    base: round2(base),
    stops: round2(stops),
    distance: round2(distance),
    time: round2(time),
    weight: round2(weight),
    minimumTopUp: round2(minimumTopUp),
    total,
    miles,
    minutes,
    lbs,
    estHourly: minutes > 0 ? round2(total / (minutes / 60)) : total,
  };
}

// ---------- dispatch ----------

export interface DispatchOptions extends RoutingOptions {
  now?: string; // ISO time; defaults to the current time
  offerTtlSeconds?: number; // how long a driver has to accept (default 90)
  reliabilityWeight?: number;
}

export function newDispatchState(args: {
  serviceDate: string;
  input: RoutingInput; // from buildRoutingInput(); its vehicles are fleet partners
  drivers: Driver[];
  rates?: PayRates;
}): DispatchState {
  return {
    serviceDate: args.serviceDate,
    sites: args.input.sites,
    jobs: args.input.jobs,
    drivers: args.drivers,
    fleet: args.input.vehicles,
    rates: args.rates ?? DEFAULT_PAY_RATES,
    offers: [],
    excludedDriverIds: [],
    unassigned: [],
  };
}

/** Plans every batch not already held by a live offer and creates offers for the free drivers. */
export async function dispatch(state: DispatchState, opts: DispatchOptions = {}): Promise<DispatchState> {
  const now = opts.now ?? new Date().toISOString();
  const ttl = opts.offerTtlSeconds ?? 90;
  const live = state.offers.filter((o) => o.status === "offered" || o.status === "accepted");
  const heldJobs = new Set(live.flatMap((o) => o.jobIds));
  const busyVehicles = new Set(live.map((o) => o.vehicleId));
  const excluded = new Set(state.excludedDriverIds);

  const jobs = state.jobs.filter((j) => !heldJobs.has(j.id));
  if (jobs.length === 0) return { ...state, unassigned: [] };

  const driverVehicles = state.drivers
    .filter((d) => !excluded.has(d.id) && !busyVehicles.has(d.id))
    .map((d) => driverToVehicle(d, state.rates, opts.reliabilityWeight));
  const fleet = state.fleet.filter((v) => !busyVehicles.has(v.id));
  const vehicles = [...driverVehicles, ...fleet];

  const usedSites = new Set(jobs.flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  const input: RoutingInput = { sites: state.sites.filter((s) => usedSites.has(s.id)), vehicles, jobs };
  const { now: _n, offerTtlSeconds: _t, reliabilityWeight: _r, ...routingOpts } = opts;
  const plan = vehicles.length
    ? await planRoutes(input, routingOpts)
    : { routes: [], unassigned: jobs.map((j) => unassignedFromJob(j, "No drivers online")) };

  const driverIds = new Set(state.drivers.map((d) => d.id));
  const volunteerIds = new Set(state.drivers.filter((d) => d.kind === "volunteer").map((d) => d.id));
  const expiresAt = new Date(Date.parse(now) + ttl * 1000).toISOString();
  const offers: Offer[] = plan.routes.map((route) => {
    const isDriver = driverIds.has(route.vehicleId);
    const isVolunteer = volunteerIds.has(route.vehicleId);
    const pay = isDriver && !isVolunteer ? quotePay(route, state.rates) : null;
    const cost = isVolunteer ? 0 : pay ? pay.total : route.costUsd;
    return {
      id: `offer-${route.vehicleId}-${Date.parse(now).toString(36)}`,
      driverId: isDriver ? route.vehicleId : null,
      vehicleId: route.vehicleId,
      route,
      jobIds: [...new Set(route.stops.map((s) => s.jobId))],
      pay,
      supplierFee: round2(cost * (1 + state.rates.platformFeePct)),
      volunteer: isVolunteer,
      estHours: Math.round((route.totalMinutes / 60) * 100) / 100,
      status: "offered",
      offeredAt: now,
      expiresAt,
    };
  });

  return { ...state, offers: [...state.offers, ...offers], unassigned: plan.unassigned };
}

/** Accept or decline. A decline frees the batches; call dispatch() again to re-offer them. */
export function respondToOffer(state: DispatchState, offerId: string, response: "accept" | "decline", now = new Date().toISOString()): DispatchState {
  const offer = state.offers.find((o) => o.id === offerId);
  if (!offer) throw new Error(`Unknown offer ${offerId}`);
  if (offer.status !== "offered") throw new Error(`Offer ${offerId} is already ${offer.status}`);
  if (Date.parse(now) > Date.parse(offer.expiresAt)) throw new Error(`Offer ${offerId} has expired`);
  const status: OfferStatus = response === "accept" ? "accepted" : "declined";
  return {
    ...state,
    offers: state.offers.map((o) => (o.id === offerId ? { ...o, status, respondedAt: now } : o)),
    excludedDriverIds:
      status === "declined" && offer.driverId ? [...state.excludedDriverIds, offer.driverId] : state.excludedDriverIds,
  };
}

/** Marks overdue offers expired. Returns whether anything changed (then call dispatch()). */
export function expireOffers(state: DispatchState, now = new Date().toISOString()): { state: DispatchState; changed: boolean } {
  const t = Date.parse(now);
  const expired = state.offers.filter((o) => o.status === "offered" && Date.parse(o.expiresAt) < t);
  if (!expired.length) return { state, changed: false };
  const ids = new Set(expired.map((o) => o.id));
  return {
    state: {
      ...state,
      offers: state.offers.map((o) => (ids.has(o.id) ? { ...o, status: "expired" } : o)),
      excludedDriverIds: [...state.excludedDriverIds, ...expired.flatMap((o) => (o.driverId ? [o.driverId] : []))],
    },
    changed: true,
  };
}

/** Offers waiting on a given driver (what their app shows). */
export function offersForDriver(state: DispatchState, driverId: string): Offer[] {
  return state.offers.filter((o) => o.driverId === driverId && o.status === "offered");
}

// ---------- trips ----------

export function startTrip(offer: Offer, now = new Date().toISOString()): Trip {
  if (offer.status !== "accepted") throw new Error("Only accepted offers can start a trip");
  return {
    id: `trip-${offer.id}`,
    offerId: offer.id,
    driverId: offer.driverId,
    vehicleId: offer.vehicleId,
    status: "active",
    stops: offer.route.stops.map((s) => ({ ...s, status: "pending", flags: [] })),
    pay: offer.pay,
    volunteer: offer.volunteer,
    startedAt: now,
  };
}

export const SAFE_TEMP_F = { coldMax: 41, hotMin: 135 }; // FDA Food Code holding temperatures

/**
 * Confirms the next stop. Pickups need the weighed lbs (and a temperature for
 * hot/cold food); drop-offs need the name of the receiver's staff member.
 * Safety problems come back as flags for the app to act on, not silent passes.
 */
export function confirmStop(trip: Trip, seq: number, ev: StopEvidence, now = new Date().toISOString()): Trip {
  if (trip.status !== "active") throw new Error("Trip is not active");
  const idx = trip.stops.findIndex((s) => s.seq === seq);
  if (idx < 0) throw new Error(`No stop ${seq}`);
  const next = trip.stops.findIndex((s) => s.status === "pending");
  if (idx !== next) throw new Error(`Complete stop ${trip.stops[next]?.seq} first`);
  const stop = trip.stops[idx];
  const flags: string[] = [];

  if (stop.type === "pickup") {
    if (!(typeof ev.actualLbs === "number" && ev.actualLbs > 0)) throw new Error("Enter the weighed amount (lbs) at pickup");
    if (stop.temp !== "ambient" && typeof ev.tempF !== "number") throw new Error(`Record the food temperature for ${stop.temp} food`);
    const tempFlag = checkTemp(stop.temp, ev.tempF);
    if (tempFlag) flags.push(tempFlag);
    if (Math.abs(ev.actualLbs - stop.lbs) / stop.lbs > 0.25) {
      flags.push(`Weight ${ev.actualLbs} lbs differs from the planned ${stop.lbs} lbs by more than 25%`);
    }
  } else {
    if (!ev.signedBy?.trim()) throw new Error("Enter the name of the person who received the food");
    const pickup = trip.stops.find((s) => s.type === "pickup" && s.jobId === stop.jobId);
    if (pickup?.flags.some((f) => f.startsWith("Unsafe"))) flags.push("Picked up outside safe temperature; receiver should inspect before accepting");
    const tempFlag = checkTemp(stop.temp, ev.tempF);
    if (tempFlag) flags.push(tempFlag);
  }

  const stops = trip.stops.map((s, i) => (i === idx ? { ...s, ...ev, status: "done" as const, completedAt: now, flags } : s));
  const done = stops.every((s) => s.status === "done");
  return { ...trip, stops, status: done ? "completed" : "active", completedAt: done ? now : undefined };
}

function checkTemp(temp: Temp, tempF?: number): string | null {
  if (typeof tempF !== "number") return null;
  if (temp === "cold" && tempF > SAFE_TEMP_F.coldMax) return `Unsafe: cold food at ${tempF}°F (must be ≤${SAFE_TEMP_F.coldMax}°F)`;
  if (temp === "hot" && tempF < SAFE_TEMP_F.hotMin) return `Unsafe: hot food at ${tempF}°F (must be ≥${SAFE_TEMP_F.hotMin}°F)`;
  return null;
}

/** Per-batch evidence for the donation record / SB 1383 log (Track A's ledger). */
export function donationEvidence(trip: Trip) {
  const jobIds = [...new Set(trip.stops.map((s) => s.jobId))];
  return jobIds.map((jobId) => {
    const p = trip.stops.find((s) => s.jobId === jobId && s.type === "pickup")!;
    const d = trip.stops.find((s) => s.jobId === jobId && s.type === "dropoff")!;
    return {
      batchId: p.batchId,
      donorSiteId: p.siteId,
      receiverSiteId: d.siteId,
      actualLbs: p.actualLbs ?? null,
      pickupTempF: p.tempF ?? null,
      dropoffTempF: d.tempF ?? null,
      pickedUpAt: p.completedAt ?? null,
      deliveredAt: d.completedAt ?? null,
      receivedBy: d.signedBy ?? null,
      photos: [p.photoUrl, d.photoUrl].filter(Boolean) as string[],
      flags: [...p.flags, ...d.flags],
      complete: p.status === "done" && d.status === "done",
    };
  });
}

export function earningsSummary(trips: Trip[], driverId: string) {
  const mine = trips.filter((t) => t.driverId === driverId && t.status === "completed" && t.pay);
  const total = mine.reduce((a, t) => a + t.pay!.total, 0);
  const minutes = mine.reduce((a, t) => a + t.pay!.minutes, 0);
  return {
    trips: mine.length,
    totalUsd: round2(total),
    lbsDelivered: mine.reduce((a, t) => a + t.stops.filter((s) => s.type === "pickup").reduce((x, s) => x + (s.actualLbs ?? s.lbs), 0), 0),
    miles: Math.round(mine.reduce((a, t) => a + t.pay!.miles, 0) * 10) / 10,
    activeMinutes: minutes,
    estHourly: minutes ? round2(total / (minutes / 60)) : 0,
  };
}

/** Deep link that opens turn-by-turn directions in Google Maps (works on iOS and Android). */
export function navigationUrl(stop: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lng}&travelmode=driving`;
}

function unassignedFromJob(j: Job, reason: string): UnassignedJob {
  return { jobId: j.id, batchId: j.batchId, description: j.description, pickupSiteId: j.pickupSiteId, dropoffSiteId: j.dropoffSiteId, lbs: j.lbs, temp: j.temp, reason };
}

const round2 = (x: number) => Math.round(x * 100) / 100;
