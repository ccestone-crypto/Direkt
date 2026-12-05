// Volunteer service hours for unpaid drivers (e.g. students). Flow:
//   1. A volunteer finishes a trip (lib/drivers.ts confirmStop).
//   2. volunteerLogFromTrip() turns it into an hours log, split by the food program
//      each stretch of driving served.
//   3. Each food program signs off on its own hours with one click: the app uploads
//      the signature image and calls signOff(), which fingerprints exactly what was signed.
//   4. The student downloads the log (volunteerLogHtml → print/save as PDF, or CSV).
//      verifyLog() re-checks every fingerprint, so edits after sign-off are detectable.
//
// Only the receiver's own staff may call signOff. Enforce that in the backend
// (Base44 user ↔ receiver account) before trusting a signature.

import type { Driver, Trip } from "./drivers.ts";

export interface VolunteerHoursEntry {
  id: string;
  receiverSiteId: string;
  receiverName: string;
  receiverAddress: string;
  start: string; // ISO
  end: string; // ISO
  hours: number;
  batches: { batchId: string; description: string; lbs: number; donorName: string }[];
  lbsDelivered: number;
}

export interface Signature {
  /** data:image/png|jpeg;base64,… (uploaded from a signature pad), or an https URL to the stored file. */
  image: string;
  signerName: string;
  signerTitle?: string;
}

export interface SignOff {
  receiverSiteId: string;
  entryIds: string[];
  hours: number;
  signerName: string;
  signerTitle?: string;
  signatureImage: string;
  signedAt: string;
  fingerprint: string; // SHA-256 of the signed entries + volunteer identity
}

export interface VolunteerLog {
  id: string;
  tripId: string;
  driverId: string;
  volunteerName: string;
  school?: string;
  studentId?: string;
  shiftDate: string; // YYYY-MM-DD, SF local
  entries: VolunteerHoursEntry[];
  signOffs: SignOff[];
  status: "pending_signoff" | "partially_signed" | "signed";
  totalHours: number;
  signedHours: number;
  createdAt: string;
}

const MAX_SIGNATURE_BYTES = 500_000;
const MAX_SHIFT_HOURS = 12;

/** Builds the hours log for a completed volunteer trip. */
export function volunteerLogFromTrip(trip: Trip, driver: Driver, now = new Date().toISOString(), timeZone = "America/Los_Angeles"): VolunteerLog {
  if (!trip.volunteer || driver.kind !== "volunteer") throw new Error("Only volunteer trips earn service hours");
  if (trip.driverId !== driver.id) throw new Error("Trip belongs to a different driver");
  if (trip.status !== "completed") throw new Error("Finish every stop before logging hours");

  // Each stretch of driving counts for the program receiving the food on board:
  // the time leading up to a stop is credited to that stop's receiver.
  const receiverOf = new Map<string, { id: string; name: string; address: string }>();
  for (const s of trip.stops) if (s.type === "dropoff") receiverOf.set(s.jobId, { id: s.siteId, name: s.siteName, address: s.address });
  const byReceiver = new Map<string, VolunteerHoursEntry>();
  let cursor = Date.parse(trip.startedAt);
  for (const s of trip.stops) {
    const done = Date.parse(s.completedAt!);
    const rcv = receiverOf.get(s.jobId)!;
    const e = byReceiver.get(rcv.id) ?? {
      id: `${trip.id}:${rcv.id}`, receiverSiteId: rcv.id, receiverName: rcv.name, receiverAddress: rcv.address,
      start: new Date(cursor).toISOString(), end: s.completedAt!, hours: 0, batches: [], lbsDelivered: 0,
    };
    e.hours += Math.max(0, done - cursor) / 3_600_000;
    e.end = s.completedAt!;
    if (s.type === "pickup") {
      e.batches.push({ batchId: s.batchId, description: s.description, lbs: s.actualLbs ?? s.lbs, donorName: s.siteName });
      e.lbsDelivered += s.actualLbs ?? s.lbs;
    }
    byReceiver.set(rcv.id, e);
    cursor = Math.max(cursor, done);
  }
  const entries = [...byReceiver.values()].map((e) => ({ ...e, hours: round2(e.hours), lbsDelivered: round1(e.lbsDelivered) }));
  const total = round2(entries.reduce((a, e) => a + e.hours, 0));
  if (total > MAX_SHIFT_HOURS) throw new Error(`A ${total}-hour shift is longer than ${MAX_SHIFT_HOURS} hours; check the stop times`);
  return {
    id: `vlog-${trip.id}`,
    tripId: trip.id,
    driverId: driver.id,
    volunteerName: driver.name,
    school: driver.volunteer?.school,
    studentId: driver.volunteer?.studentId,
    shiftDate: localDate(trip.startedAt, timeZone),
    entries,
    signOffs: [],
    status: "pending_signoff",
    totalHours: total,
    signedHours: 0,
    createdAt: now,
  };
}

/** A food program signs off on its hours in this log. */
export async function signOff(log: VolunteerLog, receiverSiteId: string, sig: Signature, now = new Date().toISOString()): Promise<VolunteerLog> {
  const entries = log.entries.filter((e) => e.receiverSiteId === receiverSiteId);
  if (!entries.length) throw new Error("This program has no hours in this log");
  if (log.signOffs.some((s) => s.receiverSiteId === receiverSiteId)) throw new Error("Already signed by this program");
  if (!sig.signerName?.trim()) throw new Error("Signer name is required");
  validateSignatureImage(sig.image);
  const hours = round2(entries.reduce((a, e) => a + e.hours, 0));
  const so: SignOff = {
    receiverSiteId,
    entryIds: entries.map((e) => e.id),
    hours,
    signerName: sig.signerName.trim(),
    signerTitle: sig.signerTitle?.trim() || undefined,
    signatureImage: sig.image,
    signedAt: now,
    fingerprint: await fingerprint(log, entries, sig.signerName.trim(), now),
  };
  const signOffs = [...log.signOffs, so];
  const signedHours = round2(signOffs.reduce((a, s) => a + s.hours, 0));
  const programs = new Set(log.entries.map((e) => e.receiverSiteId));
  return {
    ...log,
    signOffs,
    signedHours,
    status: signOffs.length === programs.size ? "signed" : "partially_signed",
  };
}

/** Recomputes each sign-off's fingerprint; any edit to signed hours, batches or identity shows up here. */
export async function verifyLog(log: VolunteerLog): Promise<{ valid: boolean; problems: string[] }> {
  const problems: string[] = [];
  for (const so of log.signOffs) {
    const entries = log.entries.filter((e) => so.entryIds.includes(e.id));
    if (entries.length !== so.entryIds.length) problems.push(`${so.receiverSiteId}: signed entries are missing`);
    const fp = await fingerprint(log, entries, so.signerName, so.signedAt);
    if (fp !== so.fingerprint) problems.push(`${so.receiverSiteId}: hours or details changed after ${so.signerName} signed`);
  }
  return { valid: problems.length === 0, problems };
}

/** Hours across many logs (e.g. a semester), counting only signed hours as verified. */
export function volunteerHoursSummary(logs: VolunteerLog[], driverId: string) {
  const mine = logs.filter((l) => l.driverId === driverId);
  return {
    shifts: mine.length,
    totalHours: round2(mine.reduce((a, l) => a + l.totalHours, 0)),
    verifiedHours: round2(mine.reduce((a, l) => a + l.signedHours, 0)),
    pendingHours: round2(mine.reduce((a, l) => a + (l.totalHours - l.signedHours), 0)),
    lbsDelivered: round1(mine.reduce((a, l) => a + l.entries.reduce((x, e) => x + e.lbsDelivered, 0), 0)),
  };
}

// ---------- downloads ----------

export function volunteerLogFileName(log: VolunteerLog, ext: "html" | "csv"): string {
  const name = log.volunteerName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "volunteer";
  return `direkt-volunteer-hours-${name}-${log.shiftDate}.${ext}`;
}

export function volunteerLogCsv(log: VolunteerLog): string {
  const rows = [["shift_date", "volunteer", "school", "student_id", "program", "program_address", "start", "end", "hours", "lbs_delivered", "batches", "status", "signed_by", "signed_at", "verification_code"]];
  for (const e of log.entries) {
    const so = log.signOffs.find((s) => s.entryIds.includes(e.id));
    rows.push([
      log.shiftDate, log.volunteerName, log.school ?? "", log.studentId ?? "", e.receiverName, e.receiverAddress,
      e.start, e.end, e.hours.toFixed(2), String(e.lbsDelivered), e.batches.map((b) => b.batchId).join(" "),
      so ? "signed" : "pending", so ? `${so.signerName}${so.signerTitle ? `, ${so.signerTitle}` : ""}` : "", so?.signedAt ?? "",
      so ? so.fingerprint.slice(0, 16) : "",
    ]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

/** Self-contained, print-ready HTML (the student can print or save it as PDF). */
export function volunteerLogHtml(log: VolunteerLog): string {
  const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
  const pending = log.status !== "signed";
  const blocks = log.entries.map((e) => {
    const so = log.signOffs.find((s) => s.entryIds.includes(e.id));
    const batches = e.batches.map((b) => `<li>${esc(b.description)} (${b.lbs} lbs from ${esc(b.donorName)}, batch ${esc(b.batchId)})</li>`).join("");
    const sign = so
      ? `<div class="sig"><img src="${esc(so.signatureImage)}" alt="Signature of ${esc(so.signerName)}"><div><b>${esc(so.signerName)}</b>${so.signerTitle ? `, ${esc(so.signerTitle)}` : ""}<br>Signed ${esc(new Date(so.signedAt).toLocaleString("en-US", { timeZone: "America/Los_Angeles" }))}<br><span class="code">Verification code ${esc(so.fingerprint.slice(0, 16))}</span></div></div>`
      : `<div class="pending">Awaiting sign-off from ${esc(e.receiverName)}</div>`;
    return `<section><h2>${esc(e.receiverName)}</h2><p class="addr">${esc(e.receiverAddress)}</p>
<table><tr><th>Time</th><td>${fmtTime(e.start)} to ${fmtTime(e.end)}</td></tr><tr><th>Hours</th><td>${e.hours.toFixed(2)}</td></tr><tr><th>Food delivered</th><td>${e.lbsDelivered} lbs</td></tr></table>
<ul>${batches}</ul>${sign}</section>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Volunteer Hours Log</title>
<style>
:root{--ink:#111;--muted:#555;--line:#ddd;--warn:#9a3412;--bg:#fff}
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:var(--bg);max-width:760px;margin:24px auto;padding:0 16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0}.addr,.meta{color:var(--muted);margin:2px 0 8px}
section{border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:14px 0;break-inside:avoid}
table{border-collapse:collapse}th{text-align:left;color:var(--muted);font-weight:500;padding:2px 16px 2px 0}td{padding:2px 0}
.sig{display:flex;gap:14px;align-items:center;margin-top:10px;border-top:1px dashed var(--line);padding-top:10px}
.sig img{max-height:64px;max-width:220px;border-bottom:1px solid var(--ink)}.code{font:12px ui-monospace,monospace;color:var(--muted)}
.pending{margin-top:10px;color:var(--warn);font-weight:600}.total{font-size:16px;font-weight:600}
.banner{background:#fff7ed;border:1px solid #fdba74;color:var(--warn);padding:8px 12px;border-radius:6px}
@media print{.noprint{display:none}body{margin:0}}
</style></head><body>
<h1>Volunteer Hours Log</h1>
<p class="meta">${esc(log.volunteerName)}${log.school ? ` · ${esc(log.school)}` : ""}${log.studentId ? ` · ID ${esc(log.studentId)}` : ""} · Shift ${esc(log.shiftDate)} · Food recovery driving, San Francisco</p>
${pending ? `<p class="banner">Not fully verified: ${(log.totalHours - log.signedHours).toFixed(2)} of ${log.totalHours.toFixed(2)} hours still need a food program's signature.</p>` : ""}
<p class="total">Verified hours: ${log.signedHours.toFixed(2)} of ${log.totalHours.toFixed(2)}</p>
${blocks}
<p class="meta">Log ${esc(log.id)} · trip ${esc(log.tripId)} · generated ${esc(new Date().toISOString())}. Each verification code is a fingerprint of the hours a program signed; changing them afterwards breaks the code.</p>
<p class="noprint"><button onclick="print()">Print or save as PDF</button></p>
</body></html>`;
}

// ---------- internals ----------

function validateSignatureImage(img: string) {
  if (/^https:\/\/\S+$/i.test(img)) return;
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(img ?? "");
  if (!m) throw new Error("Signature must be a PNG/JPEG upload (data URL) or an https link to the stored file");
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes > MAX_SIGNATURE_BYTES) throw new Error("Signature image is too large (max 500 KB)");
}

async function fingerprint(log: VolunteerLog, entries: VolunteerHoursEntry[], signer: string, signedAt: string): Promise<string> {
  const canonical = JSON.stringify({
    log: log.id, trip: log.tripId, driver: log.driverId, volunteer: log.volunteerName, studentId: log.studentId ?? null, shiftDate: log.shiftDate,
    entries: entries.map((e) => [e.id, e.receiverSiteId, e.start, e.end, e.hours, e.lbsDelivered, e.batches.map((b) => [b.batchId, b.lbs])]),
    signer, signedAt,
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function localDate(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function csvCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; // don't let a name run as a spreadsheet formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
