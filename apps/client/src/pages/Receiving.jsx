import { useState } from "react";
import { CATEGORIES, formatSF } from "@/lib/direkt-web";
import { lb, money, useDonorData, useEntries } from "@/lib/donor";
import { DayPicker, clock, longDate, useDayPlan, useDaySources } from "@/lib/dayplan";

const TYPE = { meal_program: "Meal program", shelter: "Shelter", food_bank: "Food bank", pantry: "Pantry", carrier: "Food rescue carrier" };
const GROUPS = [
  { label: "Meal programs and shelters", types: ["meal_program", "shelter", "pantry"] },
  { label: "Food bank", types: ["food_bank"] },
  { label: "Food rescue carriers (distributing agencies)", types: ["carrier"] },
];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const weekdayOf = (ymd) => DAYS[new Date(`${ymd}T12:00:00Z`).getUTCDay()];
const hhmm = (s) => clock(s);

/**
 * The receiving side: what's coming to one receiver on one day, and how it gets there.
 * - Meal programs and shelters: deliveries, with the vehicle and arrival time.
 * - The food bank: its own truck's free pickups (300 lb and up), plus any deliveries.
 * - Carriers such as ExtraFood: booking requests to collect at the donor and place with a partner agency.
 */
export default function Receiving() {
  const { data, error } = useDonorData();
  const { entries } = useEntries();
  const sources = useDaySources(data, entries);
  const { source, setKey, result } = useDayPlan(data, sources);
  const [receiverId, setReceiverId] = useState(null);

  if (error) return <main className="page"><p className="error">Couldn&rsquo;t load the demo data: {error}</p></main>;
  if (!data || !source) return <main className="page"><p className="muted">Loading…</p></main>;

  const plan = result?.plan;
  // Default to the busiest receiver of the day, so the screen opens on something.
  const busiest = plan?.matches.find((m) => m.destination.kind === "receiver")?.destination.receiverId;
  const r = data.receivers.find((x) => x.id === (receiverId ?? busiest)) ?? data.receivers[0];
  const mine = plan ? plan.matches.filter((m) => m.destination.kind === "receiver" && m.destination.receiverId === r.id) : [];
  const pounds = mine.reduce((s, m) => s + m.batch.pounds, 0);
  const locs = data.accounts.flatMap((a) => a.locations);
  const donor = (id) => locs.find((l) => l.id === id);
  const carrier = r.type === "carrier";
  const day = plan ? weekdayOf(plan.serviceDate) : null;
  const hours = day ? r.hours?.[day] ?? [] : [];
  const pct = r.capacityLbsTonight > 0 ? Math.min(100, (pounds / r.capacityLbsTonight) * 100) : 100;

  return (
    <main className="page">
      <h1>Receiving</h1>
      <p className="lede">For food programs, the food bank and food rescue carriers: what&rsquo;s coming, from whom, when, and how it gets to you.</p>

      <div className="receiver-bar">
        <label className="field">
          <span className="field-label">Receiver</span>
          <select value={r.id} onChange={(e) => setReceiverId(e.target.value)}>
            {GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {data.receivers.filter((x) => g.types.includes(x.type)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <DayPicker sources={sources} source={source} setKey={setKey} hasLogged={entries.length > 0} />
      </div>

      <div className="receiver-layout">
        <section className="card receiver-profile" aria-label="Receiver profile">
          <p className="pill">{TYPE[r.type] ?? r.type}</p>
          <h2 className="profile-name">{r.name}</h2>
          <p className="muted small" style={{ marginTop: 0 }}>{carrier ? "Collects at the donor and places the food with its partner agencies." : r.address}</p>
          <dl className="facts">
            {day && <div><dt>{carrier ? "Dispatch hours" : "Receiving"} {longDate(plan.serviceDate).split(",")[0]}</dt><dd>{hours.length ? hours.map(([a, b]) => `${hhmm(a)}–${hhmm(b)}`).join(", ") : "Closed"}</dd></div>}
            <div><dt>Accepts</dt><dd className="wrap">{r.accepts.map((c) => CATEGORIES[c]?.label ?? c).join(", ")}</dd></div>
            <div><dt>Cold storage</dt><dd>{r.coldStorage ? "Yes" : "No"}{r.freezer ? ", freezer" : ""}</dd></div>
            {r.minLbs ? <div><dt>Smallest batch accepted</dt><dd>{lb(r.minLbs)}</dd></div> : null}
            {r.freePickupMinLbs ? <div><dt>Free pickup with own truck</dt><dd>{lb(r.freePickupMinLbs)} and up</dd></div> : null}
            {carrier && <div><dt>Fee per pickup</dt><dd>{money(r.handoffFee)}</dd></div>}
            {carrier && <div><dt>Lead time</dt><dd>{r.handoffLeadMinutes} min</dd></div>}
            {r.needs?.length ? <div><dt>Short on</dt><dd className="wrap">{r.needs.map((c) => CATEGORIES[c]?.label ?? c).join(", ")}</dd></div> : null}
          </dl>
          <p className="field-label" style={{ marginBottom: 4 }}>{carrier ? "Booked today" : "Capacity today"}</p>
          <div className="meter" role="img" aria-label={`${lb(pounds)} of ${lb(r.capacityLbsTonight)}`}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="small muted" style={{ margin: "0.25rem 0 0" }}>{lb(pounds)} of {lb(r.capacityLbsTonight)}</p>
          <p className="small muted">Rules are demo values. Each organization confirms its own before going live.</p>
        </section>

        <section aria-label="Incoming">
          {result?.error && <p className="error">Couldn&rsquo;t plan this day: {result.error}</p>}
          {plan && mine.length === 0 && (
            <p className="card muted">Nothing is coming to {r.name} on {longDate(plan.serviceDate)}. Pick another day or receiver, or log surplus on the donor side.</p>
          )}
          {mine.map((m) => <Incoming key={m.batch.id} m={m} plan={plan} donor={donor(m.batch.locationId)} carrier={carrier} />)}
          {plan && mine.length > 0 && (
            <p className="small muted">
              {mine.length} {mine.length === 1 ? "batch" : "batches"}, {lb(pounds)}.
              {carrier ? " Each booking is a request: confirm or decline it with the donor." : " Delivered food is signed for with the delivery PIN in the Food program portal."}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

function Incoming({ m, plan, donor, carrier }) {
  const d = m.destination;
  const cat = CATEGORIES[m.batch.category];
  const v = plan.vehicleFor[m.batch.id];
  const later = plan.later.find((l) => l.batchId === m.batch.id);
  const unrouted = plan.plan.unassigned.find((u) => u.batchId === m.batch.id);
  const temp = m.batch.category === "frozen" ? "Frozen" : m.batch.temp === "cold" ? "Keep cold" : m.batch.temp === "hot" ? "Hot" : null;

  let how, when, tone = "";
  if (d.handoff === "carrier") {
    how = `Booking request: collect at ${donor?.name}, ${donor?.address}`;
    when = `Be there by ${formatSF(d.deliverAt)}`;
  } else if (later) {
    how = d.handoff === "receiver_pickup" ? `Your truck collects from ${donor?.name} (free pickup)` : `Delivered from ${donor?.name}`;
    when = `On your next opening, ${formatSF(later.opens)}`;
  } else if (d.handoff === "receiver_pickup") {
    how = `Your truck collects from ${donor?.name}, ${donor?.address} (free pickup)`;
    when = v ? `Pickup ${clock(v.pickupAt)}, back by ${clock(v.dropoffAt)}` : "Not scheduled yet";
  } else if (v) {
    how = `Delivered by ${v.label}`;
    when = `Arrives about ${clock(v.dropoffAt)}`;
  } else {
    how = `From ${donor?.name}`;
    when = `No vehicle yet${unrouted ? `: ${unrouted.reason}` : ""}`;
    tone = " error";
  }

  return (
    <article className="card incoming">
      <div className="incoming-head">
        <span><span className="dot" style={{ background: cat.dot }} aria-hidden="true" /><strong>{cat.label}, {lb(m.batch.pounds)}</strong></span>
        {temp && <span className="pill">{temp}</span>}
      </div>
      <p className="incoming-when">{when}</p>
      <p className={`small${tone}`} style={{ margin: 0 }}>
        {v && !later && <span className="chip" style={{ background: v.color }} aria-hidden="true" />}{how}
      </p>
      <p className="small muted" style={{ margin: 0 }}>{m.batch.items.map((i) => `${i.quantity} ${i.unit} ${i.name}`).join(", ")}</p>
      {carrier && <p className="small muted" style={{ margin: 0 }}>Use by {formatSF(m.batch.spoilBy)} · fee {money(d.breakdown.tripCost)}</p>}
      {!carrier && <p className="small muted" style={{ margin: 0 }}>From {donor?.name} · use by {formatSF(m.batch.spoilBy)}</p>}
    </article>
  );
}
