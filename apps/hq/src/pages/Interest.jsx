import { useCallback, useEffect, useMemo, useState } from "react";
import { callSignedIn } from "@/lib/api";

// Everyone who registered interest on the public client app: restaurants, food programs,
// drivers, student volunteers and carriers. Read through HQ's direkt-dispatch function,
// which fetches them server to server from the client app.

const PARTY = {
  restaurant: "Restaurant / food business",
  food_program: "Food program",
  driver: "Paid driver",
  volunteer: "Student volunteer",
  carrier: "Carrier",
};
const STATUSES = ["new", "contacted", "onboarding", "closed"];

const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

export default function Interest() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [party, setParty] = useState("all");
  const [status, setStatus] = useState("open");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);
  const [saving, setSaving] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await callSignedIn("direkt-dispatch", "interestList");
      setRows(r.registrations ?? []);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const setRowStatus = async (reference, next) => {
    setSaving(reference);
    try {
      await callSignedIn("direkt-dispatch", "interestStatus", { reference, status: next });
      setRows((rs) => rs.map((r) => (r.reference === reference ? { ...r, status: next } : r)));
    } catch (e) {
      setError(e.message);
    }
    setSaving(null);
  };

  const counts = useMemo(() => {
    const c = { all: rows?.length ?? 0 };
    for (const r of rows ?? []) c[r.party] = (c[r.party] ?? 0) + 1;
    return c;
  }, [rows]);

  const shown = (rows ?? []).filter((r) => {
    if (party !== "all" && r.party !== party) return false;
    if (status === "open" && r.status === "closed") return false;
    if (status !== "open" && status !== "all" && r.status !== status) return false;
    const s = q.trim().toLowerCase();
    return !s || `${r.entityName} ${r.contactName} ${r.contactEmail} ${r.reference}`.toLowerCase().includes(s);
  });

  return (
    <main className="page">
      <h1>Interest registrations</h1>
      <p className="lede">Restaurants, food programs, drivers, student volunteers and carriers who registered on the client app. Everyone here was promised a reply.</p>

      <div className="row interest-filters">
        <label>Who <select value={party} onChange={(e) => setParty(e.target.value)}>
          <option value="all">Everyone ({counts.all})</option>
          {Object.entries(PARTY).map(([k, v]) => <option key={k} value={k}>{v} ({counts[k] ?? 0})</option>)}
        </select></label>
        <label>Status <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">Open (not closed)</option>
          <option value="all">All</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select></label>
        <input type="search" placeholder="Search name, email or reference" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search registrations" />
        <button className="btn btn-outline" onClick={load}>Refresh</button>
      </div>

      {error && <p className="error">{error}</p>}
      {!rows && !error && <p className="muted">Loading registrations…</p>}
      {rows && shown.length === 0 && <p className="muted">{rows.length ? "No registrations match these filters." : "No one has registered interest yet. Registrations from the client app's Register interest form appear here."}</p>}

      {shown.length > 0 && (
        <div className="doc-table-wrap">
          <table className="interest-table">
            <thead>
              <tr><th>Registered</th><th>Who</th><th>Organization or name</th><th>Contact</th><th className="num">Docs</th><th>Status</th></tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <>
                  <tr key={r.reference} className={open === r.reference ? "is-open" : ""}>
                    <td className="small">{when(r.submittedAt)}<div className="muted mono">{r.reference}</div></td>
                    <td><span className={`party-chip p-${r.party}`}>{PARTY[r.party] ?? r.party}</span></td>
                    <td><button className="linkish" onClick={() => setOpen(open === r.reference ? null : r.reference)} aria-expanded={open === r.reference}>{r.entityName}</button></td>
                    <td className="small">{r.contactName}<div className="muted">{r.contactEmail}{r.contactPhone ? ` · ${r.contactPhone}` : ""}</div></td>
                    <td className="num">{r.documents.length}</td>
                    <td>
                      <select value={r.status} disabled={saving === r.reference} onChange={(e) => setRowStatus(r.reference, e.target.value)} aria-label={`Status for ${r.entityName}`}>
                        {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </td>
                  </tr>
                  {open === r.reference && (
                    <tr key={`${r.reference}-detail`} className="detail-row">
                      <td colSpan={6}>
                        <div className="interest-detail">
                          <div>
                            <h3>Details</h3>
                            <dl className="kv">
                              {Object.entries(r.fields).filter(([, v]) => v !== "" && v != null).map(([k, v]) => (
                                <><dt key={`${k}-k`}>{k.replace(/([A-Z])/g, " $1").toLowerCase()}</dt><dd key={`${k}-v`}>{Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "yes" : "no") : String(v)}</dd></>
                              ))}
                            </dl>
                          </div>
                          <div>
                            <h3>Documents</h3>
                            {r.documents.length === 0 && <p className="muted small">None attached. Ask for them when you call.</p>}
                            <ul className="doc-list">
                              {r.documents.map((d) => (
                                <li key={d.key}>
                                  <b>{d.label}</b>
                                  {d.signedBy ? <span className="muted"> · signed by {d.signedBy}</span>
                                    : d.url ? <> · <a href={d.url} target="_blank" rel="noreferrer">{d.fileName}</a><span className="muted small"> (link valid 1 hour)</span></>
                                    : <span className="muted"> · {d.fileName}</span>}
                                  {d.expiresOn && <span className="muted small"> · expires {d.expiresOn}</span>}
                                </li>
                              ))}
                            </ul>
                            <p className="small muted">Uploads are unverified until reviewed. Approve them through onboarding before this party joins matching or dispatch.</p>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
