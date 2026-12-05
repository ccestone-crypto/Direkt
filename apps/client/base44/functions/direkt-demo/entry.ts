// Base44 backend function `direkt-demo` for the client app: runs one shared demo night that the
// restaurant, food program and driver portals act on together. Each call returns only that party's
// view (orderView), so a restaurant never sees the delivery PIN and a driver never sees it either.
//
// POST { action, ... }:
//   reset                               → plan the demo night and post offers
//   view     { role, id }               → role: "driver" (id = vehicleId) | "restaurant" | "receiver" (id = siteId)
//   accept   { offerId }                → driver accepts: creates orders (with codes) and starts the trip
//   arrive   { orderId, where }         → driver checks in at "pickup" or "dropoff"
//   handoff  { orderId, code }          → restaurant enters the driver's pickup code
//   pickup   { orderId, lbs, tempF? }   → driver confirms loading
//   dropoff  { orderId, pin, signedBy } → driver enters the food program's PIN

import { createClientFromRequest } from "npm:@base44/sdk";
import { handle } from "../../shared/direkt-dispatch.js";
import night from "./demo-night.json" with { type: "json" };

type Night = { id?: string; state: any; orders: any[]; trips: any[] };

export default async function (req: Request): Promise<Response> {
  if (req.method !== "POST") return Response.json({ error: "POST { action, ... }" }, { status: 405 });
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user) return Response.json({ error: "Sign in required" }, { status: 401 });
  const db = base44.asServiceRole.entities.DemoNight;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const load = async (): Promise<Night | null> => ((await db.list()) as Night[])[0] ?? null;
  const save = async (n: Night) => {
    const data = { state: n.state, orders: n.orders, trips: n.trips };
    return n.id ? db.update(n.id, data) : db.create(data);
  };
  const run = (action: string, payload: object) => handle({ action, ...payload }, {});

  try {
    if (body.action === "reset") {
      const fresh: any = await run("newState", { serviceDate: night.serviceDate, input: night.input, drivers: [] });
      const state = await run("dispatch", { state: fresh, options: { offline: true, geometry: false, traffic: false, timeLimitMs: 1500 } });
      const old = await load();
      await save({ id: old?.id, state, orders: [], trips: [] });
      return Response.json({ ok: true, offers: (state as any).offers.length });
    }

    const n = await load();
    if (!n) return Response.json({ error: "No demo night yet. Start one from the home page." }, { status: 409 });
    const orderOf = (id: string) => {
      const o = n.orders.find((x) => x.id === id);
      if (!o) throw new Error(`Unknown order ${id}`);
      return o;
    };
    const tripOf = (o: any) => n.trips.find((t) => t.id === o.tripId);
    const put = (o: any) => (n.orders = n.orders.map((x) => (x.id === o.id ? o : x)));
    const putTrip = (t: any) => (n.trips = n.trips.map((x) => (x.id === t.id ? t : x)));

    switch (body.action) {
      case "view": {
        if (body.role === "driver") {
          const offers = n.state.offers.filter((o: any) => o.vehicleId === body.id && o.status !== "declined" && o.status !== "expired");
          const offerIds = new Set(offers.map((o: any) => o.id));
          const mine = n.orders.filter((o) => offerIds.has(o.offerId));
          const orders = (await run("orderView", { orders: mine, role: "driver", id: mine[0]?.driverId ?? null })) as any[];
          const trips = n.trips.filter((t) => offerIds.has(t.offerId));
          return Response.json({ offers: offers.map(({ route, ...o }: any) => ({ ...o, route: { stops: route.stops.length, miles: route.totalMiles, minutes: route.totalMinutes, start: route.start } })), orders, trips });
        }
        if (body.role === "restaurant" || body.role === "receiver") {
          return Response.json({ orders: await run("orderView", { orders: n.orders, role: body.role, id: body.id }) });
        }
        throw new Error('role must be "driver", "restaurant" or "receiver"');
      }
      case "accept": {
        n.state = await run("respond", { state: n.state, offerId: body.offerId, response: "accept" });
        const offer = n.state.offers.find((o: any) => o.id === body.offerId);
        n.orders = [...n.orders.filter((o) => o.offerId !== offer.id), ...((await run("createOrders", { offer })) as any[])];
        n.trips = [...n.trips.filter((t) => t.offerId !== offer.id), await run("startTrip", { state: n.state, offerId: offer.id })];
        break;
      }
      case "arrive":
        put(await run("arrive", { order: orderOf(body.orderId), where: body.where }));
        break;
      case "handoff": {
        const r: any = await run("handoff", { order: orderOf(body.orderId), code: body.code });
        put(r.order);
        await save(n);
        return Response.json(r.ok ? { ok: true } : { ok: false, error: r.error });
      }
      case "pickup": {
        const o = orderOf(body.orderId);
        const r: any = await run("pickup", { trip: tripOf(o), order: o, evidence: { actualLbs: Number(body.lbs), tempF: body.tempF == null || body.tempF === "" ? undefined : Number(body.tempF) } });
        put(r.order);
        putTrip(r.trip);
        break;
      }
      case "dropoff": {
        const o = orderOf(body.orderId);
        const r: any = await run("dropoff", { trip: tripOf(o), order: o, pin: body.pin, evidence: { signedBy: body.signedBy } });
        put(r.order);
        if (r.trip) putTrip(r.trip);
        await save(n);
        return Response.json(r.ok ? { ok: true } : { ok: false, error: r.error });
      }
      default:
        throw new Error(`Unknown action "${body.action}"`);
    }
    await save(n);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
