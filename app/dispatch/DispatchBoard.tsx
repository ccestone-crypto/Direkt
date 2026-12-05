"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import DispatchMap from "@/components/dispatch/DispatchMap.next";
import { buildDispatchView } from "@/lib/dispatch";
import { formatSF } from "@/lib/matching";
import { routeGeometry } from "@/lib/osrm";
import { entriesByDate, planDay, type DayPlan, type PlanAccount, type PlannedMatch } from "@/lib/plan";
import { loadEntries } from "@/lib/store";
import { CATEGORIES, type LineString, type Receiver, type Restaurant, type SurplusEntry, type Vehicle } from "@/lib/types";

export interface DemoScenario {
  key: string;
  label: string;
  entry: SurplusEntry;
}

interface Props {
  accounts: (PlanAccount & { name: string })[];
  locations: Restaurant[];
  receivers: Receiver[];
  fleet: Vehicle[];
  demos: DemoScenario[];
}

interface Source {
  key: string;
  label: string;
  entries: SurplusEntry[];
}

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const lb = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })} lb`;
const longDate = (ymd: string) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

/** Route times are "HH:MM" from midnight of the service date and can run past 24:00. */
function clock(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const hour = h % 24;
  const label = `${hour % 12 || 12}:${String(m).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
  return h >= 24 ? `${label} next day` : label;
}

export default function DispatchBoard({ accounts, locations, receivers, fleet, demos }: Props) {
  const [logged, setLogged] = useState<SurplusEntry[]>([]);
  const [sourceKey, setSourceKey] = useState<string | null>(null);

  // Logged entries live in this browser (lib/store.ts), so read them after mount.
  useEffect(() => {
    const read = () => setLogged(loadEntries());
    read();
    window.addEventListener("direkt:entries", read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("direkt:entries", read);
      window.removeEventListener("storage", read);
    };
  }, []);

  const sources: Source[] = useMemo(
    () => [
      ...entriesByDate(logged).map(([date, entries]) => ({
        key: `logged-${date}`,
        label: `Logged for ${longDate(date)} (${entries.length} ${entries.length === 1 ? "entry" : "entries"})`,
        entries,
      })),
      ...demos.map((d) => ({ key: d.key, label: d.label, entries: [d.entry] })),
    ],
    [logged, demos],
  );

  // ?date=YYYY-MM-DD (from the log screen) picks that day's logged entries.
  useEffect(() => {
    if (sourceKey) return;
    const date = new URLSearchParams(window.location.search).get("date");
    const wanted = date && sources.find((s) => s.key === `logged-${date}`);
    if (wanted) setSourceKey(wanted.key);
  }, [sources, sourceKey]);

  const source = sources.find((s) => s.key === sourceKey) ?? sources[0];

  const result = useMemo((): { plan: DayPlan } | { error: string } => {
    try {
      return { plan: planDay({ entries: source.entries, accounts, locations, receivers, fleet }) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }, [source, accounts, locations, receivers, fleet]);

  const plan = "plan" in result ? result.plan : null;

  // Road-following lines from the public OSRM server, one route a second; dashed straight lines until then.
  const [geometry, setGeometry] = useState<Record<string, LineString>>({});
  useEffect(() => {
    setGeometry({});
    if (!plan) return;
    let cancelled = false;
    (async () => {
      for (const [i, r] of plan.plan.routes.entries()) {
        if (i > 0) await new Promise((res) => setTimeout(res, 1100));
        if (cancelled) return;
        const pts = [{ lat: r.start.lat, lng: r.start.lng }, ...r.stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
        const { geometry: g, source: src } = await routeGeometry(pts).catch(() => ({ geometry: null, source: "straight-line" as const }));
        if (cancelled) return;
        if (g && src === "osrm") setGeometry((prev) => ({ ...prev, [r.vehicleId]: g }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [plan]);

  const view = useMemo(() => {
    if (!plan) return null;
    const routes = plan.plan.routes.map((r) => (geometry[r.vehicleId] ? { ...r, geometry: geometry[r.vehicleId], geometrySource: "osrm" as const } : r));
    return buildDispatchView({ ...plan.plan, routes }, plan.input.sites);
  }, [plan, geometry]);

  const locName = (id: string) => locations.find((l) => l.id === id)?.name ?? id;
  const manyLocations = plan ? new Set(plan.matches.map((m) => m.batch.locationId)).size > 1 : false;
  const carrierFees = plan ? plan.carrierBookings.reduce((s, c) => s + c.fee, 0) : 0;

  return (
    <main className="surplus dispatch">
      <div>
        <h1 className="page-title">Pickup plan</h1>
        <p className="lede">
          Everything logged for one day, matched to a receiver and put on a vehicle. Change what&rsquo;s logged on the{" "}
          <a href="/restaurant">log screen</a> and the plan updates here.
        </p>

        <div className="panel plan-picker">
          <label className="field">
            <span className="field-label">Plan for</span>
            <select value={source.key} onChange={(e) => setSourceKey(e.target.value)}>
              {sources.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {logged.length === 0 && <p className="hint">Nothing logged in this browser yet, so the demo days are shown.</p>}
        </div>

        {"error" in result ? (
          <p className="error" role="alert">
            Couldn&rsquo;t plan this day: {result.error}
          </p>
        ) : (
          <div className="map-frame">
            {view && view.routes.length > 0 ? (
              <DispatchMap view={view} height={600} />
            ) : (
              <p className="map-empty">No vehicle runs needed for this day: every batch went to a carrier or to compost.</p>
            )}
          </div>
        )}
        {plan && plan.plan.routes.length > 0 && (
          <p className="hint map-note">
            Times use straight-line distance and city speeds. Lines follow streets once the road map loads; dashed lines are estimates.
          </p>
        )}
      </div>

      {plan && (
        <aside className="ticket-col" aria-label="Plan summary">
          <div className="ticket">
            <div className="ticket-head">
              <p className="ticket-title">Pickup plan</p>
              <p className="ticket-where">{longDate(plan.serviceDate)}</p>
              <p className="ticket-when">
                {plan.totals.donated} of {plan.totals.batches} batches donated, {lb(plan.totals.poundsDonated)}
              </p>
            </div>

            <ol className="ticket-lines plan-lines">
              {plan.matches.map((m) => (
                <BatchLine key={m.batch.id} m={m} plan={plan} from={manyLocations ? locName(m.batch.locationId) : null} />
              ))}
            </ol>

            <div className="ticket-total">
              <span>Deduction kept</span>
              <strong className="total-figure">{usd(plan.totals.deductionKept)}</strong>
            </div>
            <dl className="ticket-facts">
              {plan.totals.deductionLost > 0 && (
                <div>
                  <dt>Given up to compost</dt>
                  <dd>{usd(plan.totals.deductionLost)}</dd>
                </div>
              )}
              <div>
                <dt>Vehicles</dt>
                <dd>{plan.plan.totals.vehiclesUsed}</dd>
              </div>
              <div>
                <dt>Route miles</dt>
                <dd>{plan.plan.totals.miles.toFixed(1)}</dd>
              </div>
              <div>
                <dt>Route cost</dt>
                <dd>{usd(plan.plan.totals.costUsd)}</dd>
              </div>
              {plan.carrierBookings.length > 0 && (
                <div>
                  <dt>Carrier fees</dt>
                  <dd>{usd(carrierFees)}</dd>
                </div>
              )}
            </dl>
          </div>
        </aside>
      )}
    </main>
  );
}

function BatchLine({ m, plan, from }: { m: PlannedMatch; plan: DayPlan; from: string | null }) {
  const cat = CATEGORIES[m.batch.category];
  const d = m.destination;
  const v = plan.vehicleFor[m.batch.id];
  const unrouted = plan.plan.unassigned.find((u) => u.batchId === m.batch.id);
  const later = plan.later.find((l) => l.batchId === m.batch.id);
  const composted = d.kind === "compost";

  let how: ReactNode;
  if (d.kind === "compost") {
    how = <span className="plan-warn">Compost on site. {d.reason}</span>;
  } else if (d.handoff === "carrier") {
    how = (
      <>
        {d.receiverName} collects at {formatSF(d.deliverAt)} and places it with a partner agency. Fee {usd(d.breakdown.tripCost)}.
      </>
    );
  } else if (later) {
    how = (
      <>
        Waits for {later.receiverName} to open, {formatSF(later.opens)}. It goes on that day&rsquo;s run
        {d.handoff === "receiver_pickup" && " as a free pickup"}.
      </>
    );
  } else if (v) {
    how = (
      <>
        <span className="vehicle-chip" style={{ background: v.color }} aria-hidden="true" />
        {v.label}: pickup {clock(v.pickupAt)}, drop-off {clock(v.dropoffAt)}
        {d.handoff === "receiver_pickup" && ", free pickup"}
      </>
    );
  } else {
    how = <span className="plan-warn">No vehicle yet. {unrouted?.reason ?? "Not routed."}</span>;
  }

  return (
    <li className={composted ? "held" : undefined}>
      <span className="dot" style={{ background: cat.dot }} aria-hidden="true" />
      <span className="tl-name">
        <span className="tl-item">
          {cat.label}, {lb(m.batch.pounds)}
        </span>
        <span className="tl-sub">
          {from ? `${from} → ` : "→ "}
          {d.kind === "receiver" ? d.receiverName : "Compost"}
        </span>
        <span className="tl-sub">{how}</span>
      </span>
      <span className="tl-amt">{composted ? usd(0) : usd(m.deductionKept)}</span>
    </li>
  );
}
