// Validation for hand-converted receiver records. The SF Environment food
// recovery list and SF HSA free meal sites list are published as web pages/PDFs,
// not APIs, so Track A converts entries by hand into data/receivers.json.
// This catches the mistakes that would silently break routing.

import type { ReceiverRecord, Weekday } from "../contracts.ts";
import { WEEKDAYS } from "../contracts.ts";
import { parseTime } from "../routing.ts";

export const RECEIVER_SOURCES = {
  sfEnvironment: {
    name: "SF Environment: Food Waste Prevention and Food Recovery Resources",
    url: "https://www.sfenvironment.org/",
  },
  sfHsaMeals: {
    name: "SF Human Services Agency: Free Meal Sites",
    url: "https://www.sfhsa.org/",
  },
};

export function validateReceivers(records: unknown): { receivers: ReceiverRecord[]; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(records)) return { receivers: [], errors: ["Expected an array of receivers"] };
  const ok: ReceiverRecord[] = [];
  const ids = new Set<string>();
  records.forEach((r: any, i) => {
    const where = `receivers[${i}]${r?.id ? ` (${r.id})` : ""}`;
    const e: string[] = [];
    if (!r?.id || typeof r.id !== "string") e.push("id is required");
    else if (ids.has(r.id)) e.push("duplicate id");
    if (!r?.name) e.push("name is required");
    if (!r?.address) e.push("address is required");
    if ((r?.lat == null) !== (r?.lng == null)) e.push("lat and lng must both be set or both omitted");
    if (!r?.source?.name || !r?.source?.retrievedOn) e.push("source.name and source.retrievedOn are required");
    if (!Array.isArray(r?.acceptsTemps) || r.acceptsTemps.some((t: string) => !["ambient", "hot", "cold"].includes(t))) {
      e.push('acceptsTemps must be a list of "ambient" | "hot" | "cold"');
    }
    for (const k of ["acceptsDropoff", "canPickUp", "hasColdStorage"]) {
      if (typeof r?.[k] !== "boolean") e.push(`${k} must be true/false`);
    }
    const hours = r?.receivingHours;
    if (!hours || typeof hours !== "object") e.push("receivingHours is required (use {} if unknown)");
    else {
      for (const [day, list] of Object.entries(hours)) {
        if (!WEEKDAYS.includes(day as Weekday)) e.push(`receivingHours: unknown day "${day}"`);
        if (!Array.isArray(list)) {
          e.push(`receivingHours.${day} must be a list`);
          continue;
        }
        for (const h of list as any[]) {
          try {
            if (parseTime(h.close) <= parseTime(h.open)) e.push(`receivingHours.${day}: close must be after open`);
          } catch (err) {
            e.push(`receivingHours.${day}: ${(err as Error).message}`);
          }
        }
      }
    }
    if (e.length) errors.push(...e.map((m) => `${where}: ${m}`));
    else {
      ids.add(r.id);
      ok.push(r as ReceiverRecord);
    }
  });
  return { receivers: ok, errors };
}
