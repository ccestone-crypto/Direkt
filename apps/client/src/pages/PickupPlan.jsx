import { useEffect, useMemo, useState } from "react";
import DispatchMap from "@/components/dispatch/DispatchMapClient";
import { CATEGORIES, buildDispatchView, formatSF, routeGeometry } from "@/lib/direkt-web";
import { StorageNote, lb, money, useDonorData, useEntries } from "@/lib/donor";
import { DayPicker, clock, longDate, useDayPlan, useDaySources } from "@/lib/dayplan";

/** Where each batch goes and how it gets there, in plain words. */
export function handoffText(m, plan) {
  const d = m.destination;
  if (d.kind === "compost") return { warn: true, text: `Compost on site. ${d.reason}` };
  if (d.handoff === "carrier") return { text: `${d.receiverName} collects at ${formatSF(d.deliverAt)} and places it with a partner agency. Fee ${money(d.breakdown.tripCost)}.` };
  const later = plan.later.find((l) => l.batchId === m.batch.id);
  if (later) return { text: `Waits for ${later.receiverName} to open, ${formatSF(later.opens)}. It goes on that day's run${d.handoff === "receiver_pickup" ? " as a free pickup" : ""}.` };
  const v = plan.vehicleFor[m.batch.id];
  if (v) return { color: v.color, text: `${v.label}: pickup ${clock(v.pickupAt)}, drop-off ${clock(v.dropoffAt)}${d.handoff === "receiver_pickup" ? ", free pickup" : ""}` };
  const u = plan.plan.unassigned.find((x) => x.batchId === m.batch.id);
  return { warn: true, text: `No vehicle yet. ${u?.reason ?? "Not routed."}` };
}

/** Street-following lines from the public OSRM server, one route a second; dashed straight lines until then. */
function useRoadLines(plan) {
  const [geometry, setGeometry] = useState({});
  useEffect(() => {
    setGeometry({});
    if (!plan) return;
    let cancelled = false;
    (async () => {
      for (const [i, r] of plan.plan.routes.entries()) {
        if (i > 0) await new Promise((res) => setTimeout(res, 1100));
        if (cancelled) return;
        const pts = [{ lat: r.start.lat, lng: r.start.lng }, ...r.stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
        const g = await routeGeometry(pts).catch(() => null);
        if (!cancelled && g?.source === "osrm") setGeometry((prev) => ({ ...prev, [r.vehicleId]: g.geometry }));
      }
    })();
    return () => { cancelled = true; };
  }, [plan]);
  return useMemo(() => {
    if (!plan) return null;
    const routes = plan.plan.routes.map((r) => (geometry[r.vehicleId] ? { ...r, geometry: geometry[r.vehicleId], geometrySource: "osrm" } : r));
    return buildDispatchView({ ...plan.plan, routes }, plan.input.sites);
  }, [plan, geometry]);
}

export default function PickupPlan() {
  const { data, error } = useDonorData();
  const { entries, mode } = useEntries();
  const sources = useDaySources(data, entries);
  const { source, setKey, result } = useDayPlan(data, sources);
  const plan = result?.plan ?? null;
  const view = useRoadLines(plan);

  if (error) return <main className="page"><p className="error">Couldn&rsquo;t load the demo data: {error}</p></main>;
  if (!data || !source) return <main className="page"><p className="muted">Loading…</p></main>;

  const locName = (id) => data.accounts.flatMap((a) => a.locations).find((l) => l.id === id)?.name ?? id;
  const many = plan ? new Set(plan.matches.map((m) => m.batch.locationId)).size > 1 : false;
  const fees = plan ? plan.carrierBookings.reduce((s, c) => s + c.fee, 0) : 0;

  return (
    <main className="page donor">
      <div className="donor-main">
        <h1>Pickup plan</h1>
        <p className="lede">Everything logged for one day, matched to a receiver and put on a vehicle.</p>
        <StorageNote mode={mode} />
        <DayPicker sources={sources} source={source} setKey={setKey} hasLogged={entries.length > 0} />
        {result?.error ? (
          <p className="error" role="alert">Couldn&rsquo;t plan this day: {result.error}</p>
        ) : view && view.routes.length > 0 ? (
          <div className="map-frame"><DispatchMap view={view} height={560} /></div>
        ) : (
          <p className="card muted">No vehicle runs needed for this day: every batch went to a carrier, waits for a later day, or goes to compost.</p>
        )}
        {plan && plan.plan.routes.length > 0 && (
          <p className="small muted">Times use straight-line distance and city speeds. Lines follow streets once the road map loads; dashed lines are estimates.</p>
        )}
      </div>

      {plan && (
        <aside className="ticket" aria-label="Plan summary">
          <p className="ticket-title">Pickup plan</p>
          <p className="ticket-sub"><strong>{longDate(plan.serviceDate)}</strong><br />{plan.totals.donated} of {plan.totals.batches} batches donated, {lb(plan.totals.poundsDonated)}</p>
          <ul className="ticket-lines plan-lines">
            {plan.matches.map((m) => {
              const h = handoffText(m, plan);
              const cat = CATEGORIES[m.batch.category];
              return (
                <li key={m.batch.id} className={m.destination.kind === "compost" ? "held" : undefined}>
                  <span>
                    <span className="dot" style={{ background: cat.dot }} aria-hidden="true" />
                    <strong className="item">{cat.label}, {lb(m.batch.pounds)}</strong>
                    <span className="small muted block">{many ? `${locName(m.batch.locationId)} → ` : "→ "}{m.destination.kind === "receiver" ? m.destination.receiverName : "Compost"}</span>
                    <span className={`small block${h.warn ? " error" : ""}`}>
                      {h.color && <span className="chip" style={{ background: h.color }} aria-hidden="true" />}
                      {h.text}
                    </span>
                  </span>
                  <strong>{money(m.deductionKept)}</strong>
                </li>
              );
            })}
          </ul>
          <div className="ticket-total"><span>Deduction kept</span><strong>{money(plan.totals.deductionKept)}</strong></div>
          <dl className="facts">
            {plan.totals.deductionLost > 0 && <div><dt>Given up to compost</dt><dd>{money(plan.totals.deductionLost)}</dd></div>}
            <div><dt>Vehicles</dt><dd>{plan.plan.totals.vehiclesUsed}</dd></div>
            <div><dt>Route miles</dt><dd>{plan.plan.totals.miles.toFixed(1)}</dd></div>
            <div><dt>Route cost</dt><dd>{money(plan.plan.totals.costUsd)}</dd></div>
            {plan.carrierBookings.length > 0 && <div><dt>Carrier fees</dt><dd>{money(fees)}</dd></div>}
          </dl>
        </aside>
      )}
    </main>
  );
}
