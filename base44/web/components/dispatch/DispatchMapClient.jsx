import { lazy, Suspense, useEffect, useState } from "react";
const DispatchMap = lazy(() => import("./DispatchMap"));
function DispatchMapClient(props) {
  const { fallback, ...mapProps } = props;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const placeholder = fallback ?? <div
    style={{
      height: mapProps.height ?? 560,
      display: "grid",
      placeItems: "center",
      background: "#f3f4f6",
      color: "#555",
      borderRadius: 8
    }}
  >
      Loading dispatch map…
    </div>;
  if (!mounted) return <>{placeholder}</>;
  return <Suspense fallback={placeholder}>
      <DispatchMap {...mapProps} />
    </Suspense>;
}
export {
  DispatchMapClient as default
};
