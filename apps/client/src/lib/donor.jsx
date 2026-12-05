// Donor screens: demo data (accounts, menu, receivers, fleet) and the donor's logged surplus.
// Logged surplus is kept in Base44 by the direkt-donor function, per signed-in user. When that
// can't run (local preview, not signed in) it falls back to this browser and says so.
import { useCallback, useEffect, useState } from "react";
import { call, staticJson } from "@/lib/api";

let donorData = null;
export function useDonorData() {
  const [d, setD] = useState(donorData);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (donorData) return;
    staticJson("/data/donor.json")
      .then((x) => setD((donorData = x)))
      .catch((e) => setError(e.message));
  }, []);
  return { data: d, error };
}

const KEY = "direkt.surplusEntries";
const EVENT = "direkt:entries";
const readLocal = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
};
const writeLocal = (entries) => localStorage.setItem(KEY, JSON.stringify(entries));

let mode = null; // "cloud" once the function answered, "local" if it couldn't

export async function loadEntries() {
  try {
    const r = await call("direkt-donor", "list");
    mode = "cloud";
    return r.entries ?? [];
  } catch {
    mode = "local";
    return readLocal();
  }
}

export async function saveEntry(entry) {
  if (mode !== "local") {
    try {
      await call("direkt-donor", "save", { entry });
      mode = "cloud";
      window.dispatchEvent(new Event(EVENT));
      return "cloud";
    } catch {
      mode = "local";
    }
  }
  writeLocal([...readLocal().filter((e) => e.id !== entry.id), entry]);
  window.dispatchEvent(new Event(EVENT));
  return "local";
}

export async function removeEntry(id) {
  if (mode === "cloud") await call("direkt-donor", "remove", { id });
  else writeLocal(readLocal().filter((e) => e.id !== id));
  window.dispatchEvent(new Event(EVENT));
}

/** The donor's logged entries, kept fresh after every save. */
export function useEntries() {
  const [state, setState] = useState({ entries: [], mode: null, loading: true });
  const reload = useCallback(async () => {
    const entries = await loadEntries();
    setState({ entries, mode, loading: false });
  }, []);
  useEffect(() => {
    reload();
    window.addEventListener(EVENT, reload);
    return () => window.removeEventListener(EVENT, reload);
  }, [reload]);
  return { ...state, reload };
}

export function StorageNote({ mode }) {
  if (mode !== "local") return null;
  return (
    <p className="banner warn small">
      Saved in this browser only: the app couldn&rsquo;t reach your Direkt account (not signed in, or running as a local preview).
    </p>
  );
}

/** The ?query part of the hash route, e.g. #/plan?date=2026-12-05. */
export function hashQuery() {
  return new URLSearchParams(window.location.hash.split("?")[1] ?? "");
}

export const lb = (n) => `${Number(n).toLocaleString("en-US", { maximumFractionDigits: 1 })} lb`;
export const money = (n) => Number(n ?? 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const accountOf = (data, locationId) => data.accounts.find((a) => a.locationIds.includes(locationId));
export const shortName = (name) => name.replace(/ \(demo account\)$/, "");
