import type { Metadata } from "next";
import { cfoForecast, cfoProjection } from "@/lib/records";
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
  const f = cfoForecast(records, history, donor, locations);
  const ty = f.taxYear;
  const runRateById = new Map(p.locations.map((l) => [l.locationId, l]));
  const max = Math.max(...f.locations.map((l) => l.range.p90), 1);
  const fcById = new Map(f.locations.map((l) => [l.locationId, l]));
  const n = p.locations.length;
  return (
    <main className="doc-page">
      {p.demo && <p className="demo-banner">Demo data: projected from a synthetic donation history. Not a forecast for any real business.</p>}
      <h1 className="page-title">CFO view</h1>
      <AccountSwitch current={set} path="/cfo" />
      <p className="lede">
        {group.name}: forecast from {p.period.days} days of donation history ({p.period.from} to {p.period.to}), by weekday, with
        holidays and nearby events, for the next 12 months ({f.horizon.from} to {f.horizon.to}).
      </p>

      <section className="sheet" aria-labelledby="proj-title">
        <h2 id="proj-title" className="sr-only">Projection</h2>
        <p className="hero-figure">
          Projected deduction, next 12 months, across {n} locations:
          <strong>{usd(f.total.p50, 0)}</strong>
        </p>
        <p className="range-line">
          Likely range {usd(f.total.p10, 0)} to {usd(f.total.p90, 0)} <span className="muted small">(80% of outcomes)</span>
        </p>
        <p className="muted small">
          Enhanced deduction under IRC §170(e)(3) before the entity-level 15% limit. Simple run-rate check (history × 365 / {p.period.days}):{" "}
          {usd(f.runRate, 0)}.
        </p>

        <div className="stat-row">
          <div className="stat"><span>15% limit ({group.taxYear})</span><strong>{usd(p.cap.limit, 0)}</strong></div>
          <div className="stat"><span>Deductible {ty.year} (forecast)</span><strong>{usd(ty.outlook.cap.allowed, 0)}</strong></div>
          <div className="stat"><span>Est. tax savings {ty.year}</span><strong>{usd(ty.savings.total, 0)}</strong></div>
          <div className="stat"><span>Food recovered / yr (run-rate)</span><strong>{p.annualPounds.toLocaleString("en-US")} lbs</strong></div>
        </div>
        <p className="note">
          {ty.year}: {usd(ty.recorded, 0)} recorded{ty.recordedFrom ? ` since ${ty.recordedFrom}` : ""}, plus {usd(ty.restOfYear.p50, 0)} forecast for the
          rest of the year (likely {usd(ty.restOfYear.p10, 0)} to {usd(ty.restOfYear.p90, 0)}), run through the 15% limit.
        </p>
        {f.notes.map((note) => (
          <p key={note} className="note">{note}</p>
        ))}
        {ty.outlook.cap.allowedFromCarryforward > 0 && (
          <p className="note">Deductible this year includes {usd(ty.outlook.cap.allowedFromCarryforward, 0)} of carryover from earlier years, used after this year&rsquo;s gifts.</p>
        )}
        <p className="note">
          Tax savings {ty.year}: federal {usd(ty.savings.federal, 0)} ({Math.round(ty.savings.federalRate * 100)}% of the deductible amount) plus California{" "}
          {usd(ty.savings.california, 0)}. California doesn&rsquo;t allow the enhanced deduction for corporations: only the food&rsquo;s cost
          ({usd(ty.savings.californiaDeduction, 0)}, up to 10% of income) at {(ty.savings.californiaRate * 100).toFixed(2)}%.
        </p>
        {ty.outlook.cap.carryforward > 0 && (
          <p className="note warn">{usd(ty.outlook.cap.carryforward, 0)} of the projected {ty.year} deduction is over the 15% limit and would carry forward (up to 5 years).</p>
        )}

        <h2 id="by-loc">Projected deduction by location, next 12 months</h2>
        <ul className="bars" aria-labelledby="by-loc">
          {f.locations.map((l) => {
            const rr = runRateById.get(l.locationId);
            return (
              <li key={l.locationId} className="bar-row" tabIndex={0}>
                <span className="bar-label" title={l.name}>{l.name}</span>
                <span className="bar-track" aria-hidden="true">
                  <span className="bar-range" style={{ left: `${(l.range.p10 / max) * 100}%`, width: `${((l.range.p90 - l.range.p10) / max) * 100}%` }} />
                  <span className="bar-fill" style={{ width: `${(l.range.p50 / max) * 100}%`, display: "block" }} />
                </span>
                <span className="bar-value">{usd(l.range.p50, 0)}</span>
                <span className="bar-tip" role="tooltip">
                  Likely {usd(l.range.p10, 0)} to {usd(l.range.p90, 0)}. {rr ? `${rr.donations} donations, ${rr.pounds.toLocaleString("en-US")} lbs in ${p.period.days} days; run-rate ${usd(rr.annualDeduction, 0)}/yr.` : ""}
                  {l.nightsWithoutHistory > 0 ? ` ${l.nightsWithoutHistory} nights without enough history are left out.` : ""}
                </span>
              </li>
            );
          })}
        </ul>

        <details className="table-view">
          <summary>Table view</summary>
          <div className="doc-table-wrap">
            <table className="doc-table">
              <thead>
                <tr><th>Location</th><th className="num">Donations</th><th className="num">Lbs (period)</th><th className="num">Deduction (period)</th><th className="num">Run-rate / yr</th><th className="num">Forecast p10</th><th className="num">Forecast p50</th><th className="num">Forecast p90</th></tr>
              </thead>
              <tbody>
                {p.locations.map((l) => (
                  <tr key={l.locationId}>
                    <th>{l.name}</th>
                    <td className="num">{l.donations}</td>
                    <td className="num">{l.pounds.toLocaleString("en-US")}</td>
                    <td className="num">{usd(l.periodDeduction)}</td>
                    <td className="num">{usd(l.annualDeduction)}</td>
                    <td className="num">{usd(fcById.get(l.locationId)?.range.p10 ?? 0)}</td>
                    <td className="num">{usd(fcById.get(l.locationId)?.range.p50 ?? 0)}</td>
                    <td className="num">{usd(fcById.get(l.locationId)?.range.p90 ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th>Total</th><td className="num">{p.locations.reduce((s, l) => s + l.donations, 0)}</td><td className="num">{p.locations.reduce((s, l) => s + l.pounds, 0).toLocaleString("en-US")}</td><td className="num">{usd(p.locations.reduce((s, l) => s + l.periodDeduction, 0))}</td><td className="num">{usd(p.annualDeduction)}</td><td className="num">{usd(f.total.p10)}</td><td className="num">{usd(f.total.p50)}</td><td className="num">{usd(f.total.p90)}</td></tr>
              </tfoot>
            </table>
          </div>
        </details>

        <p className="muted small" style={{ marginTop: "1.25rem" }}>
          Method: for each location and weekday, the chance of a donation and its usual size (recent weeks weighted more), times
          holiday and nearby-event effects learned from history (labeled starting assumptions until a holiday appears in the data).
          The range adds night-to-night variation and the uncertainty of estimating each baseline from {p.period.days} days.
          {group.channel === "grocery" ? "Store-days" : "Restaurant-nights"} without enough history are left out, never filled in. California&rsquo;s 10% limit uses federal taxable income as a stand-in for California net income. {DEDUCTION_DISCLAIMER}
        </p>
      </section>

      <div className="doc-actions">
        <PrintButton />
        <a className="btn btn-outline" href={`/record/export/${exportFile(set, "cfo-projection.csv")}`}>Download CSV</a>
      </div>
    </main>
  );
}
