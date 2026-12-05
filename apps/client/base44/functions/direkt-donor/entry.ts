// Base44 backend function `direkt-donor`: stores what a donor logs on the Log surplus screen.
// Every call is scoped to the signed-in user; nobody can read or change another user's entries.
//
// POST { action, ... }:
//   list                     → { entries: SurplusEntry[] }   the caller's entries, oldest first
//   save   { entry }         → { ok: true }                  add or replace one entry (by entry.id)
//   remove { id }            → { ok: true }

import { createClientFromRequest } from "npm:@base44/sdk";

const MAX_ITEMS = 200;

export default async function (req: Request): Promise<Response> {
  if (req.method !== "POST") return Response.json({ error: "POST { action, ... }" }, { status: 405 });
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user?.email) return Response.json({ error: "Sign in required" }, { status: 401 });
  const db = base44.asServiceRole.entities.SurplusLog;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const mine = async () => ((await db.filter({ owner: user.email })) as any[]).filter((r) => r.owner === user.email);

  try {
    if (body.action === "list") {
      const rows = await mine();
      const entries = rows.map((r) => r.entry).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      return Response.json({ entries });
    }

    if (body.action === "save") {
      const e = body.entry;
      const bad = !e || typeof e.id !== "string" || typeof e.locationId !== "string" || Number.isNaN(Date.parse(e.readyAt)) ||
        !Array.isArray(e.items) || e.items.length === 0 || e.items.length > MAX_ITEMS;
      if (bad) return Response.json({ error: "entry needs id, locationId, readyAt and 1–200 items" }, { status: 400 });
      const entry = { id: e.id, locationId: e.locationId, readyAt: e.readyAt, safeHarbor: Boolean(e.safeHarbor), items: e.items, createdAt: e.createdAt ?? new Date().toISOString() };
      const service_date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(entry.readyAt));
      const existing = (await mine()).find((r) => r.entry_id === entry.id);
      if (existing) await db.update(existing.id, { entry, service_date });
      else await db.create({ owner: user.email, entry_id: entry.id, service_date, entry });
      return Response.json({ ok: true });
    }

    if (body.action === "remove") {
      const existing = (await mine()).find((r) => r.entry_id === body.id);
      if (existing) await db.delete(existing.id);
      return Response.json({ ok: true });
    }

    return Response.json({ error: `Unknown action "${body.action}"` }, { status: 400 });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
