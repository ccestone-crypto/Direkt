// Client-only dispatch map for any React app: Base44 (TanStack Start, which server-renders,
// or older React Router apps), Vite, Remix, or Next.js.
// Leaflet reads `window` when it's imported, so the map module is only loaded after the
// component mounts in the browser. The server (and the first client render) shows `fallback`.

import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { DispatchMapProps } from "./DispatchMap";

const DispatchMap = lazy(() => import("./DispatchMap"));

export default function DispatchMapClient(props: DispatchMapProps & { fallback?: ReactNode }) {
  const { fallback, ...mapProps } = props;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const placeholder = fallback ?? (
    <div
      style={{
        height: mapProps.height ?? 560,
        display: "grid",
        placeItems: "center",
        background: "#f3f4f6",
        color: "#555",
        borderRadius: 8,
      }}
    >
      Loading dispatch map…
    </div>
  );
  if (!mounted) return <>{placeholder}</>;
  return (
    <Suspense fallback={placeholder}>
      <DispatchMap {...mapProps} />
    </Suspense>
  );
}

export type { DispatchMapProps };
