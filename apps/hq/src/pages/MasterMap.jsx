import { useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, Polyline, Popup, Tooltip, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { Basemap, MapStyles, usePrefersDark } from "@/components/dispatch/DispatchMap";
import { staticJson } from "@/lib/api";

// The master key: every SF food business, every receiver, our group's locations and tonight's routes.
// Pastel fills with a darker same-hue outline, matching the dispatch map's pins.
const COLORS = {
  restaurant: "#9aa7a2", // every other SF food business: quiet background dots
  ours: "#f7bd9c", // the group's locations (same peach as the dispatch map's donor pins)
  oursInk: "#9a4317",
  meal: "#a9c8f4",
  mealInk: "#24519c",
  pantry: "#a8dcbf",
  pantryInk: "#1f6b47",
  candidate: "#24519c",
  blocked: "#d9776b",
  blockedInk: "#9c2f22",
};

const isPantry = (r) => /pantry|food_bank|food bank/i.test(`${r.type} ${r.name}`);

function FlyTo({ target }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo([target.lat, target.lng], 17, { duration: 0.8 });
  }, [map, target]);
  return null;
}

export default function MasterMap() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [show, setShow] = useState({ restaurants: true, ours: true, receivers: true, candidates: false, routes: true });
  const [q, setQ] = useState("");
  const [target, setTarget] = useState(null);
  const dark = usePrefersDark();
  const ring = dark ? "#1a1d1e" : "#ffffff";

  useEffect(() => {
    Promise.all(["restaurants", "receivers", "group", "tonight"].map((n) => staticJson(`/data/${n}.json`)))
      .then(([r, rc, g, t]) => setData({ restaurants: r.restaurants, receivers: rc.receivers, candidates: rc.candidates, group: g, tonight: t.view, receiverNote: rc.note }))
      .catch((e) => setError(e.message));
  }, []);

  const ours = useMemo(() => new Set(data?.group.locationIds ?? []), [data]);
  const matches = useMemo(() => {
    if (!data || q.trim().length < 2) return [];
    const s = q.toLowerCase();
    return data.restaurants.filter((r) => r.n.toLowerCase().includes(s) || (r.a ?? "").toLowerCase().includes(s)).slice(0, 8);
  }, [data, q]);

  if (error) return <main className="page"><p className="error">Couldn&rsquo;t load map data: {error}</p></main>;
  if (!data) return <main className="page"><p className="muted">Loading map data…</p></main>;

  const groupLocs = data.restaurants.filter((r) => ours.has(r.id));
  const blocked = data.restaurants.filter((r) => r.sf === "blocked").length;
  const toggle = (k) => setShow((s) => ({ ...s, [k]: !s[k] }));
  const Layer = ({ k, color, hollow, label, count }) => (
    <label className="layer">
      <input type="checkbox" checked={show[k]} onChange={() => toggle(k)} />
      <span className="swatch" style={{ background: hollow ? "transparent" : color, borderColor: hollow ? color : "#fff" }} />
      <span>{label} <span className="muted">({count.toLocaleString()})</span></span>
    </label>
  );

  return (
    <div className="map-shell">
      <aside className="map-side">
        <h1>Master map</h1>
        <p className="small muted">Every place Direkt knows about, on one map. Internal only.</p>
        <Layer k="restaurants" color={COLORS.restaurant} label="SF food businesses (DataSF)" count={data.restaurants.length} />
        <Layer k="ours" color={COLORS.ours} label={`${data.group.name} locations`} count={groupLocs.length} />
        <Layer k="receivers" color={COLORS.meal} label="Receivers: meal programs, shelters, food bank" count={data.receivers.length} />
        <Layer k="candidates" color={COLORS.candidate} hollow label="Receiver candidates (DPH, unverified)" count={data.candidates.length} />
        <Layer k="routes" color="#6a4fd1" label="Tonight's routes (demo night)" count={data.tonight.routes.length} />
        <p className="small muted">Red outline: inspection closure in the last 12 months ({blocked}); prepared food from these is held back.</p>

        <h2>Find a restaurant</h2>
        <input type="search" placeholder="Name or address" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: "100%" }} aria-label="Find a restaurant" />
        <ul style={{ listStyle: "none", padding: 0, margin: "0.5rem 0" }}>
          {matches.map((r) => (
            <li key={r.id}>
              <button className="btn btn-outline" style={{ width: "100%", justifyContent: "flex-start", margin: "2px 0", fontWeight: 600 }} onClick={() => setTarget({ lat: r.la, lng: r.lo })}>
                {r.n} <span className="muted small">&nbsp;{r.nb}</span>
              </button>
            </li>
          ))}
        </ul>

        <h2>Tonight</h2>
        {data.tonight.routes.map((r) => (
          <p key={r.vehicleId} className="small" style={{ margin: "0.25rem 0" }}>
            <span className="swatch" style={{ display: "inline-block", background: r.color, verticalAlign: "middle", marginRight: 6 }} />
            {r.label}: {r.stops} stops, {r.miles} mi
          </p>
        ))}
        <p className="small muted">{data.receiverNote}</p>
      </aside>

      <div className={`map-main direkt-map${dark ? " is-dark" : ""}`}>
        <MapStyles />
        <MapContainer center={[37.7749, -122.4194]} zoom={13} preferCanvas style={{ height: "100%", width: "100%" }}>
          <Basemap dark={dark} />
          <FlyTo target={target} />

          {show.restaurants && data.restaurants.filter((r) => !ours.has(r.id)).map((r) => (
            <CircleMarker key={r.id} center={[r.la, r.lo]} radius={r.sf === "blocked" ? 3.5 : 2.6}
              pathOptions={r.sf === "blocked"
                ? { color: COLORS.blockedInk, weight: 1.2, fillColor: COLORS.blocked, fillOpacity: 0.6 }
                : { stroke: false, fillColor: COLORS.restaurant, fillOpacity: dark ? 0.55 : 0.45 }}>
              <Popup><b>{r.n}</b><br />{r.a}<br />{r.nb} · {r.s}{r.sf && r.sf !== "ok" ? ` · inspection: ${r.sf}` : ""}</Popup>
            </CircleMarker>
          ))}

          {show.routes && data.tonight.routes.map((r) => (
            [<Polyline key={`${r.vehicleId}-casing`} positions={r.positions} interactive={false} pathOptions={{ color: ring, weight: 7, opacity: 0.9, lineCap: "round", lineJoin: "round" }} />,
            <Polyline key={r.vehicleId} positions={r.positions} pathOptions={{ color: r.color, weight: 4, opacity: 0.95, lineCap: "round", lineJoin: "round", dashArray: r.straightLine ? "2 8" : undefined }}>
              <Tooltip sticky>{r.label} ({r.carrier}): {r.stops} stops, {r.miles} mi</Tooltip>
            </Polyline>]
          ))}
          {show.routes && data.tonight.pins.filter((p) => p.visits.length).map((p) => (
            <CircleMarker key={`stop-${p.id}`} center={[p.lat, p.lng]} radius={6} pathOptions={{ color: p.kind === "restaurant" ? COLORS.oursInk : p.kind === "pantry" ? COLORS.pantryInk : COLORS.mealInk, weight: 1.6, fillColor: p.color, fillOpacity: 1 }}>
              <Popup><b>{p.name}</b><br />{p.visits.map((v) => <div key={`${v.vehicleId}-${v.seq}`}>{v.eta} {v.type} · {v.vehicleLabel} · {v.lbs} lbs</div>)}</Popup>
            </CircleMarker>
          ))}

          {show.candidates && data.candidates.map((c) => (
            <CircleMarker key={c.id} center={[c.lat, c.lng]} radius={5} pathOptions={{ color: COLORS.candidate, weight: 1.3, dashArray: "2 3", fillColor: COLORS.meal, fillOpacity: 0.35 }}>
              <Popup><b>{c.name}</b><br />{c.address}<br />Candidate from DPH permits; hours and food rules not verified.</Popup>
            </CircleMarker>
          ))}

          {show.receivers && data.receivers.map((r) => (
            <CircleMarker key={r.id} center={[r.lat, r.lng]} radius={6.5} pathOptions={{ color: isPantry(r) ? COLORS.pantryInk : COLORS.mealInk, weight: 1.6, fillColor: isPantry(r) ? COLORS.pantry : COLORS.meal, fillOpacity: 1 }}>
              <Popup><b>{r.name}</b><br />{r.address}<br />{r.type}</Popup>
            </CircleMarker>
          ))}

          {show.ours && groupLocs.map((r) => (
            <CircleMarker key={`ours-${r.id}`} center={[r.la, r.lo]} radius={7.5} pathOptions={{ color: r.sf === "blocked" ? COLORS.blockedInk : COLORS.oursInk, weight: r.sf === "blocked" ? 2.5 : 1.8, fillColor: COLORS.ours, fillOpacity: 1 }}>
              <Popup><b>{r.n}</b> ({data.group.name})<br />{r.a}<br />inspection: {r.sf}</Popup>
            </CircleMarker>
          ))}
        </MapContainer>
      </div>
    </div>
  );
}
