// One day's plan for the donor and receiver screens: logged entries (or a demo day) through
// matching, routing and the dispatch view, using the same lib/ code as the rest of the repo.
import { useEffect, useMemo, useState } from "react";
import { entriesByDate, planDay } from "@/lib/direkt-web";
import { hashQuery } from "@/lib/donor";

const longDate = (ymd) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
export { longDate };

/** Route times are "HH:MM" from midnight of the service date and can run past 24:00. */
export function clock(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  const hour = h % 24;
  const label = `${hour % 12 || 12}:${String(m).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
  return h >= 24 ? `${label} next day` : label;
}

/** Days to choose from: each logged day, newest first, then the two demo days. */
export function useDaySources(data, entries) {
  return useMemo(() => {
    if (!data) return [];
    return [
      ...entriesByDate(entries).map(([date, list]) => ({
        key: `logged-${date}`,
        label: `Logged for ${longDate(date)} (${list.length} ${list.length === 1 ? "entry" : "entries"})`,
        entries: list,
      })),
      ...data.demos.map((d) => ({ key: d.key, label: d.label, entries: [d.entry] })),
    ];
  }, [data, entries]);
}

export function useDayPlan(data, sources) {
  const [key, setKey] = useState(null);
  // #/plan?date=YYYY-MM-DD (from the log screen) picks that day.
  useEffect(() => {
    if (key) return;
    const date = hashQuery().get("date");
    if (date && sources.some((s) => s.key === `logged-${date}`)) setKey(`logged-${date}`);
  }, [sources, key]);
  const source = sources.find((s) => s.key === key) ?? sources[0];
  const result = useMemo(() => {
    if (!data || !source) return null;
    try {
      const accounts = data.accounts.map((a) => ({ id: a.id, tax: a.tax, locationIds: a.locationIds }));
      const locations = data.accounts.flatMap((a) => a.locations);
      return { plan: planDay({ entries: source.entries, accounts, locations, receivers: data.receivers, fleet: data.fleet }) };
    } catch (e) {
      return { error: e.message };
    }
  }, [data, source]);
  return { source, setKey, result };
}

export function DayPicker({ sources, source, setKey, hasLogged }) {
  return (
    <div className="card day-picker">
      <label className="field">
        <span className="field-label">Day</span>
        <select value={source?.key ?? ""} onChange={(e) => setKey(e.target.value)}>
          {sources.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
      </label>
      {!hasLogged && <p className="small muted" style={{ margin: 0 }}>Nothing logged yet, so the demo days are shown.</p>}
    </div>
  );
}
