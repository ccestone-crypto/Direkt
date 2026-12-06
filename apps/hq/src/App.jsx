import { lazy, Suspense } from "react";
import { Link, useRoute } from "@/lib/router";
import Overview from "@/pages/Overview";
import Cfo from "@/pages/Cfo";
import Interest from "@/pages/Interest";
import Upload from "@/pages/Upload";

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
          <Link to="/upload">Deduction engine</Link>
          <Link to="/cfo">CFO forecast</Link>
          <Link to="/map">Master map</Link>
        </nav>
        <span className="spacer" />
        <span className="domain">Direkt HQ · demo data</span>
      </header>
      {path === "/upload" ? (
        <Upload />
      ) : path === "/cfo" ? (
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
