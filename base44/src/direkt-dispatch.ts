// Logic for the Base44 backend function `direkt-dispatch`: one endpoint for the driver
// app, supplier view and dispatch map. `npm run build:base44` bundles this file and lib/
// into base44/shared/direkt-dispatch.js, which base44/functions/direkt-dispatch/entry.ts
// imports (Base44 functions can't import from outside base44/).
//
// POST JSON { action, ... }. State is passed in and returned; store it in Base44 entities.
//   buildInput   { args: BuildInputArgs }                       → { input, issues }
//   dispatch     { state, options? }                            → DispatchState with new offers
//   respond      { state, offerId, response: "accept"|"decline", now? } → DispatchState (re-dispatches on decline)
//   expire       { state, now? }                                → DispatchState (re-dispatches if any expired)
//   startTrip    { state, offerId, now? }                       → Trip
//   confirmStop  { trip, seq, evidence, now? }                  → { trip, evidence | null }
//   earnings     { trips, driverId }                            → earnings summary
//   manifest     { state, supplierSiteIds? }                    → supplier manifest for accepted/offered routes
//   dispatchView { state }                                      → pins + route lines for the dispatch map
//   forecast       { context, locationIds, dates }              → per-restaurant surplus forecasts (p10/p50/p90)
//   capacityPlan   { context, locationIds, dates, booked? }     → drivers/coolers/reefers to book, deduction at risk
//   spikes         { context, locationIds, from, days? }        → upcoming holidays/events that raise surplus
//   annualOutlook  { context, profile, locationIds, dates }     → year-end deduction vs the 15% cap
//   prevention     { history, minLbs? }                         → weekdays to prep less
//   volunteerLog   { trip, driver, now? }                       → hours log for a finished volunteer trip
//   signOff        { log, receiverSiteId, signature: { image, signerName, signerTitle? }, now? } → signed log
//   verifyLog      { log }                                      → { valid, problems }
//   volunteerExport{ log, format: "html"|"csv" }                → { fileName, mimeType, content } for download
//   volunteerSummary { logs, driverId }                          → total / verified / pending hours
//   (signOff must be called only by the receiver's staff. Check the Base44 user before calling.)
//   createOrders   { offer, now? }                              → Order[] (call once an offer is accepted)
//   cancelOrders   { orders, offerId, reason }                  → Order[] (on decline / expiry / reroute)
//   orderView      { orders, role: "driver"|"restaurant"|"receiver", id } → that party's view (others' codes hidden)
//   arrive         { order, where: "pickup"|"dropoff", gps?, now? } → Order
//   handoff        { order, code, now? }                        → { ok, order, error? } restaurant enters/scans the driver's code
//   pickup         { trip, order, evidence: { actualLbs, tempF?, photoUrl? }, now? } → { trip, order }
//   dropoff        { trip, order, pin, evidence: { signedBy, tempF?, photoUrl? }, now? } → { ok, trip?, order, error? }
//   proposeAddOn   { state, trip, here?, now? }                 → AddOnOffer | null (stack a nearby batch onto an active trip)
//   acceptAddOn    { state, trip, addOn, now? }                 → { state, trip, offer, orders } (orders = new codes for added batches)
//   onboardingRequirements { party }                           → fields + documents for that party's sign-up
//   newApplication { party, id, now? }                          → draft Application
//   updateApplication { app, fields?, document?: { key, fileRef, fileName?, expiresOn? }, now? } → Application
//   validateApplication { app, now? }                           → string[] (what's missing)
//   submitApplication { app, now? }                             → { ok, app, problems? }
//   reviewDocument { app, key, decision: "verified"|"rejected", reviewer, note?, now? } → Application (HQ only)
//   externalCheck  { app, key, status }                         → Application (provider webhook: background check, payouts)
//   decideApplication { app, decision: "approve"|"needs_info"|"reject", reviewer, note?, now? } → { ok, app, problems? } (HQ only)
//   eligibility    { apps, party, now? }                        → { ids, expiringSoon } ids allowed into matching/dispatch
//   (HQ-only actions must check the Base44 user's role before calling.)
//   Never send stored Orders straight to a client: always go through orderView, which hides the other parties' codes.
//
// Donation records (Step 7). `history` = DonationHistory (lib/records.ts) from your entities,
// `donor` = DonorProfile, `locations` = [{ id, name, address }]:
//   donationRecords { history, donor, locations, ids? }         → DonationRecord[] (printable record data)
//   form8283        { history, donor, locations, taxYear }      → { requirement, rows, csv }  one Section A row per contribution
//   sb1383          { history, donor, locations, year? }        → { rows, csv }  monthly pounds / frequency / food types
//   cfoProjection   { history, donor, locations }               → annualized deduction per location + 15% cap (run-rate)
//   cfoForecast     { history, donor, locations }               → next 12 months p10/p50/p90 per location + tax-year outlook
//                   (locations need lat/lng here)
//   newState        { serviceDate, input, drivers? }            → a fresh DispatchState to pass to dispatch
//
// Live traffic: dispatch/respond/expire use traffic-aware travel times whenever the function
// has a GOOGLE_MAPS_API_KEY or TOMTOM_API_KEY secret. Send options.traffic = false to skip it,
// or options.traffic = { provider: "google" | "tomtom", stepMin? } to choose. Keys never come
// from the request body.

import { buildRoutingInput } from "../../lib/adapters.ts";
import {
  confirmStop,
  dispatch,
  donationEvidence,
  earningsSummary,
  expireOffers,
  navigationUrl,
  respondToOffer,
  startTrip,
} from "../../lib/drivers.ts";
import { supplierManifest } from "../../lib/manifest.ts";
import { buildDispatchView } from "../../lib/dispatch.ts";
import { acceptAddOn, proposeAddOn } from "../../lib/stacking.ts";
import {
  REQUIREMENTS,
  attachDocument,
  decideApplication,
  eligibleIds,
  expiringSoon,
  newApplication,
  reviewDocument,
  setExternalStatus,
  setField,
  submitApplication,
  validateApplication,
} from "../../lib/onboarding.ts";
import {
  cancelOrders,
  completeDropoff,
  completePickup,
  confirmHandoff,
  driverView,
  markArrived,
  ordersFromOffer,
  receiverView,
  restaurantView,
} from "../../lib/orders.ts";
import { annualOutlook, capacityPlan, forecastRange, preventionHints, upcomingSpikes } from "../../lib/forecast.ts";
import {
  signOff,
  verifyLog,
  volunteerHoursSummary,
  volunteerLogCsv,
  volunteerLogFileName,
  volunteerLogFromTrip,
  volunteerLogHtml,
} from "../../lib/volunteer.ts";
import { buildAllRecords, cfoForecast, cfoProjection, form8283Annual, form8283Csv, form8283Requirement, sb1383Csv, sb1383Monthly } from "../../lib/records.ts";
import { newDispatchState } from "../../lib/drivers.ts";
import type { TrafficRequest } from "../../lib/routing.ts";

export interface HandleContext {
  /** Provider API keys, read from Base44 secrets by entry.ts. */
  trafficKeys?: { google?: string; tomtom?: string };
}

export async function handle(body: any, ctx: HandleContext = {}): Promise<unknown> {
  if (body && typeof body === "object" && body.state?.serviceDate) {
    body = { ...body, options: routingOptions(body.options, body.state.serviceDate, ctx) };
  }
  switch (body?.action) {
    case "buildInput":
      return buildRoutingInput(body.args);
    case "dispatch":
      return dispatch(body.state, body.options ?? {});
    case "respond": {
      const s = respondToOffer(body.state, body.offerId, body.response, body.now);
      return body.response === "decline" ? dispatch(s, { ...(body.options ?? {}), now: body.now }) : s;
    }
    case "expire": {
      const { state, changed } = expireOffers(body.state, body.now);
      return changed ? dispatch(state, { ...(body.options ?? {}), now: body.now }) : state;
    }
    case "startTrip": {
      const offer = body.state.offers.find((o: any) => o.id === body.offerId);
      if (!offer) throw new Error(`Unknown offer ${body.offerId}`);
      const trip = startTrip(offer, body.now);
      return { ...trip, stops: trip.stops.map((s) => ({ ...s, navigationUrl: navigationUrl(s) })) };
    }
    case "confirmStop": {
      const trip = confirmStop(body.trip, body.seq, body.evidence ?? {}, body.now);
      return { trip, evidence: trip.status === "completed" ? donationEvidence(trip) : null };
    }
    case "earnings":
      return earningsSummary(body.trips, body.driverId);
    case "manifest": {
      const routes = body.state.offers.filter((o: any) => o.status === "accepted" || o.status === "offered").map((o: any) => o.route);
      return supplierManifest({ routes, unassigned: body.state.unassigned } as any, body.supplierSiteIds);
    }
    case "dispatchView": {
      const routes = body.state.offers.filter((o: any) => o.status === "accepted" || o.status === "offered").map((o: any) => o.route);
      return buildDispatchView({ routes, unassigned: body.state.unassigned, generatedAt: new Date().toISOString(), totals: undefined } as any, body.state.sites);
    }
    case "forecast":
      return forecastRange(body.context, body.locationIds, body.dates);
    case "capacityPlan":
      return capacityPlan(forecastRange(body.context, body.locationIds, body.dates), { booked: body.booked });
    case "spikes":
      return upcomingSpikes(body.context, body.locationIds, body.from, body.days);
    case "annualOutlook":
      return annualOutlook(body.profile, forecastRange(body.context, body.locationIds, body.dates));
    case "prevention":
      return preventionHints(body.history, body.minLbs);
    case "volunteerLog":
      return volunteerLogFromTrip(body.trip, body.driver, body.now);
    case "signOff":
      return signOff(body.log, body.receiverSiteId, body.signature, body.now);
    case "verifyLog":
      return verifyLog(body.log);
    case "volunteerExport": {
      const format = body.format === "csv" ? "csv" : "html";
      return {
        fileName: volunteerLogFileName(body.log, format),
        mimeType: format === "csv" ? "text/csv" : "text/html",
        content: format === "csv" ? volunteerLogCsv(body.log) : volunteerLogHtml(body.log),
      };
    }
    case "volunteerSummary":
      return volunteerHoursSummary(body.logs, body.driverId);
    case "onboardingRequirements":
      return REQUIREMENTS[body.party as keyof typeof REQUIREMENTS] ?? (() => { throw new Error("Unknown party"); })();
    case "newApplication":
      return newApplication(body.party, body.id, body.now);
    case "updateApplication": {
      let app = body.app;
      for (const [k, v] of Object.entries(body.fields ?? {})) app = setField(app, k, v);
      if (body.document) app = attachDocument(app, body.document.key, body.document, body.now);
      return app;
    }
    case "validateApplication":
      return validateApplication(body.app, body.now);
    case "submitApplication":
      try {
        return { ok: true, app: submitApplication(body.app, body.now) };
      } catch (err: any) {
        if (!err.problems) throw err;
        return { ok: false, app: body.app, problems: err.problems };
      }
    case "reviewDocument":
      return reviewDocument(body.app, body.key, body.decision, body.reviewer, body.note, body.now);
    case "externalCheck":
      return setExternalStatus(body.app, body.key, body.status, body.now);
    case "decideApplication":
      try {
        return { ok: true, app: decideApplication(body.app, body.decision, body.reviewer, body.note, body.now) };
      } catch (err: any) {
        if (!err.problems) throw err;
        return { ok: false, app: body.app, problems: err.problems };
      }
    case "eligibility":
      return { ids: [...eligibleIds(body.apps, body.party, body.now)], expiringSoon: expiringSoon(body.apps, 30, body.now) };
    case "proposeAddOn":
      return proposeAddOn(body.state, body.trip, { ...(body.options ?? {}), here: body.here, now: body.now });
    case "acceptAddOn": {
      const res = acceptAddOn(body.state, body.trip, body.addOn, body.now);
      const orders = ordersFromOffer(res.offer, body.now).filter((o) => body.addOn.addedJobIds.includes(o.jobId));
      return { ...res, orders };
    }
    case "createOrders":
      return ordersFromOffer(body.offer, body.now);
    case "cancelOrders":
      return cancelOrders(body.orders, body.offerId, body.reason ?? "reassigned", body.now);
    case "orderView": {
      const view = { driver: driverView, restaurant: restaurantView, receiver: receiverView }[body.role as "driver" | "restaurant" | "receiver"];
      if (!view) throw new Error('role must be "driver", "restaurant" or "receiver"');
      return view(body.orders, body.id);
    }
    case "arrive":
      return markArrived(body.order, body.where, body.gps, body.now);
    case "handoff":
      // Wrong codes come back with the updated attempt count so the app can save it.
      try {
        return { ok: true, order: confirmHandoff(body.order, body.code, body.now) };
      } catch (err: any) {
        if (!err.order) throw err;
        return { ok: false, order: err.order, error: err.message };
      }
    case "pickup":
      return completePickup(body.trip, body.order, body.evidence ?? {}, body.now);
    case "dropoff":
      try {
        return { ok: true, ...completeDropoff(body.trip, body.order, String(body.pin ?? ""), body.evidence ?? {}, body.now) };
      } catch (err: any) {
        if (!err.order) throw err;
        return { ok: false, order: err.order, error: err.message };
      }
    case "donationRecords": {
      const recs = buildAllRecords(body.history, { donor: body.donor, locations: body.locations });
      return body.ids ? recs.filter((r) => body.ids.includes(r.id)) : recs;
    }
    case "form8283": {
      const recs = buildAllRecords(body.history, { donor: body.donor, locations: body.locations });
      const year = body.taxYear ?? body.donor.taxYear;
      const rows = form8283Annual(recs, year);
      return { requirement: form8283Requirement(recs, body.donor, year), rows, csv: form8283Csv(rows), demo: body.history.demo };
    }
    case "sb1383": {
      const recs = buildAllRecords(body.history, { donor: body.donor, locations: body.locations }).filter((r) => !body.year || r.date.startsWith(String(body.year)));
      const rows = sb1383Monthly(recs);
      return { rows, csv: sb1383Csv(rows), demo: body.history.demo };
    }
    case "cfoForecast":
      return cfoForecast(buildAllRecords(body.history, { donor: body.donor, locations: body.locations }), body.history, body.donor, body.locations);
    case "newState":
      return newDispatchState({ serviceDate: body.serviceDate, input: body.input, drivers: body.drivers ?? [] });
    case "cfoProjection":
      return cfoProjection(buildAllRecords(body.history, { donor: body.donor, locations: body.locations }), body.history, body.donor, body.locations);
    default:
      throw new Error(`Unknown action "${body?.action}"`);
  }
}

/** Turns the client's traffic choice into a TrafficRequest with a server-side key (never the client's). */
function routingOptions(options: any, serviceDate: string, ctx: HandleContext) {
  const o = { ...(options ?? {}) };
  const want = o.traffic;
  delete o.traffic;
  if (want === false) return o;
  const keys = ctx.trafficKeys ?? {};
  const provider: "google" | "tomtom" | undefined =
    want?.provider === "google" || want?.provider === "tomtom" ? want.provider : keys.google ? "google" : keys.tomtom ? "tomtom" : undefined;
  const apiKey = provider ? keys[provider] : undefined;
  if (provider && apiKey) {
    const traffic: TrafficRequest = { provider, apiKey, serviceDate, stepMin: typeof want?.stepMin === "number" ? want.stepMin : undefined };
    o.traffic = traffic;
  }
  return o;
}
