// Sign-up and verification for each party, before they can join the nightly cycle.
//
//   restaurant    supply: donates surplus and claims the deduction
//   food_program  demand: receives food (must be a qualifying charity for the enhanced deduction)
//   driver        paid gig driver
//   volunteer     unpaid driver (e.g. a student logging service hours)
//   carrier       food-rescue or refrigerated courier company
//
// Flow: draft → submitted → (HQ reviews each document) → approved | needs_info | rejected.
// Only approved parties with no expired required documents are eligible for matching
// and dispatch (eligibleIds). Documents are stored by reference (an upload URL in Base44
// file storage). This module never holds file contents, ID numbers or bank details;
// payouts and background checks go through their own providers.

export type Party = "restaurant" | "food_program" | "driver" | "volunteer" | "carrier";

export interface FieldReq {
  key: string;
  label: string;
  required: boolean;
  kind: "text" | "ein" | "email" | "phone" | "address" | "number" | "date" | "select" | "multiselect" | "boolean" | "hours";
  options?: string[];
  help?: string;
}

export interface DocReq {
  key: string;
  label: string;
  why: string;
  required: boolean;
  expires: boolean; // e.g. insurance: needs an expiry date and gets re-checked
  /** Signed inside the app (agreement, waiver) instead of uploaded. */
  signInApp?: boolean;
  /** Handled by an outside provider; we only store its status. */
  external?: boolean;
}

export interface PartyRequirements {
  party: Party;
  title: string;
  summary: string;
  fields: FieldReq[];
  docs: DocReq[];
}

export const REQUIREMENTS: Record<Party, PartyRequirements> = {
  restaurant: {
    party: "restaurant",
    title: "Restaurant or food business",
    summary: "Donate surplus food and get audit-ready records for the enhanced deduction.",
    fields: [
      { key: "legalName", label: "Legal business name", required: true, kind: "text" },
      { key: "dba", label: "Doing business as (name on the door)", required: false, kind: "text" },
      { key: "address", label: "Location address (San Francisco)", required: true, kind: "address" },
      { key: "ein", label: "EIN", required: true, kind: "ein", help: "Format 12-3456789. The deduction belongs to this taxpayer." },
      { key: "entityType", label: "Entity type", required: true, kind: "select", options: ["c_corp", "s_corp", "partnership", "sole_prop"] },
      { key: "contactEmail", label: "Contact email", required: true, kind: "email" },
      { key: "taxableIncome", label: "Estimated taxable income this year (for the 15% limit)", required: false, kind: "number", help: "Can be added later by your accountant." },
    ],
    docs: [
      { key: "business_registration", label: "SF Business Registration Certificate", why: "Confirms the business and matches it to the city's registry.", required: true, expires: true },
      { key: "health_permit", label: "SF DPH health permit", why: "Required to donate prepared food; we also check recent inspection results.", required: true, expires: true },
      { key: "donor_agreement", label: "Food donation agreement (SB 1383)", why: "California requires a written agreement between large food generators and food recovery organizations.", required: true, expires: false, signInApp: true },
    ],
  },
  food_program: {
    party: "food_program",
    title: "Food bank, pantry, shelter or meal program",
    summary: "Receive donations that match what you can accept, with advance notice.",
    fields: [
      { key: "legalName", label: "Organization legal name", required: true, kind: "text" },
      { key: "address", label: "Receiving address (San Francisco)", required: true, kind: "address" },
      { key: "ein", label: "EIN", required: true, kind: "ein" },
      { key: "programType", label: "Program type", required: true, kind: "select", options: ["meal_program", "shelter", "pantry", "food_bank"] },
      { key: "accepts", label: "Food you can accept", required: true, kind: "multiselect", options: ["hot", "cold", "frozen", "ambient"] },
      { key: "coldStorage", label: "Refrigerated storage on site", required: true, kind: "boolean" },
      { key: "receivingHours", label: "Receiving hours", required: true, kind: "hours" },
      { key: "contactEmail", label: "Contact email", required: true, kind: "email" },
    ],
    docs: [
      { key: "irs_determination", label: "IRS 501(c)(3) determination letter", why: "The enhanced deduction (IRC §170(e)(3)) only applies to gifts to qualifying charities that use the food to care for people in need. HQ also checks the EIN in the IRS Tax Exempt Organization Search.", required: true, expires: false },
      { key: "food_safety", label: "Food safety permit or food handler certificate", why: "Shows the site can store and serve donated food safely.", required: true, expires: true },
      { key: "recipient_agreement", label: "Food recovery agreement (SB 1383)", why: "The written agreement donors need for SB 1383, and the use-of-property statement for the donor's tax record.", required: true, expires: false, signInApp: true },
    ],
  },
  driver: {
    party: "driver",
    title: "Paid driver",
    summary: "Earn money moving food from restaurants to food programs, sized to your trunk.",
    fields: [
      { key: "fullName", label: "Full name", required: true, kind: "text" },
      { key: "dateOfBirth", label: "Date of birth", required: true, kind: "date", help: "You must be at least 18." },
      { key: "phone", label: "Mobile phone", required: true, kind: "phone" },
      { key: "vehicle", label: "Vehicle (year, make, model)", required: true, kind: "text" },
      { key: "trunkCuFt", label: "Trunk space (cu ft)", required: true, kind: "number" },
      { key: "equipment", label: "Equipment", required: false, kind: "multiselect", options: ["insulated_bags", "cooler", "refrigerated"] },
    ],
    docs: [
      { key: "drivers_license", label: "Driver's license (front)", why: "Confirms you can legally drive.", required: true, expires: true },
      { key: "auto_insurance", label: "Proof of auto insurance", why: "Required for every trip.", required: true, expires: true },
      { key: "background_check", label: "Background check", why: "Run by a screening provider after you consent. We only see the result.", required: true, expires: false, external: true },
      { key: "payout_account", label: "Payout account", why: "Set up with the payments provider. Direkt never sees your bank details.", required: true, expires: false, external: true },
    ],
  },
  volunteer: {
    party: "volunteer",
    title: "Student volunteer driver",
    summary: "Log verified service hours by driving donations for food programs.",
    fields: [
      { key: "fullName", label: "Full name", required: true, kind: "text" },
      { key: "dateOfBirth", label: "Date of birth", required: true, kind: "date", help: "You must be at least 18 to drive." },
      { key: "school", label: "School", required: true, kind: "text" },
      { key: "studentId", label: "Student ID (for your hours log)", required: false, kind: "text" },
      { key: "email", label: "Email", required: true, kind: "email" },
      { key: "trunkCuFt", label: "Trunk space (cu ft)", required: true, kind: "number" },
      { key: "equipment", label: "Equipment", required: false, kind: "multiselect", options: ["insulated_bags", "cooler"] },
    ],
    docs: [
      { key: "drivers_license", label: "Driver's license (front)", why: "Confirms you can legally drive.", required: true, expires: true },
      { key: "auto_insurance", label: "Proof of auto insurance", why: "Required for every trip.", required: true, expires: true },
      { key: "volunteer_waiver", label: "Volunteer liability waiver", why: "Covers you and the food programs while you volunteer.", required: true, expires: false, signInApp: true },
    ],
  },
  carrier: {
    party: "carrier",
    title: "Food rescue or refrigerated carrier",
    summary: "Take larger and refrigerated loads, and get manifests for your drivers.",
    fields: [
      { key: "legalName", label: "Company legal name", required: true, kind: "text" },
      { key: "ein", label: "EIN", required: true, kind: "ein" },
      { key: "contactEmail", label: "Dispatch contact email", required: true, kind: "email" },
      { key: "fleet", label: "Vehicles (count, refrigerated count)", required: true, kind: "text" },
    ],
    docs: [
      { key: "insurance_coi", label: "Certificate of insurance (commercial auto)", why: "Covers your vehicles and drivers on Direkt routes.", required: true, expires: true },
      { key: "carrier_agreement", label: "Carrier services agreement", why: "Terms for routes, manifests and food-safety handling.", required: true, expires: false, signInApp: true },
      { key: "reefer_logs", label: "Sample refrigeration temperature log", why: "Shows cold loads stay at 41°F or below.", required: false, expires: false },
    ],
  },
};

// ---------- applications ----------

export type DocStatus = "missing" | "uploaded" | "verified" | "rejected";
export type AppStatus = "draft" | "submitted" | "needs_info" | "approved" | "rejected";

export interface DocRecord {
  key: string;
  status: DocStatus;
  fileRef?: string; // Base44 file storage URL (or "signed:<timestamp>" for in-app signatures)
  fileName?: string;
  expiresOn?: string; // YYYY-MM-DD, for documents that expire
  note?: string; // reviewer's reason when rejected
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface Application {
  id: string;
  party: Party;
  fields: Record<string, unknown>;
  docs: Record<string, DocRecord>;
  status: AppStatus;
  /** Link to a public record, e.g. the DataSF restaurant id or a receiver candidate id. */
  linkedRecordId?: string;
  history: { at: string; by: "applicant" | "hq" | "system"; event: string; note?: string }[];
  createdAt: string;
}

export function newApplication(party: Party, id: string, now = new Date().toISOString()): Application {
  const docs: Record<string, DocRecord> = {};
  for (const d of REQUIREMENTS[party].docs) docs[d.key] = { key: d.key, status: "missing" };
  return { id, party, fields: {}, docs, status: "draft", history: [{ at: now, by: "system", event: "created" }], createdAt: now };
}

/** What's still missing or invalid. Empty means it can be submitted. */
export function validateApplication(app: Application, now = new Date().toISOString()): string[] {
  const req = REQUIREMENTS[app.party];
  const problems: string[] = [];
  for (const f of req.fields) {
    const v = app.fields[f.key];
    const empty = v == null || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (f.required) problems.push(`${f.label} is required`);
      continue;
    }
    const err = checkField(f, v, now);
    if (err) problems.push(`${f.label}: ${err}`);
  }
  for (const d of req.docs) {
    const rec = app.docs[d.key];
    if (!d.required || d.external) continue;
    if (!rec || rec.status === "missing" || !rec.fileRef) problems.push(d.signInApp ? `Sign the ${d.label}` : `Upload your ${d.label}`);
    else if (rec.status === "rejected") problems.push(`${d.label} was rejected: ${rec.note ?? "upload a new one"}`);
    else if (d.expires && !rec.expiresOn) problems.push(`${d.label}: add its expiration date`);
    else if (d.expires && rec.expiresOn! <= now.slice(0, 10)) problems.push(`${d.label} has expired`);
  }
  return problems;
}

export function setField(app: Application, key: string, value: unknown): Application {
  if (!REQUIREMENTS[app.party].fields.some((f) => f.key === key)) throw new Error(`Unknown field ${key}`);
  if (app.status === "approved" || app.status === "rejected") throw new Error("This application is closed; changes go through HQ");
  return { ...app, fields: { ...app.fields, [key]: value } };
}

/** Records an upload (or in-app signature) for a document. Re-uploading resets it to unreviewed. */
export function attachDocument(app: Application, key: string, file: { fileRef: string; fileName?: string; expiresOn?: string }, now = new Date().toISOString()): Application {
  const d = REQUIREMENTS[app.party].docs.find((x) => x.key === key);
  if (!d) throw new Error(`Unknown document ${key}`);
  if (d.external) throw new Error(`${d.label} is completed with an outside provider`);
  if (!/^(https:\/\/\S+|signed:\S+)$/.test(file.fileRef)) throw new Error("fileRef must be a stored https file URL or an in-app signature");
  if (file.expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(file.expiresOn)) throw new Error("expiresOn must be YYYY-MM-DD");
  const status: AppStatus = app.status === "needs_info" ? "needs_info" : app.status;
  return {
    ...app,
    status,
    docs: { ...app.docs, [key]: { key, status: "uploaded", fileRef: file.fileRef, fileName: file.fileName, expiresOn: file.expiresOn } },
    history: [...app.history, { at: now, by: "applicant", event: d.signInApp ? `signed ${key}` : `uploaded ${key}` }],
  };
}

/** Status from an outside provider (background check, payouts). */
export function setExternalStatus(app: Application, key: string, status: "verified" | "rejected", now = new Date().toISOString()): Application {
  const d = REQUIREMENTS[app.party].docs.find((x) => x.key === key);
  if (!d?.external) throw new Error(`${key} isn't handled by an outside provider`);
  return {
    ...app,
    docs: { ...app.docs, [key]: { key, status, reviewedBy: "provider", reviewedAt: now } },
    history: [...app.history, { at: now, by: "system", event: `${key} ${status}` }],
  };
}

export function submitApplication(app: Application, now = new Date().toISOString()): Application {
  if (app.status !== "draft" && app.status !== "needs_info") throw new Error(`Can't submit an application that is ${app.status}`);
  const problems = validateApplication(app, now);
  if (problems.length) throw Object.assign(new Error("Application isn't complete"), { problems });
  return { ...app, status: "submitted", history: [...app.history, { at: now, by: "applicant", event: "submitted" }] };
}

/** HQ verifies or rejects one document. */
export function reviewDocument(app: Application, key: string, decision: "verified" | "rejected", reviewer: string, note?: string, now = new Date().toISOString()): Application {
  if (app.status !== "submitted" && app.status !== "needs_info") throw new Error("Only submitted applications can be reviewed");
  const rec = app.docs[key];
  if (!rec || rec.status === "missing") throw new Error("Nothing uploaded to review");
  if (decision === "rejected" && !note?.trim()) throw new Error("Say why the document was rejected");
  return {
    ...app,
    docs: { ...app.docs, [key]: { ...rec, status: decision, note: note?.trim(), reviewedBy: reviewer, reviewedAt: now } },
    history: [...app.history, { at: now, by: "hq", event: `${decision} ${key}`, note }],
  };
}

/** HQ's decision. Approval requires every required document verified and nothing expired. */
export function decideApplication(app: Application, decision: "approve" | "needs_info" | "reject", reviewer: string, note?: string, now = new Date().toISOString()): Application {
  if (app.status !== "submitted" && app.status !== "needs_info") throw new Error("Only submitted applications can be decided");
  if (decision === "approve") {
    const blockers = approvalBlockers(app, now);
    if (blockers.length) throw Object.assign(new Error("Can't approve yet"), { problems: blockers });
  }
  if (decision !== "approve" && !note?.trim()) throw new Error("Add a note for the applicant");
  const status: AppStatus = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "needs_info";
  return { ...app, status, history: [...app.history, { at: now, by: "hq", event: status, note: note?.trim() || `by ${reviewer}` }] };
}

export function approvalBlockers(app: Application, now = new Date().toISOString()): string[] {
  const out = validateApplication(app, now);
  for (const d of REQUIREMENTS[app.party].docs) {
    if (d.required && app.docs[d.key]?.status !== "verified") out.push(`${d.label} isn't verified`);
  }
  return [...new Set(out)];
}

// ---------- eligibility ----------

/** Can this party take part tonight? Approved, and no required document expired since. */
export function isEligible(app: Application, now = new Date().toISOString()): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (app.status !== "approved") reasons.push(`Application is ${app.status.replace("_", " ")}`);
  for (const d of REQUIREMENTS[app.party].docs) {
    const rec = app.docs[d.key];
    if (d.required && d.expires && rec?.expiresOn && rec.expiresOn <= now.slice(0, 10)) reasons.push(`${d.label} expired ${rec.expiresOn}`);
  }
  return { eligible: reasons.length === 0, reasons };
}

/** Ids allowed into matching/dispatch: filter restaurants, receivers and drivers with this. */
export function eligibleIds(apps: Application[], party: Party | Party[], now = new Date().toISOString()): Set<string> {
  const parties = Array.isArray(party) ? party : [party];
  return new Set(apps.filter((a) => parties.includes(a.party) && isEligible(a, now).eligible).map((a) => a.linkedRecordId ?? a.id));
}

/** Documents expiring within `days`, for reminder emails. */
export function expiringSoon(apps: Application[], days = 30, now = new Date().toISOString()) {
  const today = now.slice(0, 10);
  const limit = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const out: { applicationId: string; party: Party; doc: string; expiresOn: string }[] = [];
  for (const a of apps) {
    if (a.status !== "approved") continue;
    for (const d of REQUIREMENTS[a.party].docs) {
      const e = a.docs[d.key]?.expiresOn;
      if (d.expires && e && e > today && e <= limit) out.push({ applicationId: a.id, party: a.party, doc: d.label, expiresOn: e });
    }
  }
  return out.sort((x, y) => x.expiresOn.localeCompare(y.expiresOn));
}

// ---------- field checks ----------

function checkField(f: FieldReq, v: unknown, now: string): string | null {
  switch (f.kind) {
    case "ein":
      return /^\d{2}-\d{7}$/.test(String(v)) ? null : "use the format 12-3456789";
    case "email":
      return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v)) ? null : "not a valid email";
    case "phone":
      return String(v).replace(/\D/g, "").length >= 10 ? null : "enter a 10-digit phone number";
    case "number":
      return Number.isFinite(Number(v)) && Number(v) >= 0 ? null : "must be a number";
    case "date": {
      const d = String(v);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return "use YYYY-MM-DD";
      if (f.key === "dateOfBirth" && ageOn(d, now) < 18) return "you must be at least 18 to drive";
      return null;
    }
    case "select":
      return f.options!.includes(String(v)) ? null : `choose one of ${f.options!.join(", ")}`;
    case "multiselect":
      return Array.isArray(v) && v.every((x) => f.options!.includes(String(x))) ? null : "unknown option";
    case "boolean":
      return typeof v === "boolean" ? null : "yes or no";
    case "hours":
      return typeof v === "object" && v !== null && Object.keys(v as object).length > 0 ? null : "add at least one receiving window";
    default:
      return String(v).trim().length > 1 ? null : "too short";
  }
}

function ageOn(dob: string, now: string): number {
  const [y, m, d] = dob.split("-").map(Number);
  const t = new Date(now);
  let age = t.getUTCFullYear() - y;
  if (t.getUTCMonth() + 1 < m || (t.getUTCMonth() + 1 === m && t.getUTCDate() < d)) age--;
  return age;
}
