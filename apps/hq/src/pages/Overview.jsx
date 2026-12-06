import { useEffect, useState } from "react";
import { staticJson, usd } from "@/lib/api";

export default function Overview() {
  const [d, setD] = useState(null);
  useEffect(() => {
    Promise.all([staticJson("/data/group.json"), staticJson("/data/cfo-snapshot.json"), staticJson("/data/restaurants.json"), staticJson("/data/tonight.json")])
      .then(([g, s, r, t]) => setD({ g, fc: s.forecast, n: r.restaurants.length, tonight: t.view }))
      .catch(() => setD({}));
  }, []);
  return (
    <main className="page">
      <h1>Direkt HQ</h1>
      <p className="lede">
        The operations side of Direkt: the deduction engine for uploaded files, the CFO&rsquo;s deduction forecast and the master map.
        Restaurants, food programs and drivers use the separate client app on its own domain.
      </p>
      {d?.fc && (
        <div className="grid">
          <a className="card stat" href="#/upload" style={{ textDecoration: "none", color: "inherit" }}>
            <span>Deduction engine</span><strong>Upload a file</strong>
            <span>Itemized deductions, matching and routes for a CSV of surplus or an SB 1383 report</span>
          </a>
          <a className="card stat" href="#/cfo" style={{ textDecoration: "none", color: "inherit" }}>
            <span>Projected deduction, next 12 months</span><strong>{usd(d.fc.total.p50)}</strong>
            <span>{usd(d.fc.total.p10)}–{usd(d.fc.total.p90)} · {d.g.name}</span>
          </a>
          <a className="card stat" href="#/map" style={{ textDecoration: "none", color: "inherit" }}>
            <span>On the master map</span><strong>{d.n.toLocaleString()} businesses</strong>
            <span>{d.tonight.routes.length} routes tonight (demo night)</span>
          </a>
        </div>
      )}
      <h2>What lives where</h2>
      <div className="table-wrap card">
        <table>
          <thead><tr><th>App</th><th>Who</th><th>What</th></tr></thead>
          <tbody>
            <tr><th>Direkt HQ (this app, public)</th><td>Direkt staff, a client&rsquo;s CFO, anyone with the link</td><td>Deduction engine on uploaded files, CFO forecast, master map of every restaurant, receiver and route</td></tr>
            <tr><th>Direkt (client app, public)</th><td>Restaurants, food programs, drivers</td><td>Supply: tonight&rsquo;s pickups and handoff codes. Demand: incoming food and delivery PINs. Transport: offers, trips, stops.</td></tr>
          </tbody>
        </table>
      </div>
    </main>
  );
}
