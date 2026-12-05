// Three-party handoff, delivery-app style:
//   restaurant (supply) → driver: student volunteer, gig driver or carrier (transport) → food program (demand)
//
// Every batch on an accepted offer becomes an Order with:
//   orderNumber  "DK-7K3P": what all three parties see and say out loud
//   pickupCode   6 characters, shown only in the DRIVER's app (as text + QR). At the
//                counter the restaurant enters or scans it to release the food, which
//                proves the right driver took it.
//   dropoffPin   4 digits, shown only to the FOOD PROGRAM. Staff read it to the driver,
//                who enters it to complete delivery: proof of receipt for the tax record.
//
// Lifecycle: assigned → driver_arrived_pickup → handed_off → picked_up
//            → driver_arrived_dropoff → delivered   (or cancelled / locked)
// Each step is checked (right party, right order, codes, distance from the site when
// a GPS fix is given), and every step is written to the order's history.

import type { Offer, StopEvidence, Trip } from "./drivers.ts";
import { confirmStop } from "./drivers.ts";
import { haversineMiles } from "./osrm.ts";
import type { LatLng, Temp } from "./types.ts";

export type OrderStatus =
  | "assigned"
  | "driver_arrived_pickup"
  | "handed_off"
  | "picked_up"
  | "driver_arrived_dropoff"
  | "delivered"
  | "cancelled"
  | "locked";

export interface OrderEvent {
  at: string;
  by: "restaurant" | "driver" | "receiver" | "system";
  type: string;
  note?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  offerId: string;
  tripId: string; // trip-<offerId>, matches startTrip()
  jobId: string;
  batchId: string;
  description: string;
  lbs: number;
  temp: Temp;
  driverId: string | null; // null = fleet carrier
  vehicleLabel: string;
  carrier: string;
  volunteer: boolean;
  pickup: { siteId: string; name: string; address: string; lat: number; lng: number; eta: string; window: string };
  dropoff: { siteId: string; name: string; address: string; lat: number; lng: number; eta: string; window: string };
  pickupCode: string;
  dropoffPin: string;
  status: OrderStatus;
  failedAttempts: number;
  history: OrderEvent[];
}

/** How close (miles) a GPS fix must be to count as "arrived". About 250 m. */
export const ARRIVAL_RADIUS_MILES = 0.15;
export const MAX_CODE_ATTEMPTS = 5;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L

// ---------- creation ----------

/** One order per batch on an accepted offer, with fresh codes. */
export function ordersFromOffer(offer: Offer, now = new Date().toISOString()): Order[] {
  if (offer.status !== "accepted") throw new Error("Create orders only for accepted offers");
  const jobs = [...new Set(offer.route.stops.map((s) => s.jobId))];
  return jobs.map((jobId) => {
    const p = offer.route.stops.find((s) => s.jobId === jobId && s.type === "pickup")!;
    const d = offer.route.stops.find((s) => s.jobId === jobId && s.type === "dropoff")!;
    return {
      id: `ord-${offer.id}-${jobId}`,
      orderNumber: `DK-${randomCode(4)}`,
      offerId: offer.id,
      tripId: `trip-${offer.id}`,
      jobId,
      batchId: p.batchId,
      description: p.description,
      lbs: p.lbs,
      temp: p.temp,
      driverId: offer.driverId,
      vehicleLabel: offer.route.vehicleLabel,
      carrier: offer.route.carrier,
      volunteer: offer.volunteer,
      pickup: { siteId: p.siteId, name: p.siteName, address: p.address, lat: p.lat, lng: p.lng, eta: p.serviceStart, window: `${p.window.start}–${p.window.end}` },
      dropoff: { siteId: d.siteId, name: d.siteName, address: d.address, lat: d.lat, lng: d.lng, eta: d.serviceStart, window: `${d.window.start}–${d.window.end}` },
      pickupCode: randomCode(6),
      dropoffPin: randomDigits(4),
      status: "assigned",
      failedAttempts: 0,
      history: [{ at: now, by: "system", type: "assigned", note: `${offer.route.vehicleLabel} (${offer.route.carrier})` }],
    };
  });
}

/** Cancels open orders for an offer (decline, expiry, reroute). New offers get new orders and codes. */
export function cancelOrders(orders: Order[], offerId: string, reason: string, now = new Date().toISOString()): Order[] {
  return orders.map((o) =>
    o.offerId === offerId && !["delivered", "cancelled"].includes(o.status)
      ? { ...o, status: "cancelled" as const, history: [...o.history, { at: now, by: "system" as const, type: "cancelled", note: reason }] }
      : o,
  );
}

// ---------- the handoff steps ----------

/** Driver taps "I'm here" at the restaurant or the food program. */
export function markArrived(order: Order, where: "pickup" | "dropoff", gps?: LatLng, now = new Date().toISOString()): Order {
  const from: OrderStatus = where === "pickup" ? "assigned" : "picked_up";
  const to: OrderStatus = where === "pickup" ? "driver_arrived_pickup" : "driver_arrived_dropoff";
  assertStatus(order, [from, to]);
  if (order.status === to) return order;
  const site = where === "pickup" ? order.pickup : order.dropoff;
  if (gps) {
    const miles = haversineMiles(gps, site);
    if (miles > ARRIVAL_RADIUS_MILES) throw new Error(`You're ${miles.toFixed(2)} mi from ${site.name}. Get closer before checking in.`);
  }
  return step(order, to, "driver", `arrived_${where}`, now, gps ? `GPS ${gps.lat.toFixed(5)},${gps.lng.toFixed(5)}` : undefined);
}

/** Restaurant enters or scans the driver's pickup code to release the food. */
export function confirmHandoff(order: Order, enteredCode: string, now = new Date().toISOString()): Order {
  assertStatus(order, ["driver_arrived_pickup", "assigned"]);
  return checkCode(order, normalize(enteredCode) === order.pickupCode, "handed_off", "restaurant", "handoff", now, "Pickup code doesn't match this order");
}

/** Driver confirms loading: weight + temperature (via drivers.confirmStop). Requires the handoff first. */
export function completePickup(trip: Trip, order: Order, evidence: StopEvidence, now = new Date().toISOString()): { trip: Trip; order: Order } {
  if (order.status !== "handed_off") throw new Error("The restaurant hasn't confirmed the handoff yet (pickup code)");
  const stop = trip.stops.find((s) => s.jobId === order.jobId && s.type === "pickup");
  if (!stop || trip.id !== order.tripId) throw new Error("This order isn't on this trip");
  const t = confirmStop(trip, stop.seq, evidence, now);
  const done = t.stops.find((s) => s.seq === stop.seq)!;
  return { trip: t, order: step(order, "picked_up", "driver", "loaded", now, `${evidence.actualLbs} lbs${done.flags.length ? `; ${done.flags.join("; ")}` : ""}`) };
}

/** Driver enters the food program's PIN to complete delivery. */
export function completeDropoff(
  trip: Trip,
  order: Order,
  pin: string,
  evidence: Omit<StopEvidence, "actualLbs">,
  now = new Date().toISOString(),
): { trip: Trip; order: Order } {
  assertStatus(order, ["driver_arrived_dropoff", "picked_up"]);
  const checked = checkCode(order, pin.trim() === order.dropoffPin, "delivered", "driver", "delivered", now, "Delivery PIN doesn't match. Ask the food program's staff for the PIN on their screen");
  const stop = trip.stops.find((s) => s.jobId === order.jobId && s.type === "dropoff");
  if (!stop || trip.id !== order.tripId) throw new Error("This order isn't on this trip");
  const t = confirmStop(trip, stop.seq, evidence, now);
  return { trip: t, order: checked };
}

// ---------- what each party sees ----------

export type OrderView = Omit<Order, "pickupCode" | "dropoffPin" | "failedAttempts"> & {
  pickupCode?: string;
  pickupQr?: string;
  dropoffPin?: string;
  next: string;
};

/** Driver: order numbers + the pickup code/QR to show at the counter. Never the delivery PIN. */
export function driverView(orders: Order[], driverId: string): OrderView[] {
  return orders.filter((o) => o.driverId === driverId && o.status !== "cancelled").map((o) => ({
    ...strip(o),
    pickupCode: ["assigned", "driver_arrived_pickup"].includes(o.status) ? o.pickupCode : undefined,
    pickupQr: ["assigned", "driver_arrived_pickup"].includes(o.status) ? qrPayload(o) : undefined,
    next: nextStep(o, "driver"),
  }));
}

/** Restaurant: incoming drivers by order number, name, vehicle, ETA. Enters the driver's code; never sees it in advance. */
export function restaurantView(orders: Order[], siteId: string): OrderView[] {
  return orders.filter((o) => o.pickup.siteId === siteId && o.status !== "cancelled").map((o) => ({ ...strip(o), next: nextStep(o, "restaurant") }));
}

/** Food program: what's coming, from where, ETA, and the delivery PIN to give the driver. */
export function receiverView(orders: Order[], siteId: string): OrderView[] {
  return orders.filter((o) => o.dropoff.siteId === siteId && o.status !== "cancelled").map((o) => ({
    ...strip(o),
    dropoffPin: o.status === "delivered" ? undefined : o.dropoffPin,
    next: nextStep(o, "receiver"),
  }));
}

/** QR content the driver app renders; the restaurant tablet scans it into confirmHandoff. */
export function qrPayload(o: Pick<Order, "id" | "pickupCode">): string {
  return `direkt:pickup:${o.id}:${o.pickupCode}`;
}

export function parseQr(payload: string): { orderId: string; code: string } | null {
  const m = /^direkt:pickup:(.+):([A-Z0-9]{6})$/.exec(payload.trim());
  return m ? { orderId: m[1], code: m[2] } : null;
}

// ---------- internals ----------

function nextStep(o: Order, who: "driver" | "restaurant" | "receiver"): string {
  const steps: Record<OrderStatus, Record<typeof who, string>> = {
    assigned: { driver: `Head to ${o.pickup.name} (ETA ${o.pickup.eta})`, restaurant: `Driver on the way (ETA ${o.pickup.eta}). Stage ${o.lbs} lbs`, receiver: `Scheduled. Arriving ~${o.dropoff.eta}` },
    driver_arrived_pickup: { driver: `Show code to staff for ${o.orderNumber}`, restaurant: `Driver is here. Enter or scan their code for ${o.orderNumber}`, receiver: "Driver is at the restaurant" },
    handed_off: { driver: "Weigh, check temperature, confirm pickup", restaurant: "Handed off. Driver loading", receiver: "Food handed off to driver" },
    picked_up: { driver: `Drive to ${o.dropoff.name} (ETA ${o.dropoff.eta})`, restaurant: "Picked up", receiver: `On the way. Arriving ~${o.dropoff.eta}` },
    driver_arrived_dropoff: { driver: "Ask staff for the delivery PIN", restaurant: "At the food program", receiver: `Driver is here. Give them PIN for ${o.orderNumber}` },
    delivered: { driver: "Delivered", restaurant: "Delivered. Record updated", receiver: "Received" },
    cancelled: { driver: "Cancelled", restaurant: "Cancelled. Being reassigned", receiver: "Cancelled. Being reassigned" },
    locked: { driver: "Too many wrong codes. Contact support", restaurant: "Locked after wrong codes. Contact support", receiver: "Locked. Contact support" },
  };
  return steps[o.status][who];
}

function checkCode(order: Order, ok: boolean, to: OrderStatus, by: OrderEvent["by"], type: string, now: string, msg: string): Order {
  if (ok) return step(order, to, by, type, now);
  const failedAttempts = order.failedAttempts + 1;
  const locked = failedAttempts >= MAX_CODE_ATTEMPTS;
  const updated: Order = {
    ...order,
    failedAttempts,
    status: locked ? "locked" : order.status,
    history: [...order.history, { at: now, by, type: locked ? "locked" : "wrong_code" }],
  };
  const err = new Error(locked ? "Too many wrong codes. The order is locked; contact support" : `${msg} (${MAX_CODE_ATTEMPTS - failedAttempts} tries left)`);
  (err as any).order = updated; // caller saves the attempt count
  throw err;
}

function step(o: Order, status: OrderStatus, by: OrderEvent["by"], type: string, at: string, note?: string): Order {
  return { ...o, status, failedAttempts: 0, history: [...o.history, { at, by, type, note }] };
}

function assertStatus(o: Order, allowed: OrderStatus[]) {
  if (o.status === "locked") throw new Error("Order is locked after too many wrong codes; contact support");
  if (o.status === "cancelled") throw new Error("Order was cancelled");
  if (!allowed.includes(o.status)) throw new Error(`Order ${o.orderNumber} is ${o.status.replace(/_/g, " ")}`);
}

function strip(o: Order) {
  const { pickupCode: _p, dropoffPin: _d, failedAttempts: _f, ...rest } = o;
  return rest;
}

function normalize(code: string): string {
  const qr = parseQr(code);
  return (qr ? qr.code : code).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function randomCode(n: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

function randomDigits(n: number): string {
  const bytes = crypto.getRandomValues(new Uint32Array(n));
  return [...bytes].map((b) => String(b % 10)).join("");
}
