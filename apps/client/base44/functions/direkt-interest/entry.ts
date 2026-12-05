// Base44 backend function `direkt-interest`: the public "register interest" form.
// No sign-in needed. Documents go to PRIVATE file storage (signed URLs only) and the
// registration to the InterestRegistration entity, which browsers can't read.
//
// POST { action: "register", party, entityName, contact: { name, email, phone? }, fields, documents: [...], website? }
//   documents: [{ key, label, fileName, mimeType, base64, expiresOn? }] for uploads
//              [{ key, label, signedBy }] for agreements signed by typing a name
//   → { ok: true, reference, entityName, contactName, contactEmail, party }
//
// Abuse limits: honeypot field, file type/size caps, and one open registration per email + party.
//
// Staff feed for Direkt HQ (a separate Base44 app), server to server only. Needs header
// x-direkt-feed-key matching the INTEREST_FEED_KEY secret set in both apps:
//   POST { action: "list" }                         → { registrations: [...] } newest first, documents with 1-hour signed URLs
//   POST { action: "setStatus", reference, status } → { ok: true }

import { createClientFromRequest } from "npm:@base44/sdk";
import { secrets } from "base44:runtime";

const PARTIES = ["restaurant", "food_program", "driver", "volunteer", "carrier"];
const MIME = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic", "image/webp"]);
const MAX_FILE = 4 * 1024 * 1024; // 4 MB each
const MAX_TOTAL = 10 * 1024 * 1024;
const MAX_DOCS = 6;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const text = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export default async function (req: Request): Promise<Response> {
  if (req.method !== "POST") return Response.json({ error: "POST { action: \"register\", ... }" }, { status: 405 });
  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }
  if (body?.action === "list" || body?.action === "setStatus") return staffFeed(req, body);
  if (body?.action !== "register") return Response.json({ error: `Unknown action "${body?.action}"` }, { status: 400 });
  if (text(body.website)) return Response.json({ ok: true, reference: "INT-RECEIVED" }); // honeypot: bots fill hidden fields

  const party = text(body.party, 20);
  const entityName = text(body.entityName);
  const contactName = text(body.contact?.name);
  const contactEmail = text(body.contact?.email, 254).toLowerCase();
  const contactPhone = text(body.contact?.phone, 40);
  const problems: string[] = [];
  if (!PARTIES.includes(party)) problems.push("Choose who you're registering as");
  if (entityName.length < 2) problems.push("Add the business, organization or your name");
  if (contactName.length < 2) problems.push("Add a contact name");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) problems.push("Add a valid contact email");
  const docs = Array.isArray(body.documents) ? body.documents.slice(0, MAX_DOCS + 1) : [];
  if (docs.length > MAX_DOCS) problems.push(`Attach at most ${MAX_DOCS} documents`);
  let total = 0;
  for (const d of docs) {
    if (d?.base64 != null) {
      const size = Math.floor((String(d.base64).length * 3) / 4);
      total += size;
      if (!MIME.has(String(d.mimeType))) problems.push(`${text(d.label) || "A document"}: upload a PDF or photo`);
      if (size > MAX_FILE) problems.push(`${text(d.label) || "A document"} is over 4 MB`);
    }
  }
  if (total > MAX_TOTAL) problems.push("Documents add up to more than 10 MB; attach smaller files");
  if (problems.length) return Response.json({ ok: false, problems }, { status: 400 });

  const base44 = createClientFromRequest(req);
  const db = base44.asServiceRole.entities.InterestRegistration;
  try {
    const existing = ((await db.filter({ contact_email: contactEmail, party })) as any[]).find((r) => r.status === "new");
    if (existing) {
      return Response.json({ ok: true, duplicate: true, reference: existing.reference, entityName: existing.entity_name, contactName: existing.contact_name, contactEmail, party });
    }

    const stored = [];
    for (const d of docs) {
      const key = text(d.key, 60);
      const label = text(d.label);
      if (d.signedBy) {
        stored.push({ key, label, signedBy: text(d.signedBy), signedAt: new Date().toISOString() });
        continue;
      }
      if (d.base64 == null) continue;
      const bytes = Uint8Array.from(atob(String(d.base64)), (c) => c.charCodeAt(0));
      const fileName = text(d.fileName, 120).replace(/[^\w.\- ]+/g, "_") || `${key}.bin`;
      const file = new File([bytes], fileName, { type: String(d.mimeType) });
      const { file_uri } = await base44.asServiceRole.integrations.Core.UploadPrivateFile({ file });
      stored.push({ key, label, file_uri, fileName, size: bytes.length, expiresOn: text(d.expiresOn, 10) || undefined });
    }

    const reference = `INT-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join("")}`;
    const fields = typeof body.fields === "object" && body.fields ? JSON.parse(JSON.stringify(body.fields).slice(0, 20000)) : {};
    await db.create({
      reference, party, entity_name: entityName, contact_name: contactName, contact_email: contactEmail, contact_phone: contactPhone,
      fields, documents: stored, status: "new", submitted_at: new Date().toISOString(),
    });
    return Response.json({ ok: true, reference, entityName, contactName, contactEmail, party });
  } catch (err) {
    return Response.json({ error: `Couldn't save your registration: ${(err as Error).message}` }, { status: 500 });
  }
}

const STATUSES = ["new", "contacted", "onboarding", "closed"];

function sameKey(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function staffFeed(req: Request, body: any): Promise<Response> {
  const key = secrets.get("INTEREST_FEED_KEY") ?? "";
  if (!sameKey(req.headers.get("x-direkt-feed-key") ?? "", key)) return Response.json({ error: "Not allowed" }, { status: 403 });
  const base44 = createClientFromRequest(req);
  const db = base44.asServiceRole.entities.InterestRegistration;
  try {
    if (body.action === "setStatus") {
      if (!STATUSES.includes(body.status)) return Response.json({ error: `status must be one of ${STATUSES.join(", ")}` }, { status: 400 });
      const row = ((await db.filter({ reference: String(body.reference ?? "") })) as any[])[0];
      if (!row) return Response.json({ error: "No registration with that reference" }, { status: 404 });
      await db.update(row.id, { status: body.status });
      return Response.json({ ok: true });
    }
    const rows = ((await db.list()) as any[]).sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)));
    const registrations = [];
    for (const r of rows) {
      const documents = [];
      for (const d of r.documents ?? []) {
        let url: string | undefined;
        if (d.file_uri) {
          url = (await base44.asServiceRole.integrations.Core.CreateFileSignedUrl({ file_uri: d.file_uri, expires_in: 3600 }).catch(() => null))?.signed_url;
        }
        documents.push({ key: d.key, label: d.label, fileName: d.fileName, size: d.size, expiresOn: d.expiresOn, signedBy: d.signedBy, url });
      }
      registrations.push({
        reference: r.reference, party: r.party, entityName: r.entity_name, contactName: r.contact_name, contactEmail: r.contact_email,
        contactPhone: r.contact_phone, fields: r.fields ?? {}, documents, status: r.status ?? "new", submittedAt: r.submitted_at,
      });
    }
    return Response.json({ registrations });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
