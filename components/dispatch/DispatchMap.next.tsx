"use client";
// Next.js entry for the dispatch map. Leaflet breaks under server rendering
// (it reads `window` on import), so the map loads on the client only.
// `ssr: false` is only allowed inside a client component, hence "use client".

import dynamic from "next/dynamic";
import type { DispatchMapProps } from "./DispatchMap.tsx";

const DispatchMap = dynamic<DispatchMapProps>(() => import("./DispatchMap.tsx"), {
  ssr: false,
  loading: () => (
    <div style={{ height: 560, display: "grid", placeItems: "center", background: "#f3f4f6", color: "#555", borderRadius: 8 }}>
      Loading dispatch map…
    </div>
  ),
});

export default DispatchMap;
export type { DispatchMapProps };
