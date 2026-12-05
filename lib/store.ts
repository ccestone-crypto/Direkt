/**
 * Browser-side store for logged surplus. A stand-in for a database: Step 6
 * reads these entries to run matching and dispatch.
 */
import type { SurplusEntry } from "@/lib/types";

const KEY = "direkt.surplusEntries";

export function loadEntries(): SurplusEntry[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as SurplusEntry[];
  } catch {
    return [];
  }
}

export function saveEntry(entry: SurplusEntry): void {
  const entries = loadEntries().filter((e) => e.id !== entry.id);
  entries.push(entry);
  window.localStorage.setItem(KEY, JSON.stringify(entries));
  window.dispatchEvent(new CustomEvent("direkt:entries"));
}
