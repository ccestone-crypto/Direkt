import type { Metadata } from "next";
import { cfoProjection } from "@/lib/records";
import { exportFile, recordSetFor } from "@/lib/records-data";
import AccountSwitch from "../record/AccountSwitch";
import { DEDUCTION_DISCLAIMER } from "@/lib/deduction";
import { usd } from "@/lib/format";
import PrintButton from "../record/PrintButton";

export const metadata: Metadata = { title: "CFO view | Direkt" };

export default async function CfoPage({ searchParams }: { searchParams: Promise<{ account?: string }> }) {
  const set = recordSetFor((await searchParams).account);
  const { donor, history, locations, records, account: group } = set;
  const p = cfoProjection(records, history, donor, locations);
  const max = Math.max(...p.locations.map((l) => l.annualDeduction), 1);
  const n = p.locations.length;
  return (
    <main className="doc-page">
      {p.demo && <p className="demo-banner">Demo data: projected from a synthetic donation history. Not a forecast for any real business.</p>}
      <h1 className="page-title">CFO view</h1>
      <AccountSwitch current={set} path="/cfo" />
      <p className="lede">
        {group.name}: {p.period.days} days of donation history ({p.period.from} to {p.period.to}) scaled to a full year.
      </p>

      <section className="sheet" aria-labelledby="proj-title">
        <h2 id="proj-title" className="sr-only">Projection</h2>
        <p className="hero-figure">
          Projected annual deduction across {n} locations:
          <strong>{usd(p.annualDeduction, 0)}</strong>
        </p>
        <p className="muted small">Enhanced deduction under IRC §170(e)(3) before the entity-level 15% limit.</p>

        <div className="stat-row">
          <div className="stat"><span>15% limit ({group.taxYear})</span><strong>{usd(p.cap.limit, 0)}</strong></div>
          <div className="stat"><span>Deductible this year</span><strong>{usd(p.cap.allowed, 0)}</strong></div>
          <div className="stat"><span>Est. tax savings</span><strong>{usd(p.savings.total, 0)}</strong></div>
          <div className="stat"><span>Food recovered / yr</span><strong>{p.annualPounds.toLocaleString("en-US")} lbs</strong></div>
        </div>
        {p.cap.allowedFromCarryforward > 0 && (
          <p className="note">Deductible this year includes {usd(p.cap.allowedFromCarryforward, 0)} of carryover from earlier years, used after this year&rsquo;s gifts.</p>
        )}
        <p className="note">
          Tax savings: federal {usd(p.savings.federal, 0)} ({Math.round(p.savings.federalRate * 100)}% of the deductible amount) plus California{" "}
          {usd(p.savings.california, 0)}. California doesn&rsquo;t allow the enhanced deduction for corporations: only the food&rsquo;s cost
          ({usd(p.savings.californiaDeduction, 0)}/yr, up to 10% of income) at {(p.savings.californiaRate * 100).toFixed(2)}%.
        </p>
        {p.cap.carryforward > 0 && (
          <p className="note warn">{usd(p.cap.carryforward, 0)} of the projected deduction is over the 15% limit and would carry forward (up to 5 years).</p>
        )}

        <h2 id="by-loc">Projected annual deduction by location</h2>
        <ul className="bars" aria-labelledby="by-loc">
          {p.locations.map((l) => (
            <li key={l.locationId} className="bar-row" tabIndex={0}>
              <span className="bar-label" title={l.name}>{l.name}</span>
              <span className="bar-track" aria-hidden="true">
                <span className="bar-fill" style={{ width: `${(l.annualDeduction / max) * 100}%`, display: "block" }} />
              </span>
              <span className="bar-value">{usd(l.annualDeduction, 0)}</span>
              <span className="bar-tip" role="tooltip">
                {l.donations} donations, {l.pounds.toLocaleString("en-US")} lbs in {p.period.days} days → {usd(l.annualDeduction, 0)}/yr
              </span>
            </li>
          ))}
        </ul>

        <details className="table-view">
          <summary>Table view</summary>
          <div className="doc-table-wrap">
            <table className="doc-table">
              <thead>
                <tr><th>Location</th><th className="num">Donations</th><th className="num">Lbs (period)</th><th className="num">Deduction (period)</th><th className="num">Projected / yr</th></tr>
              </thead>
              <tbody>
                {p.locations.map((l) => (
                  <tr key={l.locationId}>
                    <th>{l.name}</th>
                    <td className="num">{l.donations}</td>
                    <td className="num">{l.pounds.toLocaleString("en-US")}</td>
                    <td className="num">{usd(l.periodDeduction)}</td>
                    <td className="num">{usd(l.annualDeduction)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th>Total</th><td className="num">{p.locations.reduce((s, l) => s + l.donations, 0)}</td><td className="num">{p.locations.reduce((s, l) => s + l.pounds, 0).toLocaleString("en-US")}</td><td className="num">{usd(p.locations.reduce((s, l) => s + l.periodDeduction, 0))}</td><td className="num">{usd(p.annualDeduction)}</td></tr>
              </tfoot>
            </table>
          </div>
        </details>

        <p className="muted small" style={{ marginTop: "1.25rem" }}>
          Method: each location&rsquo;s deduction over the history period × 365 / {p.period.days}. Assumes donation volume stays at the
          same pace all year (no seasonality). California&rsquo;s 10% limit uses federal taxable income as a stand-in for California net income. {DEDUCTION_DISCLAIMER}
        </p>
      </section>

      <div className="doc-actions">
        <PrintButton />
        <a className="btn btn-outline" href={`/record/export/${exportFile(set, "cfo-projection.csv")}`}>Download CSV</a>
      </div>
    </main>
  );
}
