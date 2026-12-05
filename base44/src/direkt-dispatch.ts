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
//
// Donation records (Step 7). `history` = DonationHistory (lib/records.ts) from your entities,
// `donor` = DonorProfile, `locations` = [{ id, name, address }]:
//   donationRecords { history, donor, locations, ids? }         → DonationRecord[] (printable record data)
//   form8283        { history, donor, locations, taxYear }      → { requirement, rows, csv }  one Section A row per contribution
//   sb1383          { history, donor, locations, year? }        → { rows, csv }  monthly pounds / frequency / food types
//   cfoProjection   { history, donor, locations }               → annualized deduction per location + 15% cap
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
import { buildAllRecords, cfoProjection, form8283Annual, form8283Csv, form8283Requirement, sb1383Csv, sb1383Monthly } from "../../lib/records.ts";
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
