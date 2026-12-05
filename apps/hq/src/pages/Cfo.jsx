import { useEffect, useState } from "react";
import { call, downloadText, staticJson, usd } from "@/lib/api";

// CFO forecast: next 12 months of deductions per location (p10–p90) and this tax year against the 15% limit.
// Live from the direkt-dispatch function; falls back to the snapshot built with the app.
// The demo accounts (restaurant group, grocery account); each has its own group, history and snapshot files.
const FALLBACK_ACCOUNTS = [{ id: "bay-table", name: "Bay Table Group", channel: "restaurant", suffix: "" }];

export default function Cfo() {
  const [state, setState] = useState({ loading: true });
  const [accounts, setAccounts] = useState(FALLBACK_ACCOUNTS);
  const [accountId, setAccountId] = useState(FALLBACK_ACCOUNTS[0].id);
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];

  useEffect(() => {
    staticJson("/data/accounts.json").then((d) => setAccounts(d.accounts)).catch(() => {});
  }, []);

  useEffect(() => {
    let off = false;
    const sfx = account.suffix;
    setState({ loading: true });
    (async () => {
      try {
        const [group, history] = await Promise.all([staticJson(`/data/group${sfx}.json`), staticJson(`/data/history${sfx}.json`)]);
        try {
          const fc = await call("direkt-dispatch", "cfoForecast", { history, donor: group.donor, locations: group.locations });
          if (!off) setState({ fc, group, source: "live" });
        } catch (err) {
          const snap = await staticJson(`/data/cfo-snapshot${sfx}.json`);
          if (!off) setState({ fc: snap.forecast, group, source: "snapshot", reason: err.message, builtAt: snap.builtAt });
        }
      } catch (err) {
        if (!off) setState({ error: err.message });
      }
    })();
    return () => { off = true; };
  }, [account.suffix]);

  const switcher = accounts.length > 1 && (
    <div className="row" role="tablist" aria-label="Account" style={{ marginBottom: "1rem" }}>
      {accounts.map((a) => (
        <button key={a.id} role="tab" aria-selected={a.id === account.id} className={`btn ${a.id === account.id ? "btn-primary" : "btn-outline"}`} onClick={() => setAccountId(a.id)}>
          {a.name} <span style={{ fontWeight: 400 }}>({a.channel === "grocery" ? "grocery" : "restaurants"})</span>
        </button>
      ))}
    </div>
  );

  if (state.loading && !state.fc && !state.error) return <main className="page"><h1>CFO forecast</h1>{switcher}<p className="muted">Running the forecast…</p></main>;
  if (state.error) return <main className="page"><h1>CFO forecast</h1>{switcher}<p className="error">Couldn&rsquo;t load the forecast: {state.error}</p></main>;
  const { fc, group } = state;
  const ty = fc.taxYear;
  const max = Math.max(...fc.locations.map((l) => l.range.p90), 1);

  const csv = () => {
    const rows = [["location", "p10", "p50", "p90", "nights_forecast", "nights_without_history"],
      ...fc.locations.map((l) => [l.name, l.range.p10, l.range.p50, l.range.p90, l.nightsForecast, l.nightsWithoutHistory]),
      ["TOTAL", fc.total.p10, fc.total.p50, fc.total.p90, "", fc.nightsWithoutHistory]];
    downloadText(`${account.id}-cfo-forecast-${fc.horizon.from}.csv`, rows.map((r) => r.map((c) => (/[",]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n");
  };

  return (
    <main className="page">
      {fc.demo && <p className="banner demo">Demo data: forecast from a synthetic donation history. Not a forecast for any real business.</p>}
      {state.source === "snapshot" && (
        <p className="banner warn">Showing the snapshot built with the app ({new Date(state.builtAt).toLocaleString()}), because the live forecast didn&rsquo;t run: {state.reason}</p>
      )}
      <h1>CFO forecast</h1>
      {switcher}
      <p className="lede">{group.name}: {fc.locations.length} locations. Learned from {fc.history.days} days of donations ({fc.history.from} to {fc.history.to}), with weekday patterns, holidays and how often each location actually donates.</p>

      <section className="card">
        <p className="muted" style={{ margin: 0, fontWeight: 600 }}>Projected deduction, next 12 months ({fc.horizon.from} to {fc.horizon.to})</p>
        <p className="hero">{usd(fc.total.p50)}</p>
        <p className="range">Likely range {usd(fc.total.p10)} to {usd(fc.total.p90)} (p10–p90) · simple run-rate check {usd(fc.runRate)}</p>
      </section>

      <h2>Tax year {ty.year}</h2>
      <div className="grid">
        <div className="card stat"><span>Recorded so far{ty.recordedFrom ? ` (since ${ty.recordedFrom})` : ""}</span><strong>{usd(ty.recorded)}</strong></div>
        <div className="card stat"><span>Rest of {ty.year}, forecast</span><strong>{usd(ty.restOfYear.p50)}</strong><span>{usd(ty.restOfYear.p10)}–{usd(ty.restOfYear.p90)}</span></div>
        <div className="card stat"><span>15% limit</span><strong>{usd(ty.outlook.cap.limit)}</strong><span>room left {usd(ty.outlook.capHeadroom)}</span></div>
        <div className="card stat"><span>Deductible this year</span><strong>{usd(ty.outlook.cap.allowed)}</strong></div>
        <div className="card stat"><span>Est. tax savings</span><strong>{usd(ty.savings.total)}</strong><span>federal {usd(ty.savings.federal)} + California {usd(ty.savings.california)}</span></div>
      </div>
      <p className="small muted">California doesn&rsquo;t allow the enhanced deduction for corporations, only the food&rsquo;s cost, so its share of the savings is small.</p>

      <h2>Next 12 months by location</h2>
      <div className="card">
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 2 }} aria-label="Projected deduction by location">
          {fc.locations.map((l) => (
            <li key={l.locationId} className="bar" title={`${l.name}: ${usd(l.range.p50)} likely, ${usd(l.range.p10)}–${usd(l.range.p90)}`}>
              <span className="bar-name">{l.name}</span>
              <span className="bar-track" aria-hidden="true">
                <span className="bar-whisker" style={{ left: `${(l.range.p10 / max) * 100}%`, width: `${((l.range.p90 - l.range.p10) / max) * 100}%` }} />
                <span className="bar-fill" style={{ width: `${(l.range.p50 / max) * 100}%` }} />
              </span>
              <span className="num"><strong>{usd(l.range.p50)}</strong></span>
            </li>
          ))}
        </ul>
        <p className="small muted" style={{ margin: "0.75rem 0 0" }}>Bar: likely (p50). Thin line: p10 to p90. Hover a row for the numbers.</p>
        <details style={{ marginTop: "0.75rem" }}>
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Table view</summary>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Location</th><th className="num">p10</th><th className="num">p50</th><th className="num">p90</th><th className="num">Nights without history</th></tr></thead>
              <tbody>
                {fc.locations.map((l) => (
                  <tr key={l.locationId}><th>{l.name}</th><td className="num">{usd(l.range.p10)}</td><td className="num">{usd(l.range.p50)}</td><td className="num">{usd(l.range.p90)}</td><td className="num">{l.nightsWithoutHistory}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      {fc.notes.length > 0 && (
        <>
          <h2>Notes</h2>
          <ul>{fc.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </>
      )}

      <div className="row" style={{ marginTop: "1.25rem" }}>
        <button className="btn btn-primary" onClick={() => window.print()}>Download PDF</button>
        <button className="btn btn-outline" onClick={csv}>Download CSV</button>
      </div>
      <p className="small muted">Estimate only, not tax advice. Totals across nights add each night&rsquo;s expected value and spread; they aren&rsquo;t sums of per-night p10s and p90s.</p>
    </main>
  );
}
