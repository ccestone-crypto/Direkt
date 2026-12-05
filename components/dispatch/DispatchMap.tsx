// Dispatch map: restaurants, receivers and pantries as differently colored pins,
// with each vehicle's route drawn as a line between its stops.
//
// Leaflet touches `window` on import, so this module must never be server-rendered.
// Don't import it directly from a page; use one of the client-only entries:
//   Next.js:            ./DispatchMap.next.tsx  (dynamic(..., { ssr: false }))
//   Base44 / any React: ./DispatchMapClient.tsx (loads this after mount; Base44's default
//                       TanStack Start apps server-render). JSX copies for Base44: base44/web/.
// Works with react-leaflet v4 (React 18) and v5 (React 19).

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { PIN_STYLES, type DispatchPin, type DispatchView, type PinKind } from "../../lib/dispatch.ts";

export interface DispatchMapProps {
  view: DispatchView;
  height?: number | string;
  className?: string;
  /** Controlled focus: highlight one vehicle's route. Omit to let the map manage it. */
  focusedVehicleId?: string | null;
  onFocusVehicle?: (vehicleId: string | null) => void;
  tileUrl?: string;
  tileAttribution?: string;
}

const SF_CENTER: [number, number] = [37.7749, -122.4194];
const TEMP_LABEL = { cold: "cold ≤41°F", hot: "hot ≥135°F", ambient: "ambient" } as const;

export default function DispatchMap({
  view,
  height = 560,
  className,
  focusedVehicleId,
  onFocusVehicle,
  tileUrl = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
  tileAttribution = "&copy; OpenStreetMap contributors",
}: DispatchMapProps) {
  const [ownFocus, setOwnFocus] = useState<string | null>(null);
  const focus = focusedVehicleId !== undefined ? focusedVehicleId : ownFocus;
  const setFocus = (id: string | null) => {
    if (focusedVehicleId === undefined) setOwnFocus(id);
    onFocusVehicle?.(id);
  };
  const toggle = (id: string) => setFocus(focus === id ? null : id);

  const icons = useMemo(() => {
    const out = {} as Record<`${PinKind}:${0 | 1}`, L.DivIcon>;
    for (const kind of Object.keys(PIN_STYLES) as PinKind[]) {
      out[`${kind}:1`] = pinIcon(kind, false);
      out[`${kind}:0`] = pinIcon(kind, true);
    }
    return out;
  }, []);

  // Draw the focused route last so it sits on top.
  const routes = focus ? [...view.routes].sort((a, b) => Number(a.vehicleId === focus) - Number(b.vehicleId === focus)) : view.routes;

  return (
    <div className={className} style={{ position: "relative", height, width: "100%" }}>
      <MapContainer center={SF_CENTER} zoom={13} scrollWheelZoom style={{ height: "100%", width: "100%" }}>
        <TileLayer url={tileUrl} attribution={tileAttribution} maxZoom={19} />
        <FitBounds bounds={view.bounds} />

        {routes.map((r) => {
          const dim = focus !== null && focus !== r.vehicleId;
          return (
            <Polyline
              key={r.vehicleId}
              positions={r.positions}
              pathOptions={{
                color: r.color,
                weight: focus === r.vehicleId ? 7 : 5,
                opacity: dim ? 0.2 : 0.85,
                dashArray: r.straightLine ? "6 8" : undefined,
              }}
              eventHandlers={{ click: () => toggle(r.vehicleId) }}
            >
              <Tooltip sticky>
                <b>{r.label}</b> ({r.carrier}): {r.stops} stops, {r.miles} mi, {r.start.departAt}–{r.endAt}
                {r.straightLine ? " · straight-line estimate" : ""}
              </Tooltip>
            </Polyline>
          );
        })}

        {view.routes.map((r) => (
          <CircleMarker
            key={`start-${r.vehicleId}`}
            center={[r.start.lat, r.start.lng]}
            radius={6}
            pathOptions={{ color: "#fff", weight: 2, fillColor: r.color, fillOpacity: focus && focus !== r.vehicleId ? 0.3 : 1 }}
          >
            <Tooltip>
              <b>{r.label}</b> departs {r.start.label} at {r.start.departAt}
            </Tooltip>
          </CircleMarker>
        ))}

        {view.pins.map((p) => {
          const active = p.visits.length > 0 && (!focus || p.visits.some((v) => v.vehicleId === focus));
          return (
            <Marker key={p.id} position={[p.lat, p.lng]} icon={icons[`${p.kind}:${active ? 1 : 0}`]} zIndexOffset={active ? 500 : 0}>
              <Popup>
                <PinPopup pin={p} />
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>

      <Legend view={view} focus={focus} onToggle={toggle} />
    </div>
  );
}

function FitBounds({ bounds }: { bounds: DispatchView["bounds"] }) {
  const map = useMap();
  const key = bounds ? bounds.flat().join(",") : "";
  useEffect(() => {
    if (bounds) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
  }, [map, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function PinPopup({ pin }: { pin: DispatchPin }) {
  const style = PIN_STYLES[pin.kind];
  return (
    <div style={{ minWidth: 220, font: "13px/1.4 system-ui, sans-serif" }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: style.color, textTransform: "uppercase", letterSpacing: 0.4 }}>{style.label}</div>
      <div style={{ fontWeight: 600, fontSize: 14 }}>{pin.name}</div>
      <div style={{ color: "#555" }}>{pin.address}</div>
      {pin.visits.length === 0 ? (
        <div style={{ marginTop: 6, color: "#777" }}>No stops in this plan.</div>
      ) : (
        <ul style={{ margin: "6px 0 0", padding: 0, listStyle: "none" }}>
          {pin.visits.map((v) => (
            <li key={`${v.vehicleId}-${v.seq}`} style={{ padding: "4px 0", borderTop: "1px solid #eee" }}>
              <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: v.routeColor, marginRight: 6 }} />
              <b>{v.eta}</b> {v.type === "pickup" ? "pick up" : "drop off"} · {v.vehicleLabel} #{v.seq}
              <div style={{ color: "#555", marginLeft: 14 }}>
                {v.lbs} lbs {v.description} ({TEMP_LABEL[v.temp]}) · batch {v.batchId} · window {v.window}
              </div>
            </li>
          ))}
        </ul>
      )}
      {pin.instructions && <div style={{ marginTop: 6, fontStyle: "italic" }}>{pin.instructions}</div>}
    </div>
  );
}

function Legend({ view, focus, onToggle }: { view: DispatchView; focus: string | null; onToggle: (id: string) => void }) {
  const box: CSSProperties = {
    position: "absolute",
    top: 10,
    right: 10,
    zIndex: 1000, // above Leaflet panes and controls
    maxWidth: 260,
    maxHeight: "calc(100% - 20px)",
    overflow: "auto",
    background: "rgba(255,255,255,0.95)",
    color: "#111",
    borderRadius: 8,
    boxShadow: "0 1px 4px rgba(0,0,0,0.25)",
    padding: "8px 10px",
    font: "12px/1.4 system-ui, sans-serif",
  };
  return (
    <div style={box}>
      {(Object.keys(PIN_STYLES) as PinKind[]).map((k) => (
        <div key={k} style={{ display: "flex", alignItems: "center", gap: 6, margin: "2px 0" }}>
          <span dangerouslySetInnerHTML={{ __html: pinSvg(PIN_STYLES[k].color, PIN_STYLES[k].glyph, 14) }} />
          {PIN_STYLES[k].label}
        </div>
      ))}
      {view.routes.length > 0 && <div style={{ fontWeight: 600, margin: "8px 0 2px" }}>Routes</div>}
      {view.routes.map((r) => (
        <button
          key={r.vehicleId}
          type="button"
          onClick={() => onToggle(r.vehicleId)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            width: "100%",
            textAlign: "left",
            border: 0,
            borderRadius: 4,
            padding: "2px 4px",
            cursor: "pointer",
            font: "inherit",
            color: "inherit",
            background: focus === r.vehicleId ? "rgba(0,0,0,0.08)" : "transparent",
            opacity: focus && focus !== r.vehicleId ? 0.5 : 1,
          }}
        >
          <span style={{ width: 18, height: 4, borderRadius: 2, background: r.color, flex: "none" }} />
          <span>
            {r.label} · {r.stops} stops · {r.miles} mi
          </span>
        </button>
      ))}
      {view.unassigned.length > 0 && (
        <div style={{ marginTop: 8, padding: "4px 6px", background: "#fff4e5", border: "1px solid #f0b46c", borderRadius: 4 }}>
          <b>{view.unassigned.length} not routed</b>
          {view.unassigned.map((u) => (
            <div key={u.jobId} title={u.reason}>
              {u.batchId}: {u.lbs} lbs {u.description}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function pinIcon(kind: PinKind, dim: boolean): L.DivIcon {
  const { color, glyph } = PIN_STYLES[kind];
  return L.divIcon({
    className: "", // drop Leaflet's default white square
    html: `<div style="opacity:${dim ? 0.45 : 1}">${pinSvg(color, glyph, 30)}</div>`,
    iconSize: [30, 40],
    iconAnchor: [15, 40],
    popupAnchor: [0, -36],
  });
}

function pinSvg(color: string, glyph: string, width: number): string {
  const h = Math.round((width * 4) / 3);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 30 40" style="display:block">
<path d="M15 39C15 39 2 23.5 2 14.5a13 13 0 0 1 26 0C28 23.5 15 39 15 39z" fill="${color}" stroke="#fff" stroke-width="2.5"/>
<text x="15" y="19" text-anchor="middle" font-family="system-ui,sans-serif" font-size="12" font-weight="700" fill="#fff">${glyph}</text></svg>`;
}
