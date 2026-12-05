import type { Metadata } from "next";
import { applyEntityCap, cents, DEDUCTION_DISCLAIMER } from "@/lib/deduction";
import { californiaCorporateDeduction, FMV_METHOD_8283, form8283Annual, form8283Requirement, sb1383Monthly } from "@/lib/records";
import { exportFile, recordSetFor } from "@/lib/records-data";
import AccountSwitch, { accountQuery } from "../AccountSwitch";
import { FILING_GUIDE, SB1383_NOTES } from "@/lib/filing";
import { lbs, monthName, usd } from "@/lib/format";
import PrintButton from "../PrintButton";

export const metadata: Metadata = { title: "Annual donation packet | Direkt" };

export default async function AnnualPacket({ searchParams }: { searchParams: Promise<{ year?: string; account?: string }> }) {
  const { year: y, account } = await searchParams;
  const set = recordSetFor(account);
  const { donor, history, records, account: group } = set;
  const grocery = group.channel === "grocery";
  const year = Number(y) || donor.taxYear;
  const mine = records.filter((r) => r.date.startsWith(String(year)));
  const rows = form8283Annual(records, year);
  const need = form8283Requirement(records, donor, year);
  const sb = sb1383Monthly(mine);
  const sum = (f: (r: (typeof mine)[number]) => number) => cents(mine.reduce((s, r) => s + f(r), 0));
  const totals = { deduction: sum((r) => r.totals.deduction), fmv: sum((r) => r.totals.fmv), basis: sum((r) => r.totals.basis), pounds: Math.round(mine.reduce((s, r) => s + r.totals.pounds, 0)) };
  const cap = applyEntityCap(totals.deduction, donor.taxableIncome, { year, entityType: donor.entityType, carryforwards: donor.carryforwards });
  const ca = donor.entityType === "c_corp" ? californiaCorporateDeduction(mine, donor.taxableIncome) : null;
  const months = [...new Set(sb.map((r) => r.month))];
  const isC = donor.entityType === "c_corp";

  return (
    <main className="doc-page">
      <div className="doc-actions">
        <PrintButton label="Download packet (PDF)" />
        <a className="btn btn-outline" href={`/record/export/${exportFile(set, `form-8283-support-${year}.csv`)}`}>Form 8283 rows (CSV)</a>
        <a className="btn btn-outline" href={`/record/export/${exportFile(set, `sb1383-${year}.csv`)}`}>SB 1383 (CSV)</a>
        <a className="btn-link no-print" href={`/record${accountQuery(set) ? `?${accountQuery(set)}` : ""}`}>All records</a>
      </div>
      <AccountSwitch current={set} path="/record/annual" params={{ year: String(year) }} />
      {history.demo && <p className="demo-banner">DEMO PACKET, NOT REAL DONATIONS. Built from synthetic data. Do not file or rely on it.</p>}

      <article className="sheet">
        <h1>Food donation packet, tax year {year}</h1>
        <p className="muted">{donor.legalName} · EIN {donor.ein ?? <span className="missing">add before filing</span>} · {mine.length} contributions</p>
        {mine.length > 0 && <p className="small muted">Covers contributions from {mine.at(-1)!.date} to {mine[0].date}. Anything outside that range isn&rsquo;t in this packet.</p>}

        <div className="totals">
          <div><span>Contributions</span><strong>{mine.length}</strong></div>
          <div><span>Food donated</span><strong>{lbs(totals.pounds)}</strong></div>
          <div><span>Fair market value</span><strong>{usd(totals.fmv, 0)}</strong></div>
          <div><span>Basis (out of COGS)</span><strong>{usd(totals.basis, 0)}</strong></div>
          <div><span>§170(e)(3) deduction</span><strong>{usd(totals.deduction, 0)}</strong></div>
          <div><span>Deductible after 15% limit</span><strong>{usd(cap.allowed, 0)}</strong></div>
        </div>
        {cap.allowedFromCarryforward > 0 && <p className="note">Deductible amount includes {usd(cap.allowedFromCarryforward)} of carryover from earlier years.</p>}
        {cap.carryforward > 0 && <p className="note warn">{usd(cap.carryforward)} is over the 15% limit and carries forward to {year + 1} (5 years max).</p>}

        <h2>Is Form 8283 required?</h2>
        <p className={need.required ? "note" : "note warn"}><strong>{need.required ? "Yes." : "No."}</strong> {need.reason}</p>
        <p className="small"><strong>Attach to the return:</strong></p>
        <ul className="attest">{need.attach.map((a, i) => <li key={i}>{a}</li>)}</ul>

        <h2>Where each part goes</h2>
        <ul className="attest">{FILING_GUIDE[donor.entityType].map((g, i) => <li key={i}>{g}</li>)}</ul>
      </article>

      <article className="sheet">
        <h1>Form 8283, Section A, Part I: one row per contribution</h1>
        <p className="muted small">
          Copy each row onto line 1 (continuation sheets as needed). Column (b) is for vehicles; leave it blank. Column (h) is the
          deduction, reduced from FMV under §170(e)(3); the reduction statement follows.
        </p>
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>(a) Donee name and address</th><th>(c) Description and condition</th><th>(d) Date</th><th>(e) Acquired</th>
                <th>(f) How acquired</th><th className="num">(g) Basis</th><th className="num">(h) Amount</th><th>(i) FMV method</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.donationId}>
                  <td>{r.doneeName}<br /><span className="muted">{r.doneeAddress}</span></td>
                  <td>{r.description}</td>
                  <td className="nowrap">{r.date}</td>
                  <td className="nowrap">{r.dateAcquired}</td>
                  <td>Purchase</td>
                  <td className="num">{usd(r.basis)}</td>
                  <td className="num">{usd(r.deduction)}</td>
                  <td>Comparable sales</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><th colSpan={5}>Total ({rows.length} contributions)</th><td className="num">{usd(totals.basis)}</td><td className="num">{usd(totals.deduction)}</td><td /></tr>
            </tfoot>
          </table>
        </div>
        <p className="small muted" style={{ marginTop: "0.5rem" }}>
          {grocery ? (
            <>(f) Purchase: bought as inventory for resale. (i) {FMV_METHOD_8283}. (e) is the approximate date the store received the goods.</>
          ) : (
            <>
              (f) Purchase: ingredients bought and prepared as inventory for sale. (i) {FMV_METHOD_8283}. (e) is the approximate date the food was
              prepared or bought, which for surplus food is the service it was made for.
            </>
          )}
        </p>
      </article>

      <article className="sheet">
        <h1>Statements to attach</h1>

        <h2>Statement 1: column (h) reduction, IRC §170(e)(3)</h2>
        <p className="small">
          Each contribution is food inventory given to a §501(c)(3) organization for the care of the ill, the needy or infants. The amount
          claimed is FMV reduced to basis + ½(FMV − basis), and never more than 2 × basis (IRC §170(e)(3)(B); 26 CFR §1.170A-4A(c)).
          {mine.some((r) => r.basisMethod === "safe_harbor") && " Basis uses the 25% of FMV safe harbor for donors not using inventory accounting (§170(e)(3)(C)(iv))."}
        </p>
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead><tr><th>Contribution</th><th>Date</th><th className="num">FMV</th><th className="num">Basis</th><th className="num">Amount claimed</th><th className="num">Reduction</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.donationId}><td className="nowrap">{r.donationId}</td><td className="nowrap">{r.date}</td><td className="num">{usd(r.fmv)}</td><td className="num">{usd(r.basis)}</td><td className="num">{usd(r.deduction)}</td><td className="num">{usd(r.reduction)}</td></tr>
              ))}
            </tbody>
            <tfoot><tr><th colSpan={2}>Total</th><td className="num">{usd(totals.fmv)}</td><td className="num">{usd(totals.basis)}</td><td className="num">{usd(totals.deduction)}</td><td className="num">{usd(cents(totals.fmv - totals.deduction))}</td></tr></tfoot>
          </table>
        </div>

        {!need.required && mine.length > 0 && (
          <>
            <h2>Deduction for Donation of Inventory</h2>
            <dl className="kv">
              <dt>Contribution deduction</dt><dd>{usd(totals.deduction)}</dd>
              <dt>Cost of goods sold (if sold, not donated)</dt><dd>− {usd(totals.basis)}</dd>
              <dt>Amount tested</dt><dd>{usd(need.measure)}</dd>
            </dl>
          </>
        )}

        {isC && (
          <>
            <h2>Statement {need.required ? 2 : 3}: Form 1120, line 19</h2>
            <p className="small">
              Kind of property contributed: food inventory ({[...new Set(mine.flatMap((r) => r.foodTypes))].join(", ").toLowerCase() || "food"}) from the
              corporation&rsquo;s {grocery ? "grocery stores and wholesale operations" : "restaurants"}, given to organizations described in §501(c)(3). Method used to determine fair market value:
              {" "}{FMV_METHOD_8283.toLowerCase()}.
            </p>
          </>
        )}

        {ca && (
          <>
            <h2>California (Form 100)</h2>
            <p className="small">
              California doesn&rsquo;t follow the federal enhanced deduction for corporations. The charitable deduction is limited to the
              adjusted basis of the food and to 10% of California net income (FTB Form 100 instructions, line 14).
            </p>
            <dl className="kv">
              <dt>Basis of food contributed</dt><dd>{usd(ca.basis)}</dd>
              <dt>10% limit (federal taxable income as a stand-in)</dt><dd>{usd(ca.limit)}</dd>
              <dt>California deduction</dt><dd>{usd(ca.allowed)}</dd>
            </dl>
          </>
        )}
      </article>

      <article className="sheet">
        <h1>SB 1383 edible food recovery, {year}</h1>
        <ul className="attest small">{SB1383_NOTES.map((n, i) => <li key={i}>{n}</li>)}</ul>
        {months.map((m) => {
          const mrows = sb.filter((r) => r.month === m);
          return (
            <section key={m}>
              <h2>{monthName(m)}</h2>
              <div className="doc-table-wrap">
                <table className="doc-table">
                  <thead><tr><th>Location</th><th>Food recovery organization</th><th>Contact</th><th>Agreement</th><th className="num">Pounds</th><th>Frequency</th><th>Food types</th></tr></thead>
                  <tbody>
                    {mrows.map((r) => (
                      <tr key={`${r.locationName}|${r.receiverName}`}>
                        <th>{r.locationName}</th>
                        <td>{r.receiverName}<br /><span className="muted">{r.receiverAddress}</span></td>
                        <td>{r.receiverContact ?? <span className="missing">add</span>}</td>
                        <td>{r.agreementOnFile == null ? <span className="missing">not recorded</span> : r.agreementOnFile ? "On file" : <span className="missing">Missing</span>}</td>
                        <td className="num">{r.pounds.toLocaleString("en-US")}</td>
                        <td>{r.frequency}</td>
                        <td>{r.foodTypes.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr><th colSpan={4}>Month total</th><td className="num">{Math.round(mrows.reduce((s, r) => s + r.pounds, 0)).toLocaleString("en-US")}</td><td colSpan={2} /></tr></tfoot>
                </table>
              </div>
            </section>
          );
        })}
        <p className="small muted" style={{ marginTop: "1.5rem" }}>{DEDUCTION_DISCLAIMER} Group: {group.name}.</p>
      </article>
    </main>
  );
}
