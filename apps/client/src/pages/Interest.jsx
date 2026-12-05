import { useMemo, useState } from "react";
import { REQUIREMENTS } from "@/lib/direkt-web";
import { call } from "@/lib/api";

// Public "register interest" form: the same fields and documents as onboarding
// (lib/onboarding.ts), without an account. Direkt staff follow up from HQ's Interest list.

const ROLE = { restaurant: "Supply", food_program: "Demand", driver: "Transport", volunteer: "Transport", carrier: "Transport" };
const ORDER = ["restaurant", "food_program", "driver", "volunteer", "carrier"];
const MAX_FILE = 4 * 1024 * 1024;
const label = (s) => s.replace(/_/g, " ");

/** Name of the business, organization or person registering, from the party's own fields. */
const entityOf = (party, f) => (f.legalName || f.dba || f.fullName || "").trim();

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error(`Couldn't read ${file.name}`));
    r.readAsDataURL(file);
  });
}

export default function Interest() {
  const [party, setParty] = useState(null);
  const [fields, setFields] = useState({});
  const [contact, setContact] = useState({ name: "", email: "", phone: "" });
  const [docs, setDocs] = useState({});
  const [website, setWebsite] = useState(""); // honeypot
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState([]);
  const [done, setDone] = useState(null);

  const req = party ? REQUIREMENTS[party] : null;
  const fieldList = useMemo(
    () => (req ? req.fields.filter((f) => !["contactEmail", "email", "phone"].includes(f.key)) : []),
    [req],
  );

  const pick = (p) => {
    setParty(p);
    setProblems([]);
  };
  const setField = (k, v) => setFields((s) => ({ ...s, [k]: v }));
  const setDoc = (k, v) => setDocs((s) => ({ ...s, [k]: { ...s[k], ...v } }));

  const check = () => {
    const out = [];
    for (const f of fieldList) {
      const v = fields[f.key];
      if (f.required && (v == null || v === "" || (Array.isArray(v) && !v.length))) out.push(`${f.label} is required`);
      if (f.kind === "ein" && v && !/^\d{2}-\d{7}$/.test(v)) out.push(`${f.label}: use the format 12-3456789`);
    }
    if (contact.name.trim().length < 2) out.push("Contact name is required");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact.email.trim())) out.push("A valid contact email is required");
    for (const [k, d] of Object.entries(docs)) if (d.file && d.file.size > MAX_FILE) out.push(`${req.docs.find((x) => x.key === k)?.label}: keep files under 4 MB`);
    return out;
  };

  const submit = async (e) => {
    e.preventDefault();
    const p = check();
    setProblems(p);
    if (p.length) return;
    setBusy(true);
    try {
      const documents = [];
      for (const d of req.docs) {
        const x = docs[d.key];
        if (!x) continue;
        if (d.signInApp && x.signedBy?.trim()) documents.push({ key: d.key, label: d.label, signedBy: x.signedBy.trim() });
        if (!d.signInApp && x.file) {
          documents.push({ key: d.key, label: d.label, fileName: x.file.name, mimeType: x.file.type || "application/pdf", base64: await toBase64(x.file), expiresOn: x.expiresOn || undefined });
        }
      }
      const entityName = entityOf(party, fields) || contact.name.trim();
      const r = await call("direkt-interest", "register", {
        party, entityName, contact: { name: contact.name.trim(), email: contact.email.trim(), phone: contact.phone.trim() }, fields, documents, website,
      });
      if (r?.ok === false) setProblems(r.problems ?? ["Something was missing; check the form."]);
      else setDone({ ...r, entityName: r.entityName ?? entityName, contactName: r.contactName ?? contact.name.trim(), contactEmail: r.contactEmail ?? contact.email.trim(), phone: contact.phone.trim(), docCount: documents.length });
    } catch (err) {
      setProblems([err.message || "Couldn't send your registration. Try again in a moment."]);
    }
    setBusy(false);
  };

  if (done) {
    return (
      <main className="page interest">
        <section className="card confirm" aria-live="polite">
          <p className="eyebrow">{REQUIREMENTS[done.party ?? party]?.title}</p>
          <h1>Your interest has been registered.</h1>
          <p className="lede">
            Thank you, {done.contactName}. We have {done.entityName}&rsquo;s details{done.docCount ? ` and ${done.docCount} document${done.docCount > 1 ? "s" : ""}` : ""} on file.
          </p>
          <dl className="kv confirm-kv">
            <dt>Reference</dt><dd className="mono">{done.reference}</dd>
            <dt>Organization or name</dt><dd>{done.entityName}</dd>
            <dt>Contact</dt><dd>{done.contactName}</dd>
            <dt>We&rsquo;ll reach you at</dt><dd>{done.contactEmail}{done.phone ? ` or ${done.phone}` : ""}</dd>
          </dl>
          <p className="promise">
            A member of the Direkt team will contact you within two business days to finish setting up your account, review your
            documents and answer any questions. Keep your reference number handy.
          </p>
          {done.duplicate && <p className="small muted">You&rsquo;d already registered with this email, so we kept your first registration.</p>}
          <div className="row"><a className="btn btn-outline" href="#/">Back to Direkt</a></div>
        </section>
      </main>
    );
  }

  return (
    <main className="page interest">
      <h1>Register your interest</h1>
      <p className="lede">Tell us who you are and send what you have. We&rsquo;ll contact you to finish setting up. Accounts open once your documents are checked.</p>

      <div className="party-grid" role="radiogroup" aria-label="Who are you registering as?">
        {ORDER.map((p) => (
          <button key={p} type="button" role="radio" aria-checked={party === p} className={`party-card${party === p ? " on" : ""}`} onClick={() => pick(p)}>
            <span className="eyebrow">{ROLE[p]}</span>
            <b>{REQUIREMENTS[p].title}</b>
            <span className="small muted">{REQUIREMENTS[p].summary}</span>
          </button>
        ))}
      </div>

      {req && (
        <form className="card interest-form" onSubmit={submit} noValidate>
          <h2>{req.title}</h2>

          <fieldset>
            <legend>Contact</legend>
            <div className="field-grid">
              <label>Contact name<input id="ct-name" value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} autoComplete="name" /></label>
              <label>Email<input id="ct-email" type="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} autoComplete="email" /></label>
              <label>Phone <span className="muted small">(optional)</span><input id="ct-phone" type="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} autoComplete="tel" /></label>
            </div>
          </fieldset>

          <fieldset>
            <legend>Details</legend>
            <div className="field-grid">
              {fieldList.map((f) => {
                const id = `if-${party}-${f.key}`;
                const v = fields[f.key];
                if (f.kind === "select") return (
                  <label key={f.key}>{f.label}<select id={id} value={v ?? ""} onChange={(e) => setField(f.key, e.target.value)}><option value="">Choose…</option>{f.options.map((o) => <option key={o} value={o}>{label(o)}</option>)}</select></label>
                );
                if (f.kind === "multiselect") return (
                  <div key={f.key} className="checks-field"><span>{f.label}{f.required ? "" : <span className="muted small"> (optional)</span>}</span>
                    <div className="checks">{f.options.map((o) => (
                      <label key={o}><input type="checkbox" id={`${id}-${o}`} checked={(v ?? []).includes(o)} onChange={(e) => setField(f.key, e.target.checked ? [...(v ?? []), o] : (v ?? []).filter((x) => x !== o))} /> {label(o)}</label>
                    ))}</div></div>
                );
                if (f.kind === "boolean") return (
                  <label key={f.key} className="check-inline"><input type="checkbox" id={id} checked={Boolean(v)} onChange={(e) => setField(f.key, e.target.checked)} /> {f.label}</label>
                );
                const type = f.kind === "number" ? "number" : f.kind === "date" ? "date" : f.kind === "email" ? "email" : "text";
                return (
                  <label key={f.key}>{f.label}{f.required ? "" : <span className="muted small"> (optional)</span>}
                    <input id={id} type={type} value={v ?? ""} placeholder={f.kind === "ein" ? "12-3456789" : f.kind === "hours" ? "e.g. Mon–Sat 6pm–10pm" : undefined} onChange={(e) => setField(f.key, f.kind === "hours" ? (e.target.value ? { note: e.target.value } : "") : e.target.value)}
                      {...(f.kind === "hours" ? { value: v?.note ?? "" } : {})} />
                    {f.help && <span className="muted small">{f.help}</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <fieldset>
            <legend>Documents</legend>
            <p className="small muted">Attach what you have now (PDF or photo, up to 4 MB each). We&rsquo;ll ask for anything missing when we contact you.</p>
            <div className="doc-stack">
              {req.docs.map((d) => {
                const id = `idoc-${party}-${d.key}`;
                const x = docs[d.key] ?? {};
                return (
                  <div key={d.key} className="doc-item">
                    <div className="doc-top"><b>{d.label}</b>{d.required ? <span className="tag-req">needed to go live</span> : <span className="muted small">optional</span>}</div>
                    <p className="small muted">{d.why}</p>
                    {d.external ? (
                      <p className="small">We&rsquo;ll send you a secure link for this after we talk.</p>
                    ) : d.signInApp ? (
                      <label className="sign-line">Type your full name to agree to sign this when your account is set up
                        <input id={id} value={x.signedBy ?? ""} onChange={(e) => setDoc(d.key, { signedBy: e.target.value })} placeholder="Full name" />
                      </label>
                    ) : (
                      <div className="upload-line">
                        <label className="btn btn-outline" htmlFor={id}>{x.file ? "Replace file" : "Attach file"}</label>
                        <input id={id} type="file" accept=".pdf,image/*" hidden onChange={(e) => setDoc(d.key, { file: e.target.files?.[0] })} />
                        <span className="small muted">{x.file ? `${x.file.name} (${Math.max(1, Math.round(x.file.size / 1024))} KB)` : "No file yet"}</span>
                        {d.expires && x.file && (
                          <label className="small">Expires <input type="date" id={`${id}-exp`} value={x.expiresOn ?? ""} onChange={(e) => setDoc(d.key, { expiresOn: e.target.value })} /></label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>

          <input className="hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={website} onChange={(e) => setWebsite(e.target.value)} name="website" />
          {problems.length > 0 && <ul className="problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="row">
            <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Sending…" : "Register interest"}</button>
            <span className="small muted">We only use this to contact you about joining Direkt.</span>
          </div>
        </form>
      )}
    </main>
  );
}
