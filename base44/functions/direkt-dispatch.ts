// Base44 backend function: one endpoint for the driver app, supplier view and dispatcher.
// Build a single pasteable file with `npm run build:base44` → base44/dist/direkt-dispatch.js.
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

export async function handle(body: any): Promise<unknown> {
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
    default:
      throw new Error(`Unknown action "${body?.action}"`);
  }
}

const deno = (globalThis as any).Deno;
if (deno?.serve) {
  deno.serve(async (req: Request) => {
    try {
      return Response.json(await handle(await req.json()));
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  });
}
