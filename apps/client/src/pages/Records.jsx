import { useEffect, useMemo, useState } from "react";
import { DEDUCTION_DISCLAIMER, buildAllRecords, donationLinesCsv, form8283Annual, form8283Csv, form8283Requirement, sb1383Csv, sb1383Monthly } from "@/lib/direkt-web";
import { downloadText, staticJson } from "@/lib/api";
import { lb, money, useDonorData } from "@/lib/donor";

const PAGE = 40;

/** Donation records for one account: per-donation detail, year totals, and the year-end CSVs. */
export default function Records() {
  const { data, error } = useDonorData();
  const [accountId, setAccountId] = useState(null);
  const [history, setHistory] = useState({});
  const [shown, setShown] = useState(PAGE);
  const account = data?.accounts.find((a) => a.id === accountId) ?? data?.accounts[0];

  useEffect(() => {
    if (!account || history[account.id]) return;
    staticJson(account.history).then((h) => setHistory((s) => ({ ...s, [account.id]: h }))).catch((e) => setHistory((s) => ({ ...s, [account.id]: { error: e.message } })));
  }, [account, history]);

  const h = account ? history[account.id] : null;
  const records = useMemo(() => {
    if (!h || h.error) return [];
    const locations = account.locations.map((l) => ({ id: l.id, name: l.name, address: l.address }));
    return buildAllRecords(h, { donor: account.donor, locations }).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  }, [h, account]);

  if (error) return <main className="page"><p className="error">Couldn&rsquo;t load the demo data: {error}</p></main>;
  if (!account) return <main className="page"><p className="muted">Loading…</p></main>;

  const year = account.donor.taxYear;
  const inYear = records.filter((r) => r.date.startsWith(String(year)));
  const sum = (f) => inYear.reduce((s, r) => s + f(r), 0);
  const need = inYear.length ? form8283Requirement(records, account.donor, year) : null;
  const file = (name) => `${account.id}-${name}`;

  return (
    <main className="page">
      {h?.demo && <p className="banner demo">Demo data: every record here is synthetic. Do not file any of it.</p>}
      <h1>Donation records</h1>
      <p className="lede">One record per donation, plus the year-end files your CPA and the city ask for.</p>

      <div className="segmented" role="tablist" aria-label="Account">
        {data.accounts.map((a) => (
          <button key={a.id} role="tab" aria-selected={a.id === account.id} onClick={() => { setAccountId(a.id); setShown(PAGE); }}>
            <strong>{a.name}</strong>
            <span>{a.locations.length} {a.channel === "grocery" ? "stores and wholesalers" : "restaurants"}</span>
          </button>
        ))}
      </div>

      {h?.error && <p className="error">Couldn&rsquo;t load the history: {h.error}</p>}
      {!h && <p className="muted">Loading records…</p>}

      {records.length > 0 && (
        <>
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Tax year {year}</h2>
            <div className="grid">
              <div className="stat"><span>Contributions</span><strong>{inYear.length}</strong></div>
              <div className="stat"><span>Food donated</span><strong>{lb(Math.round(sum((r) => r.totals.pounds)))}</strong></div>
              <div className="stat"><span>Fair market value</span><strong>{money(sum((r) => r.totals.fmv))}</strong></div>
              <div className="stat"><span>§170(e)(3) deduction</span><strong>{money(sum((r) => r.totals.deduction))}</strong></div>
            </div>
            {need && <p className="small" style={{ marginBottom: 0 }}><strong>Form 8283 {need.required ? "required" : "not required"}.</strong> {need.reason}</p>}
            <div className="row" style={{ marginTop: "0.75rem" }}>
              <button className="btn btn-primary" onClick={() => downloadText(file(`form-8283-support-${year}.csv`), form8283Csv(form8283Annual(records, year)))}>Form 8283 rows (CSV)</button>
              <button className="btn btn-outline" onClick={() => downloadText(file(`sb1383-${year}.csv`), sb1383Csv(sb1383Monthly(inYear)))}>SB 1383 monthly (CSV)</button>
              <button className="btn btn-outline" onClick={() => downloadText(file(`donation-lines-${year}.csv`), donationLinesCsv(inYear))}>All donation lines (CSV)</button>
            </div>
          </section>

          <h2>Donations</h2>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Record</th><th>Date</th><th>Location</th><th>Receiver</th><th className="num">Weight</th><th className="num">FMV</th><th className="num">Deduction</th></tr></thead>
              <tbody>
                {records.slice(0, shown).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <details>
                        <summary>{r.id}</summary>
                        <ul className="small record-lines">
                          {r.lines.map((l, i) => <li key={i}>{l.quantity} {l.unit} {l.name}: FMV {money(l.fmv)}, basis {money(l.cogsAdjustment)}, deduction {money(l.deduction)}</li>)}
                        </ul>
                        <p className="small muted" style={{ margin: 0 }}>
                          FMV: {r.fmvMethod}. Signed for by {r.acknowledgment.receivedBy}.
                          {r.temperatures.pickupF != null && ` Pickup ${r.temperatures.pickupF}°F, drop-off ${r.temperatures.dropoffF}°F.`}
                        </p>
                      </details>
                    </td>
                    <td className="nowrap">{r.date}</td>
                    <td>{r.donor.location.name}</td>
                    <td>{r.receiver.name}</td>
                    <td className="num">{lb(r.totals.pounds)}</td>
                    <td className="num">{money(r.totals.fmv)}</td>
                    <td className="num">{money(r.totals.deduction)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown < records.length && (
            <div className="row" style={{ marginTop: "0.75rem" }}>
              <button className="btn btn-outline" onClick={() => setShown((n) => n + PAGE * 5)}>Show more ({records.length - shown} left)</button>
            </div>
          )}
          <p className="small muted">{DEDUCTION_DISCLAIMER}</p>
        </>
      )}
    </main>
  );
}
