import { lazy, Suspense } from "react";
import { Link, useRoute } from "@/lib/router";
import { AuthButton } from "@/lib/auth";
import Overview from "@/pages/Overview";
import Cfo from "@/pages/Cfo";
import Interest from "@/pages/Interest";

// Leaflet only loads on the map page.
const MasterMap = lazy(() => import("@/pages/MasterMap"));

export default function App() {
  const path = useRoute();
  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">Direkt <span className="tag">HQ</span></a>
        <nav className="nav" aria-label="HQ">
          <Link to="/">Overview</Link>
          <Link to="/cfo">CFO forecast</Link>
          <Link to="/map">Master map</Link>
          <Link to="/interest">Interest list</Link>
        </nav>
        <span className="spacer" />
        <span className="domain">Internal · not the client app</span>
        <AuthButton />
      </header>
      {path === "/cfo" ? (
        <Cfo />
      ) : path === "/interest" ? (
        <Interest />
      ) : path === "/map" ? (
        <Suspense fallback={<main className="page"><p className="muted">Loading map…</p></main>}>
          <MasterMap />
        </Suspense>
      ) : (
        <Overview />
      )}
    </>
  );
}
