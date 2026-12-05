import type { Metadata } from "next";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { form8283Line, sb1383Monthly } from "@/lib/records";
import { allRecords as records } from "@/lib/records-data";
import { lbs, longDate, monthName, time, usd } from "@/lib/format";
import PrintButton from "../PrintButton";

export function generateStaticParams() {
  return records.map((r) => ({ id: r.id }));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Donation record ${id} | Direkt` };
}

const ENTITY = { c_corp: "C corporation", s_corp: "S corporation", partnership: "Partnership", sole_prop: "Sole proprietorship" } as const;

export default async function RecordPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = records.find((x) => x.id === id);
  if (!r) notFound();
  const line8283 = form8283Line(r);
  const month = r.date.slice(0, 7);
  const sb = sb1383Monthly(records.filter((x) => x.donor.location.id === r.donor.location.id && x.date.slice(0, 7) === month));

  return (
    <main className="doc-page">
      <div className="doc-actions">
        <PrintButton />
        <a className="btn btn-outline" href={`/record/export/donation-${r.id}.csv`}>Download CSV</a>
        <a className="btn-link no-print" href="/record">All records</a>
      </div>
      {r.demo && (
        <p className="demo-banner">DEMO RECORD, NOT A REAL DONATION. Built from synthetic data. Do not file or rely on it.</p>
      )}

      <article className="sheet">
        <h1>Donation record {r.id}</h1>
        <p className="muted">Contribution of food inventory · {longDate(r.date)}</p>

        <h2>Parties</h2>
        <div className="parties">
          <section>
            <h3>Donor</h3>
            <dl className="kv">
              <dt>Legal name</dt><dd>{r.donor.legalName}</dd>
              <dt>EIN</dt><dd>{r.donor.ein ?? <span className="missing">Add before filing</span>}</dd>
              <dt>Entity</dt><dd>{ENTITY[r.donor.entityType]}</dd>
              <dt>Location</dt><dd>{r.donor.location.name}</dd>
              <dt>Address</dt><dd>{r.donor.location.address}, San Francisco, CA</dd>
            </dl>
          </section>
          <section>
            <h3>Receiver (donee)</h3>
            <dl className="kv">
              <dt>Name</dt><dd>{r.receiver.name}</dd>
              <dt>EIN</dt><dd>{r.receiver.ein ?? <span className="missing">Add before filing</span>}</dd>
              <dt>Address</dt><dd>{r.receiver.address}</dd>
              <dt>Type</dt><dd>{r.receiver.kind === "pantry" ? "Food pantry / food bank" : "Meal program"}</dd>
            </dl>
          </section>
        </div>

        <h2>Transfer</h2>
        <dl className="kv">
          <dt>Picked up</dt><dd>{time(r.pickedUpAt)}{r.temperatures.pickupF != null && ` · food at ${r.temperatures.pickupF}°F`}</dd>
          <dt>Delivered</dt><dd>{time(r.deliveredAt)}{r.temperatures.dropoffF != null && ` · food at ${r.temperatures.dropoffF}°F`}</dd>
          <dt>Total weight</dt><dd>{lbs(r.totals.pounds)}</dd>
        </dl>
        {r.proof ? (
          <>
            <h3 className="sub-head">
              Chain of custody: order {r.proof.orderNumber}{" "}
              <span className={r.proof.complete ? "badge ok" : "badge warn"}>{r.proof.complete ? "Verified" : "Incomplete"}</span>
            </h3>
            <ol className="custody">
              {r.proof.events.map((e) => (
                <li key={`${e.type}-${e.at}`}>
                  <strong>{time(e.at)}</strong> {e.label}
                  {e.note ? <span className="muted small"> ({e.note})</span> : null}
                </li>
              ))}
            </ol>
            <p className="muted small">
              Verified means the restaurant confirmed the driver&rsquo;s one-time pickup code and the driver entered the receiver&rsquo;s one-time
              delivery PIN. The codes themselves are never stored on the record.
            </p>
          </>
        ) : (
          <p className="muted small">No delivery-app order trail for this donation (logged before the handoff system).</p>
        )}

        <h2>Items</h2>
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Item</th><th>Type</th><th className="num">Qty</th><th className="num">Weight</th>
                <th className="num">FMV / unit</th><th className="num">FMV</th><th className="num">Basis</th><th className="num">Deduction</th>
              </tr>
            </thead>
            <tbody>
              {r.lines.map((l, i) => (
                <tr key={i}>
                  <th>{l.name}</th>
                  <td>{l.categoryLabel}</td>
                  <td className="num">{l.quantity} {l.unit}</td>
                  <td className="num">{lbs(l.pounds)}</td>
                  <td className="num">{usd(l.unitFmv)}</td>
                  <td className="num">{usd(l.fmv)}</td>
                  <td className="num">{usd(l.cogsAdjustment)}</td>
                  <td className="num">{usd(l.deduction)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={3}>Total</th>
                <td className="num">{lbs(r.totals.pounds)}</td>
                <td />
                <td className="num">{usd(r.totals.fmv)}</td>
                <td className="num">{usd(r.totals.basis)}</td>
                <td className="num">{usd(r.totals.deduction)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="small muted" style={{ marginTop: "0.5rem" }}>
          FMV: {r.fmvMethod}. Basis: {r.basisMethod === "safe_harbor" ? "25% of FMV safe harbor (IRC §170(e)(3)(C)(iv), donor without inventory accounting)" : "the donor's recorded cost"}.
          Deduction per unit: min(basis + ½(FMV − basis), 2 × basis), never above FMV (IRC §170(e)(3)(B)). Remove the basis from cost of goods sold so the cost isn&rsquo;t deducted twice.
        </p>

        <h2>Receiver&rsquo;s acknowledgment</h2>
        <p>{r.receiver.name} confirms:</p>
        <ul className="attest">
          {r.acknowledgment.statement.map((s, i) => <li key={i}>{s}</li>)}
        </ul>
        <div className="signature">
          <div><strong>{r.acknowledgment.receivedBy}</strong>Received by (name, for the donee)</div>
          <div><strong>{longDate(r.acknowledgment.acknowledgedAt)}, {time(r.acknowledgment.acknowledgedAt)}</strong>Date and time acknowledged</div>
        </div>

        <h2>Donor&rsquo;s certification</h2>
        <ul className="attest">
          {r.donorCertification.map((s, i) => <li key={i}>{s}</li>)}
        </ul>
        <div className="signature">
          <div><strong>&nbsp;</strong>Signed for {r.donor.legalName} (name, title)</div>
          <div><strong>&nbsp;</strong>Date</div>
        </div>

        <h2>Form 8283 support</h2>
        <p className="small muted">
          This contribution&rsquo;s row on Form 8283 (Noncash Charitable Contributions), Section A, Part I, line 1. Food inventory goes in
          Section A at any amount, with no appraisal. The annual packet lists every row for the year and says whether the form is required.
        </p>
        <dl className="kv">
          {line8283.map(([k, v]) => (
            <Fragment key={k}><dt>{k}</dt><dd>{v ?? <span className="missing">Add before filing</span>}</dd></Fragment>
          ))}
        </dl>

        <h2>SB 1383 recovery: {monthName(month)}</h2>
        <p className="small muted">This location&rsquo;s edible food recovery for the month, as kept for California SB 1383 (14 CCR §18991.4).</p>
        <div className="doc-table-wrap">
          <table className="doc-table">
            <thead><tr><th>Food recovery organization</th><th className="num">Pounds</th><th>Frequency</th><th>Food types</th></tr></thead>
            <tbody>
              {sb.map((row) => (
                <tr key={row.receiverName}>
                  <th>{row.receiverName}</th>
                  <td className="num">{row.pounds.toLocaleString("en-US")}</td>
                  <td>{row.frequency}</td>
                  <td>{row.foodTypes.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="small muted" style={{ marginTop: "1.5rem" }}>{r.disclaimer}</p>
      </article>
    </main>
  );
}
