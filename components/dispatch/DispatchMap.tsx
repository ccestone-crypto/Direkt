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
import { CircleMarker, MapContainer, Marker, Pane, Polyline, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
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

// ---------- basemap + map chrome (shared with the HQ master map) ----------

/**
 * Quiet CARTO basemaps (OpenStreetMap data): muted streets so pins and routes carry
 * the color. Labels come as a separate layer drawn above route lines, below pins.
 */
export const BASEMAPS = {
  light: {
    base: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png",
    labels: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png",
  },
  dark: {
    base: "https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png",
    labels: "https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png",
  },
} as const;
export const BASEMAP_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';

/** Follows the page's theme: an explicit data-theme on <html> wins, otherwise the OS setting. */
export function usePrefersDark(): boolean {
  const read = () => {
    if (typeof window === "undefined") return false;
    const t = document.documentElement.getAttribute("data-theme");
    if (t === "dark") return true;
    if (t === "light") return false;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  };
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const update = () => setDark(read());
    mq?.addEventListener?.("change", update);
    const obs = new MutationObserver(update);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      mq?.removeEventListener?.("change", update);
      obs.disconnect();
    };
  }, []);
  return dark;
}

/**
 * Optional CARTO API key (paid plans). Tiles also load without one. Set VITE_CARTO_KEY at build
 * time in the Base44 apps, or window.DIREKT_CARTO_KEY anywhere. It's a client-side tile key, so
 * restrict it to your domains in the CARTO dashboard.
 */
export function cartoKey(): string | undefined {
  let key: string | undefined;
  try {
    key = (import.meta as any).env?.VITE_CARTO_KEY;
  } catch {}
  if (!key && typeof window !== "undefined") key = (window as any).DIREKT_CARTO_KEY;
  return key || undefined;
}

const withKey = (url: string, key?: string) => (key ? `${url}?key=${encodeURIComponent(key)}` : url);

/** Base tiles + a labels layer above the route lines. Use inside <MapContainer>. */
export function Basemap({ dark, tileUrl, attribution }: { dark: boolean; tileUrl?: string; attribution?: string }) {
  const key = cartoKey();
  const t = dark ? BASEMAPS.dark : BASEMAPS.light;
  const theme = { base: withKey(t.base, key), labels: withKey(t.labels, key) };
  return (
    <>
      <TileLayer key={`base-${dark}`} url={tileUrl ?? theme.base} attribution={attribution ?? BASEMAP_ATTRIBUTION} subdomains="abcd" maxZoom={20} />
      {!tileUrl && (
        <Pane name="labels" style={{ zIndex: 450, pointerEvents: "none" }}>
          <TileLayer key={`labels-${dark}`} url={theme.labels} subdomains="abcd" maxZoom={20} pane="labels" />
        </Pane>
      )}
    </>
  );
}

const CHROME_CSS = `
.direkt-map .leaflet-container{font-size:14px;line-height:1.45;font-family:inherit;background:#eef0ee}
.direkt-map.is-dark .leaflet-container{background:#1a1d1e}
.direkt-map .leaflet-control-zoom{border:0;border-radius:10px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,20,.12),0 2px 8px rgba(16,24,20,.10)}
.direkt-map .leaflet-control-zoom a{width:32px;height:32px;line-height:32px;font-size:18px;color:#26302c;background:#fff;border-bottom:1px solid #e6eae7}
.direkt-map .leaflet-control-zoom a:last-child{border-bottom:0}
.direkt-map .leaflet-control-zoom a:hover{background:#f3f5f4}
.direkt-map.is-dark .leaflet-control-zoom a{color:#e3e8e5;background:#262b2c;border-bottom-color:#333a3b}
.direkt-map.is-dark .leaflet-control-zoom a:hover{background:#2f3536}
.direkt-map .leaflet-control-attribution{font-size:10px;background:rgba(255,255,255,.72);color:#5c6662;border-radius:6px 0 0 0;padding:1px 6px}
.direkt-map.is-dark .leaflet-control-attribution{background:rgba(26,29,30,.72);color:#9aa5a0}
.direkt-map .leaflet-control-attribution a{color:inherit}
.direkt-map .leaflet-popup-content-wrapper{border-radius:12px;box-shadow:0 2px 6px rgba(16,24,20,.10),0 10px 28px rgba(16,24,20,.16);padding:2px}
.direkt-map .leaflet-popup-content{margin:12px 14px}
.direkt-map.is-dark .leaflet-popup-content-wrapper,.direkt-map.is-dark .leaflet-popup-tip{background:#23292a;color:#e3e8e5}
.direkt-map.is-dark .leaflet-popup-close-button{color:#9aa5a0}
.direkt-map .leaflet-tooltip{border:0;border-radius:8px;padding:6px 9px;box-shadow:0 2px 10px rgba(16,24,20,.18);color:#1d2522}
.direkt-map.is-dark .leaflet-tooltip{background:#23292a;color:#e3e8e5}
.direkt-map.is-dark .leaflet-tooltip-top:before{border-top-color:#23292a}
.direkt-map .direkt-pin{filter:drop-shadow(0 1px 1.5px rgba(16,24,20,.35));transition:opacity .15s}
@media (prefers-reduced-motion:reduce){.direkt-map .direkt-pin{transition:none}}
`;

/** Injects the map chrome styles once; give the map's wrapper `className="direkt-map"` (+ " is-dark"). */
export function MapStyles() {
  useEffect(() => {
    if (document.getElementById("direkt-map-css")) return;
    const el = document.createElement("style");
    el.id = "direkt-map-css";
    el.textContent = CHROME_CSS;
    document.head.appendChild(el);
  }, []);
  return null;
}
const TEMP_LABEL = { cold: "cold ≤41°F", hot: "hot ≥135°F", ambient: "ambient" } as const;

export default function DispatchMap({
  view,
  height = 560,
  className,
  focusedVehicleId,
  onFocusVehicle,
  tileUrl,
  tileAttribution,
}: DispatchMapProps) {
  const dark = usePrefersDark();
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
    <div className={`direkt-map${dark ? " is-dark" : ""}${className ? ` ${className}` : ""}`} style={{ position: "relative", height, width: "100%", borderRadius: 12, overflow: "hidden" }}>
      <MapStyles />
      <MapContainer center={SF_CENTER} zoom={13} scrollWheelZoom style={{ height: "100%", width: "100%" }}>
        <Basemap dark={dark} tileUrl={tileUrl} attribution={tileAttribution} />
        <FitBounds bounds={view.bounds} />

        {routes.map((r) => {
          const dim = focus !== null && focus !== r.vehicleId;
          const w = focus === r.vehicleId ? 6 : 4;
          return [
            // Thin casing under each line keeps it crisp over streets and other routes.
            <Polyline
              key={`${r.vehicleId}-casing`}
              positions={r.positions}
              interactive={false}
              pathOptions={{ color: dark ? "#111516" : "#ffffff", weight: w + 3, opacity: dim ? 0.15 : 0.9, lineCap: "round", lineJoin: "round" }}
            />,
            <Polyline
              key={r.vehicleId}
              positions={r.positions}
              pathOptions={{
                color: r.color,
                weight: w,
                opacity: dim ? 0.25 : 0.95,
                lineCap: "round",
                lineJoin: "round",
                dashArray: r.straightLine ? "2 8" : undefined,
              }}
              eventHandlers={{ click: () => toggle(r.vehicleId) }}
            >
              <Tooltip sticky>
                <b>{r.label}</b> ({r.carrier}): {r.stops} stops, {r.miles} mi, {r.start.departAt}–{r.endAt}
                {r.straightLine ? " · straight-line estimate" : ""}
              </Tooltip>
            </Polyline>,
          ];
        })}

        {view.routes.map((r) => (
          <CircleMarker
            key={`start-${r.vehicleId}`}
            center={[r.start.lat, r.start.lng]}
            radius={5}
            pathOptions={{ color: r.color, weight: 3, fillColor: dark ? "#1a1d1e" : "#ffffff", fillOpacity: 1, opacity: focus && focus !== r.vehicleId ? 0.3 : 1 }}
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

      <Legend view={view} focus={focus} onToggle={toggle} dark={dark} />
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
    <div style={{ minWidth: 220, fontSize: 14, lineHeight: 1.4, fontFamily: "inherit" }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: style.ink, textTransform: "uppercase", letterSpacing: 0.4 }}>{style.label}</div>
      <div style={{ fontWeight: 600, fontSize: 14 }}>{pin.name}</div>
      <div style={{ opacity: 0.72 }}>{pin.address}</div>
      {pin.visits.length === 0 ? (
        <div style={{ marginTop: 6, opacity: 0.65 }}>No stops in this plan.</div>
      ) : (
        <ul style={{ margin: "6px 0 0", padding: 0, listStyle: "none" }}>
          {pin.visits.map((v) => (
            <li key={`${v.vehicleId}-${v.seq}`} style={{ padding: "6px 0", borderTop: "1px solid rgba(127,140,134,0.25)" }}>
              <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: v.routeColor, marginRight: 6 }} />
              <b>{v.eta}</b> {v.type === "pickup" ? "pick up" : "drop off"} · {v.vehicleLabel} #{v.seq}
              <div style={{ opacity: 0.72, marginLeft: 14 }}>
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

function Legend({ view, focus, onToggle, dark }: { view: DispatchView; focus: string | null; onToggle: (id: string) => void; dark: boolean }) {
  const ink = dark ? "#e3e8e5" : "#1d2522";
  const muted = dark ? "#9aa5a0" : "#5c6662";
  const box: CSSProperties = {
    position: "absolute",
    top: 12,
    right: 12,
    zIndex: 1000, // above Leaflet panes and controls
    width: 240,
    maxWidth: "calc(100% - 24px)",
    maxHeight: "calc(100% - 24px)",
    overflow: "auto",
    background: dark ? "rgba(35,41,42,0.94)" : "rgba(255,255,255,0.94)",
    backdropFilter: "blur(6px)",
    color: ink,
    borderRadius: 12,
    boxShadow: "0 1px 2px rgba(16,24,20,.10), 0 6px 20px rgba(16,24,20,.14)",
    padding: "10px 12px",
    fontSize: 13,
    lineHeight: 1.45,
    fontFamily: "inherit",
  };
  const heading: CSSProperties = { fontSize: 10.5, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: muted, margin: "0 0 4px" };
  return (
    <div style={box}>
      <div style={heading}>Map key</div>
      {(Object.keys(PIN_STYLES) as PinKind[]).map((k) => (
        <div key={k} style={{ display: "flex", alignItems: "center", gap: 8, margin: "3px 0" }}>
          <span dangerouslySetInnerHTML={{ __html: pinSvg(PIN_STYLES[k].color, PIN_STYLES[k].glyph, 14, PIN_STYLES[k].ink) }} />
          {PIN_STYLES[k].label}
        </div>
      ))}
      {view.routes.length > 0 && <div style={{ ...heading, margin: "10px 0 4px" }}>Routes · tap to focus</div>}
      {view.routes.map((r) => (
        <button
          key={r.vehicleId}
          type="button"
          onClick={() => onToggle(r.vehicleId)}
          aria-pressed={focus === r.vehicleId}
          style={{
            display: "grid",
            gridTemplateColumns: "20px 1fr",
            alignItems: "center",
            gap: 8,
            width: "100%",
            textAlign: "left",
            border: 0,
            borderRadius: 8,
            padding: "4px 6px",
            margin: "1px 0",
            cursor: "pointer",
            font: "inherit",
            color: "inherit",
            background: focus === r.vehicleId ? (dark ? "rgba(255,255,255,0.08)" : "rgba(16,24,20,0.06)") : "transparent",
            opacity: focus && focus !== r.vehicleId ? 0.5 : 1,
          }}
        >
          <span style={{ height: 4, borderRadius: 2, background: r.color, boxShadow: `0 0 0 1.5px ${dark ? "#111516" : "#fff"}` }} />
          <span style={{ minWidth: 0 }}>
            <span style={{ fontWeight: 600 }}>{r.label}</span>
            <span style={{ color: muted }}> · {r.stops} stops · {r.miles} mi</span>
          </span>
        </button>
      ))}
      {view.unassigned.length > 0 && (
        <div style={{ marginTop: 10, padding: "6px 8px", background: dark ? "rgba(232,176,97,0.12)" : "#fdf3e4", color: dark ? "#e8c48f" : "#8a4b0f", borderRadius: 8 }}>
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
  const { color, glyph, ink } = PIN_STYLES[kind];
  return L.divIcon({
    className: "", // drop Leaflet's default white square
    html: `<div class="direkt-pin" style="opacity:${dim ? 0.4 : 1}">${pinSvg(color, glyph, 24, ink)}</div>`,
    iconSize: [24, 32],
    iconAnchor: [12, 31],
    popupAnchor: [0, -28],
  });
}

function pinSvg(color: string, glyph: string, width: number, ink = "#ffffff"): string {
  const h = Math.round((width * 4) / 3);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 30 40" style="display:block">
<path d="M15 38.5C15 38.5 3 24 3 14.6a12 12 0 0 1 24 0C27 24 15 38.5 15 38.5z" fill="${color}" stroke="${ink}" stroke-width="1.6" stroke-opacity=".85"/>
<circle cx="15" cy="14.6" r="7.4" fill="#fff" fill-opacity=".55"/>
<text x="15" y="18.6" text-anchor="middle" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="11" font-weight="700" fill="${ink}" letter-spacing=".2">${glyph}</text></svg>`;
}
