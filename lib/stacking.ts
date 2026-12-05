// Order stacking: add new batches to a trip that's already underway, the way
// delivery apps add a second order "on your way". The driver's remaining stops are
// re-planned together with nearby unassigned batches, starting from where they are
// now. Food already on board must still reach its receiver, and pickups they've
// committed to stay theirs. A new batch is offered only if the combined route still
// meets every window, capacity and food-safety limit.

import type { Driver, DispatchState, Offer, PayBreakdown, Trip } from "./drivers.ts";
import { driverToVehicle, quotePay } from "./drivers.ts";
import { planRoutes } from "./routing.ts";
import type { RoutingOptions } from "./routing.ts";
import { haversineMiles } from "./osrm.ts";
import type { Job, LatLng, PlannedRoute, PlannedStop, Site } from "./types.ts";

export interface AddOnOffer {
  id: string;
  tripId: string;
  offerId: string;
  driverId: string;
  addedJobIds: string[];
  /** The full remaining route if accepted (completed stops not included). */
  route: PlannedRoute;
  extraMiles: number;
  extraMinutes: number;
  extraLbs: number;
  extraPay: number | null; // null for volunteers
  extraHours: number;
  expiresAt: string;
}

export interface AddOnOptions extends RoutingOptions {
  now?: string; // ISO; defaults to now
  here?: LatLng; // driver's GPS; defaults to the last completed stop
  radiusMiles?: number; // only consider batches picked up within this distance of the route (default 2)
  ttlSeconds?: number; // how long the driver has to accept (default 60)
  timeZone?: string;
}

/** Plans an add-on for an active trip, or returns null if nothing fits. */
export async function proposeAddOn(state: DispatchState, trip: Trip, opts: AddOnOptions = {}): Promise<AddOnOffer | null> {
  if (trip.status !== "active" || !trip.driverId) return null;
  const driver = state.drivers.find((d) => d.id === trip.driverId);
  const offer = state.offers.find((o) => o.id === trip.offerId);
  if (!driver || !offer) return null;
  const now = opts.now ?? new Date().toISOString();
  const tz = opts.timeZone ?? "America/Los_Angeles";
  const nowHHMM = localHHMM(now, tz);

  const pending = trip.stops.filter((s) => s.status === "pending");
  if (!pending.length) return null;
  const done = trip.stops.filter((s) => s.status === "done");
  const last = done[done.length - 1];
  const here: LatLng = opts.here ?? (last ? { lat: last.lat, lng: last.lng } : driver.home);

  // Batches nobody holds right now.
  const live = new Set(state.offers.filter((o) => o.status === "offered" || o.status === "accepted").flatMap((o) => o.jobIds));
  const radius = opts.radiusMiles ?? 2;
  const routePts = [here, ...pending.map((s) => ({ lat: s.lat, lng: s.lng }))];
  const sites = new Map(state.sites.map((s) => [s.id, s]));
  const candidates = state.jobs.filter((j) => {
    if (live.has(j.id)) return false;
    const p = sites.get(j.pickupSiteId);
    return p ? routePts.some((pt) => haversineMiles(pt, p) <= radius) : false;
  });
  if (!candidates.length) return null;

  // Rebuild the committed part as jobs pinned to this driver.
  const hereSite: Site = { id: `here-${trip.id}`, kind: "depot", name: "Current location", address: "Driver's current location", lat: here.lat, lng: here.lng };
  const pickedUp = new Set(done.filter((s) => s.type === "pickup").map((s) => s.jobId));
  const pickupAt = new Map(done.filter((s) => s.type === "pickup").map((s) => [s.jobId, s.completedAt]));
  const committed: Job[] = [...new Set(pending.map((s) => s.jobId))].map((jobId) => {
    const orig = state.jobs.find((j) => j.id === jobId);
    const drop = pending.find((s) => s.jobId === jobId && s.type === "dropoff")!;
    const base: Job = orig ?? {
      id: jobId, batchId: drop.batchId, description: drop.description, pickupSiteId: drop.siteId, dropoffSiteId: drop.siteId,
      lbs: drop.lbs, temp: drop.temp, pickupWindow: drop.window, dropoffWindow: drop.window,
    };
    const onBoard = pickedUp.has(jobId);
    return {
      ...base,
      vehicleIds: [driver.id],
      priority: 100, // never drop committed food to make room
      ...(onBoard
        ? {
            pickupSiteId: hereSite.id,
            pickupWindow: { start: nowHHMM, end: "47:59" },
            pickupServiceMinutes: 0,
            // Food-safety clock keeps running from the real pickup.
            maxRideMinutes: base.maxRideMinutes != null ? Math.max(0, base.maxRideMinutes - minutesSince(pickupAt.get(jobId), now)) : undefined,
          }
        : {}),
    };
  });

  const vehicle = { ...driverToVehicle(driver, state.rates), start: { label: "Current location", lat: here.lat, lng: here.lng }, shift: { start: nowHHMM, end: driver.availability.end } };
  // The stop limit is per offer; allow the add-on to extend it by what it adds.
  vehicle.maxStops = vehicle.maxStops != null ? vehicle.maxStops + 2 : undefined;
  const used = new Set([...committed, ...candidates].flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  const { now: _n, here: _h, radiusMiles: _r, ttlSeconds: _t, timeZone: _z, ...routing } = opts;
  const plan = await planRoutes(
    { sites: [hereSite, ...state.sites.filter((s) => used.has(s.id))], vehicles: [vehicle], jobs: [...committed, ...candidates] },
    { ...routing, geometry: routing.geometry ?? false },
  );
  const route = plan.routes[0];
  if (!route) return null;
  const routed = new Set(route.stops.map((s) => s.jobId));
  if (committed.some((j) => !routed.has(j.id))) return null; // can't keep promises: no add-on
  const addedJobIds = candidates.filter((j) => routed.has(j.id)).map((j) => j.id);
  if (!addedJobIds.length) return null;

  // Compare against the remaining route alone (same start, same committed stops).
  const alone = await planRoutes(
    { sites: [hereSite, ...state.sites.filter((s) => committed.some((j) => j.pickupSiteId === s.id || j.dropoffSiteId === s.id))], vehicles: [vehicle], jobs: committed },
    { ...routing, geometry: false },
  );
  const base = alone.routes[0];
  const extraMiles = round1(route.totalMiles - (base?.totalMiles ?? 0));
  const extraMinutes = Math.round(route.totalMinutes - (base?.totalMinutes ?? 0));
  const extraLbs = candidates.filter((j) => addedJobIds.includes(j.id)).reduce((a, j) => a + j.lbs, 0);
  const extraPay = offer.volunteer ? null : addOnPay(route, base, state.rates, addedJobIds.length * 2);

  return {
    id: `addon-${trip.id}-${Date.parse(now).toString(36)}`,
    tripId: trip.id,
    offerId: offer.id,
    driverId: driver.id,
    addedJobIds,
    route: { ...route, stops: route.stops.filter((s) => s.siteId !== hereSite.id) },
    extraMiles,
    extraMinutes,
    extraLbs,
    extraPay,
    extraHours: Math.round((Math.max(0, extraMinutes) / 60) * 100) / 100,
    expiresAt: new Date(Date.parse(now) + (opts.ttlSeconds ?? 60) * 1000).toISOString(),
  };
}

/** Driver accepts: the trip's pending stops become the stacked route, and the offer now holds the added batches. */
export function acceptAddOn(state: DispatchState, trip: Trip, addOn: AddOnOffer, now = new Date().toISOString()): { state: DispatchState; trip: Trip; offer: Offer } {
  if (Date.parse(now) > Date.parse(addOn.expiresAt)) throw new Error("Add-on offer expired");
  if (addOn.tripId !== trip.id) throw new Error("Add-on is for a different trip");
  const live = new Set(state.offers.filter((o) => o.id !== addOn.offerId && (o.status === "offered" || o.status === "accepted")).flatMap((o) => o.jobIds));
  if (addOn.addedJobIds.some((j) => live.has(j))) throw new Error("A batch in this add-on was just taken by another driver");

  const done = trip.stops.filter((s) => s.status === "done");
  let seq = done.reduce((a, s) => Math.max(a, s.seq), 0);
  const pending = addOn.route.stops.map((s: PlannedStop) => ({ ...s, seq: ++seq, status: "pending" as const, flags: [] as string[] }));
  const newTrip: Trip = { ...trip, stops: [...done, ...pending] };

  const offer = state.offers.find((o) => o.id === addOn.offerId)!;
  const pay: PayBreakdown | null = offer.pay && addOn.extraPay != null
    ? { ...offer.pay, total: round2(offer.pay.total + addOn.extraPay), miles: round1(offer.pay.miles + addOn.extraMiles), minutes: offer.pay.minutes + addOn.extraMinutes, lbs: offer.pay.lbs + addOn.extraLbs }
    : offer.pay;
  const updated: Offer = {
    ...offer,
    jobIds: [...new Set([...offer.jobIds, ...addOn.addedJobIds])],
    route: { ...offer.route, stops: [...offer.route.stops.filter((s) => done.some((d) => d.seq === s.seq)), ...addOn.route.stops] },
    pay,
    estHours: round2(offer.estHours + addOn.extraHours),
  };
  return {
    state: { ...state, offers: state.offers.map((o) => (o.id === offer.id ? updated : o)), unassigned: state.unassigned.filter((u) => !addOn.addedJobIds.includes(u.jobId)) },
    trip: { ...newTrip, pay },
    offer: updated,
  };
}

/** Extra pay for an add-on: the pay difference, but never less than the per-stop and per-lb parts. */
function addOnPay(withAdd: PlannedRoute, alone: PlannedRoute | undefined, rates: DispatchState["rates"], addedStops: number): number {
  const a = quotePay(withAdd, { ...rates, minimumPerTrip: 0 });
  const b = alone ? quotePay(alone, { ...rates, minimumPerTrip: 0 }).total : 0;
  const floor = rates.perStop * addedStops + rates.perLb * (a.lbs - (alone ? quotePay(alone, rates).lbs : 0));
  return round2(Math.max(a.total - b, floor));
}

function minutesSince(iso: string | undefined, now: string): number {
  return iso ? Math.max(0, (Date.parse(now) - Date.parse(iso)) / 60_000) : 0;
}

function localHHMM(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  return `${parts.find((p) => p.type === "hour")!.value}:${parts.find((p) => p.type === "minute")!.value}`;
}
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

export type { Driver };
