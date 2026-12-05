// Tiny hash router: #/path. No dependency, works on any static host.
import { useEffect, useState } from "react";

export function useRoute() {
  const get = () => (window.location.hash.replace(/^#/, "") || "/").split("?")[0];
  const [path, setPath] = useState(get);
  useEffect(() => {
    const on = () => setPath(get());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return path;
}

export function Link({ to, className, children }) {
  const active = (window.location.hash.replace(/^#/, "") || "/") === to;
  return (
    <a href={`#${to}`} className={`${className ?? ""}${active ? " active" : ""}`}>
      {children}
    </a>
  );
}
