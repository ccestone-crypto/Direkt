import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import LogSurplus from "@/pages/LogSurplus";
import Receiving from "@/pages/Receiving";
import Records from "@/pages/Records";
import { Link, useRoute } from "@/lib/router";
import { callSignedIn, staticJson } from "@/lib/api";
import { AuthButton, setSignedOutHandler, signIn } from "@/lib/auth";
import Interest from "@/pages/Interest";

// Public visitors who reach a members-only page go to the interest form, not a login screen.
setSignedOutHandler(() => {
  if (window.location.hash !== "#/interest") window.location.hash = "#/interest";
});

// Leaflet only loads on the pickup plan.
const PickupPlan = lazy(() => import("@/pages/PickupPlan"));

const demo = (action, payload) => callSignedIn("direkt-demo", action, payload);

// Polls a role's view so all three portals update as the others act.
function useView(role, id) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    if (!id) return;
    try {
      setView(await demo("view", { role, id }));
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, [role, id]);
  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);
  return { view, error, reload: load };
}

function useSites() {
  const [d, setD] = useState(null);
  useEffect(() => { staticJson("/data/sites.json").then(setD).catch(() => setD({ sites: [], vehicles: [] })); }, []);
  return d;
}

function Picker({ label, value, onChange, options }) {
  return (
    <label className="row" style={{ marginBottom: "1rem" }}>
      <span style={{ fontWeight: 600 }}>{label}</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">Choose…</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name ?? o.label}</option>)}
      </select>
    </label>
  );
}

function Status({ o }) {
  return <span className={`status${o.status === "delivered" ? " done" : ""}`}>{o.status.replaceAll("_", " ")}</span>;
}

function Home() {
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const r = await demo("reset");
      setMsg(`Tonight is planned: ${r.offers} offers posted to drivers.`);
    } catch (e) {
      setMsg(`Couldn't start: ${e.message}`);
    }
    setBusy(false);
  };
  return (
    <main className="page">
      <h1>Direkt</h1>
      <p className="lede">Surplus food, moved tonight. Restaurants hand it off, drivers carry it, food programs receive it, and every step is verified.</p>
      <h2>Donors</h2>
      <div className="grid">
        <a className="card" href="#/log" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Log surplus</h2><p className="muted">Restaurants and grocers: log what&rsquo;s left and see the deduction for each item.</p></a>
        <a className="card" href="#/plan" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Pickup plan</h2><p className="muted">Where each batch goes, which vehicle takes it, on a map.</p></a>
        <a className="card" href="#/records" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Donation records</h2><p className="muted">Every donation, plus Form 8283 and SB 1383 files for the year.</p></a>
      </div>
      <h2>Receivers</h2>
      <div className="grid">
        <a className="card" href="#/receiving" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Receiving</h2><p className="muted">Food programs, the food bank and carriers like ExtraFood: what&rsquo;s coming, and how it gets to you.</p></a>
      </div>
      <h2>Tonight&rsquo;s handoffs</h2>
      <div className="grid">
        <a className="card" href="#/restaurant" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Restaurant</h2><p className="muted">Supply: tonight&rsquo;s pickups, and the driver&rsquo;s code to release food.</p></a>
        <a className="card" href="#/program" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Food program</h2><p className="muted">Demand: what&rsquo;s coming, when, and the PIN that confirms delivery.</p></a>
        <a className="card" href="#/driver" style={{ textDecoration: "none", color: "inherit" }}><h2 style={{ marginTop: 0 }}>Driver</h2><p className="muted">Transport: offers, your trip, and each stop.</p></a>
      </div>
      <h2>Demo night</h2>
      <p className="banner demo">Demo: a synthetic night (the routing test scenario). No real food moves.</p>
      <div className="row">
        <button className="btn btn-primary" onClick={start} disabled={busy}>{busy ? "Planning…" : "Start tonight's demo"}</button>
        {msg && <span>{msg}</span>}
      </div>
      <p className="small muted">Open the three portals in separate tabs (or on three phones) and play each part.</p>
    </main>
  );
}

function Restaurant() {
  const sites = useSites();
  const [site, setSite] = useState(null);
  const { view, error, reload } = useView("restaurant", site);
  const [codes, setCodes] = useState({});
  const [msg, setMsg] = useState({});
  const submit = async (o) => {
    const r = await demo("handoff", { orderId: o.id, code: codes[o.id] ?? "" }).catch((e) => ({ ok: false, error: e.message }));
    setMsg((m) => ({ ...m, [o.id]: r.ok ? "Code verified. Food released." : r.error }));
    reload();
  };
  return (
    <main className="page">
      <h1>Restaurant</h1>
      <Picker label="Location" value={site} onChange={setSite} options={(sites?.sites ?? []).filter((s) => s.kind === "supplier")} />
      {error && <p className="error">{error}</p>}
      {site && view?.orders?.length === 0 && <p className="muted">No pickups yet. Once a driver accepts tonight&rsquo;s offer, it shows here.</p>}
      {view?.orders?.map((o) => (
        <section key={o.id} className="card order">
          <div className="order-head"><strong>{o.orderNumber}</strong><Status o={o} /></div>
          <div>{o.lbs} lbs {o.description} · <span className="pill">{o.temp}</span> → {o.dropoff.name}</div>
          <div className="small muted">{o.vehicleLabel} ({o.carrier}) · pickup ETA {o.pickup.eta}</div>
          <div className="next">{o.next}</div>
          {["assigned", "driver_arrived_pickup"].includes(o.status) && (
            <div className="row">
              <input aria-label={`Driver's code for ${o.orderNumber}`} placeholder="Driver's 6-character code" value={codes[o.id] ?? ""} onChange={(e) => setCodes((c) => ({ ...c, [o.id]: e.target.value }))} />
              <button className="btn btn-primary" onClick={() => submit(o)}>Release food</button>
            </div>
          )}
          {msg[o.id] && <div className={msg[o.id].startsWith("Code verified") ? "" : "error"}>{msg[o.id]}</div>}
        </section>
      ))}
    </main>
  );
}

function Program() {
  const sites = useSites();
  const [site, setSite] = useState(null);
  const { view, error } = useView("receiver", site);
  return (
    <main className="page">
      <h1>Food program</h1>
      <Picker label="Program" value={site} onChange={setSite} options={(sites?.sites ?? []).filter((s) => s.kind === "receiver")} />
      {error && <p className="error">{error}</p>}
      {site && view?.orders?.length === 0 && <p className="muted">Nothing on the way yet.</p>}
      {view?.orders?.map((o) => (
        <section key={o.id} className="card order">
          <div className="order-head"><strong>{o.orderNumber}</strong><Status o={o} /></div>
          <div>{o.lbs} lbs {o.description} · <span className="pill">{o.temp}</span> from {o.pickup.name}</div>
          <div className="small muted">Arriving ~{o.dropoff.eta} · {o.vehicleLabel}</div>
          <div className="next">{o.next}</div>
          {o.dropoffPin && (
            <div><span className="small muted">Delivery PIN (give it to the driver once the food is in your hands)</span><div className="code">{o.dropoffPin}</div></div>
          )}
        </section>
      ))}
    </main>
  );
}

function Driver() {
  const sites = useSites();
  const [veh, setVeh] = useState(null);
  const { view, error, reload } = useView("driver", veh);
  const [form, setForm] = useState({});
  const [msg, setMsg] = useState(null);
  const act = async (action, payload) => {
    try {
      const r = await demo(action, payload);
      setMsg(r?.ok === false ? r.error : null);
    } catch (e) {
      setMsg(e.message);
    }
    reload();
  };
  const f = (id, k) => form[id]?.[k] ?? "";
  const setF = (id, k, v) => setForm((s) => ({ ...s, [id]: { ...s[id], [k]: v } }));
  return (
    <main className="page">
      <h1>Driver</h1>
      <Picker label="Vehicle" value={veh} onChange={setVeh} options={sites?.vehicles ?? []} />
      {error && <p className="error">{error}</p>}
      {msg && <p className="error">{msg}</p>}
      {view?.offers?.filter((o) => o.status === "offered").map((o) => (
        <section key={o.id} className="card order">
          <div className="order-head"><strong>New offer</strong><span className="pill">{o.route.stops} stops</span></div>
          <div>{o.route.miles} mi · about {Math.round(o.route.minutes)} min · starts {o.route.start.label} at {o.route.start.departAt}</div>
          <div className="row"><button className="btn btn-primary" onClick={() => act("accept", { offerId: o.id })}>Accept</button></div>
        </section>
      ))}
      {veh && view && !view.offers?.length && <p className="muted">No offers for this vehicle. Start tonight&rsquo;s demo from the home page.</p>}
      {view?.orders?.map((o) => (
        <section key={o.id} className="card order">
          <div className="order-head"><strong>{o.orderNumber}</strong><Status o={o} /></div>
          <div>{o.lbs} lbs {o.description} · <span className="pill">{o.temp}</span></div>
          <div className="small muted">{o.pickup.name} ({o.pickup.eta}) → {o.dropoff.name} ({o.dropoff.eta})</div>
          <div className="next">{o.next}</div>
          {o.status === "assigned" && <div className="row"><button className="btn btn-outline" onClick={() => act("arrive", { orderId: o.id, where: "pickup" })}>I&rsquo;m at the restaurant</button></div>}
          {o.pickupCode && <div><span className="small muted">Show this code to restaurant staff</span><div className="code">{o.pickupCode}</div></div>}
          {o.status === "handed_off" && (
            <div className="row">
              <input placeholder="Weighed lbs" inputMode="decimal" value={f(o.id, "lbs")} onChange={(e) => setF(o.id, "lbs", e.target.value)} aria-label="Weighed pounds" />
              <input placeholder="Food temp °F" inputMode="decimal" value={f(o.id, "tempF")} onChange={(e) => setF(o.id, "tempF", e.target.value)} aria-label="Food temperature" />
              <button className="btn btn-primary" disabled={!f(o.id, "lbs")} onClick={() => act("pickup", { orderId: o.id, lbs: f(o.id, "lbs"), tempF: f(o.id, "tempF") })}>Confirm pickup</button>
            </div>
          )}
          {o.status === "picked_up" && <div className="row"><button className="btn btn-outline" onClick={() => act("arrive", { orderId: o.id, where: "dropoff" })}>I&rsquo;m at the food program</button></div>}
          {o.status === "driver_arrived_dropoff" && (
            <div className="row">
              <input placeholder="Delivery PIN" inputMode="numeric" value={f(o.id, "pin")} onChange={(e) => setF(o.id, "pin", e.target.value)} aria-label="Delivery PIN" />
              <input placeholder="Received by (name)" value={f(o.id, "signedBy")} onChange={(e) => setF(o.id, "signedBy", e.target.value)} aria-label="Received by" />
              <button className="btn btn-primary" disabled={!f(o.id, "pin") || !f(o.id, "signedBy")} onClick={() => act("dropoff", { orderId: o.id, pin: f(o.id, "pin"), signedBy: f(o.id, "signedBy") })}>Complete delivery</button>
            </div>
          )}
        </section>
      ))}
    </main>
  );
}

export default function App() {
  const path = useRoute();
  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">Direkt</a>
        <nav className="nav" aria-label="Portals">
          <Link to="/log">Log surplus</Link>
          <Link to="/plan">Pickup plan</Link>
          <Link to="/records">Records</Link>
          <Link to="/receiving">Receiving</Link>
          <Link to="/restaurant">Restaurant</Link>
          <Link to="/program">Food program</Link>
          <Link to="/driver">Driver</Link>
        </nav>
        <span className="spacer" />
        <AuthButton signedOut={<a className="btn btn-primary" href="#/interest">Register interest</a>} />
      </header>
      {path === "/log" ? <LogSurplus /> : path === "/plan" ? (
        <Suspense fallback={<main className="page"><p className="muted">Loading map…</p></main>}><PickupPlan /></Suspense>
      ) : path === "/records" ? <Records /> : path === "/receiving" ? <Receiving /> : path === "/restaurant" ? <Restaurant /> : path === "/program" ? <Program /> : path === "/driver" ? <Driver /> : path === "/interest" ? <Interest /> : <Home />}
      <footer className="site-foot">
        <span>Direkt · San Francisco food recovery</span>
        <button className="linkish small" onClick={signIn}>Staff sign in</button>
      </footer>
    </>
  );
}
