import type { Metadata } from "next";
import Link from "next/link";
import { records, history } from "@/lib/records-data";
import { lbs, longDate, usd } from "@/lib/format";

export const metadata: Metadata = { title: "Donation records | Direkt" };

export default function RecordsPage() {
  const years = [...new Set(records.map((r) => r.date.slice(0, 4)))].sort().reverse();
  return (
    <main className="doc-page">
      {history.demo && <p className="demo-banner">Demo data: every record here is synthetic. Do not file any of it.</p>}
      <h1 className="page-title">Donation records</h1>
      <p className="lede">One printable record per donation, plus the year-end files your CPA and the city ask for.</p>

      {years.map((y) => (
        <section key={y} className="panel">
          <h2 style={{ margin: "0 0 0.5rem" }}>Tax year {y}</h2>
          <div className="doc-actions" style={{ margin: 0 }}>
            <Link className="btn btn-primary" href={`/record/annual?year=${y}`}>Annual packet (PDF)</Link>
            <a className="btn btn-outline" href={`/record/export/form-8283-support-${y}.csv`}>Form 8283 support (CSV)</a>
            <a className="btn btn-outline" href={`/record/export/sb1383-${y}.csv`}>SB 1383 monthly (CSV)</a>
            <a className="btn btn-outline" href={`/record/export/donation-lines-${y}.csv`}>All donation lines (CSV)</a>
          </div>
        </section>
      ))}

      <div className="sheet">
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr><th>Record</th><th>Date</th><th>Location</th><th>Receiver</th><th className="num">Weight</th><th className="num">FMV</th><th className="num">Deduction</th></tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/record/${r.id}`}>{r.id}</Link></td>
                  <td>{longDate(r.date)}</td>
                  <td>{r.donor.location.name}</td>
                  <td>{r.receiver.name}</td>
                  <td className="num">{lbs(r.totals.pounds)}</td>
                  <td className="num">{usd(r.totals.fmv)}</td>
                  <td className="num">{usd(r.totals.deduction)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
