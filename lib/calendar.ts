// San Francisco demand calendar: the days and events that change how much surplus
// restaurants produce. Holidays are computed from their rules (no lookup service).
// Events (games, conventions, festivals) are inputs with a source, because their
// dates change every year. Pull them from the venue or organizer schedule.

import type { LatLng } from "./types.ts";

export interface SpecialDay {
  date: string; // YYYY-MM-DD
  key: string; // stable id used to learn this day's effect across years, e.g. "thanksgiving"
  name: string;
}

export type EventType = "sports" | "convention" | "festival" | "concert" | "parade" | "other";

export interface SfEvent {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD (one record per day for multi-day events)
  type: EventType;
  venue?: VenueKey;
  location?: LatLng; // when the venue isn't in SF_VENUES
  radiusMiles?: number; // restaurants within this distance are affected (default 1)
  attendance?: number;
  source: { name: string; url?: string; retrievedOn: string };
}

/** Major SF venues (approximate centroids). */
export const SF_VENUES = {
  oracle_park: { name: "Oracle Park", lat: 37.7786, lng: -122.3893 },
  chase_center: { name: "Chase Center", lat: 37.768, lng: -122.3877 },
  moscone_center: { name: "Moscone Center", lat: 37.7842, lng: -122.4016 },
  golden_gate_park_polo: { name: "Golden Gate Park Polo Field", lat: 37.768, lng: -122.493 },
  civic_center_plaza: { name: "Civic Center Plaza", lat: 37.7793, lng: -122.4193 },
  bill_graham_auditorium: { name: "Bill Graham Civic Auditorium", lat: 37.7783, lng: -122.4177 },
  embarcadero: { name: "The Embarcadero (Ferry Building)", lat: 37.7955, lng: -122.3937 },
  kezar_stadium: { name: "Kezar Stadium", lat: 37.7669, lng: -122.4554 },
} as const satisfies Record<string, { name: string } & LatLng>;
export type VenueKey = keyof typeof SF_VENUES;

// Lunar New Year has no simple rule, so dates come from the published calendar.
const LUNAR_NEW_YEAR: Record<number, string> = {
  2025: "2025-01-29",
  2026: "2026-02-17",
  2027: "2027-02-06",
  2028: "2028-01-26",
  2029: "2029-02-13",
  2030: "2030-02-03",
};

/** Holidays and observances that move restaurant volume, for one year. */
export function sfSpecialDays(year: number): SpecialDay[] {
  const d = (m: number, day: number) => iso(year, m, day);
  const days: SpecialDay[] = [
    { date: d(1, 1), key: "new_years_day", name: "New Year's Day" },
    { date: nthWeekday(year, 1, 1, 3), key: "mlk_day", name: "Martin Luther King Jr. Day" },
    { date: nthWeekday(year, 2, 0, 2), key: "super_bowl", name: "Super Bowl Sunday (second Sunday in February)" },
    { date: d(2, 14), key: "valentines", name: "Valentine's Day" },
    { date: nthWeekday(year, 2, 1, 3), key: "presidents_day", name: "Presidents' Day" },
    { date: d(3, 17), key: "st_patricks", name: "St. Patrick's Day" },
    { date: easter(year), key: "easter", name: "Easter Sunday" },
    { date: nthWeekday(year, 5, 0, 2), key: "mothers_day", name: "Mother's Day" },
    { date: lastWeekday(year, 5, 1), key: "memorial_day", name: "Memorial Day" },
    { date: nthWeekday(year, 6, 0, 3), key: "fathers_day", name: "Father's Day" },
    { date: d(6, 19), key: "juneteenth", name: "Juneteenth" },
    { date: lastWeekday(year, 6, 0), key: "sf_pride", name: "SF Pride Parade (last Sunday in June)" },
    { date: d(7, 4), key: "independence_day", name: "Independence Day" },
    { date: nthWeekday(year, 9, 1, 1), key: "labor_day", name: "Labor Day" },
    { date: nthWeekday(year, 10, 1, 2), key: "indigenous_peoples_day", name: "Indigenous Peoples' Day" },
    { date: d(10, 31), key: "halloween", name: "Halloween" },
    { date: d(11, 11), key: "veterans_day", name: "Veterans Day" },
    { date: addDays(nthWeekday(year, 11, 4, 4), -1), key: "thanksgiving_eve", name: "Day before Thanksgiving" },
    { date: nthWeekday(year, 11, 4, 4), key: "thanksgiving", name: "Thanksgiving" },
    { date: addDays(nthWeekday(year, 11, 4, 4), 1), key: "black_friday", name: "Day after Thanksgiving" },
    { date: d(12, 24), key: "christmas_eve", name: "Christmas Eve" },
    { date: d(12, 25), key: "christmas", name: "Christmas Day" },
    { date: d(12, 31), key: "new_years_eve", name: "New Year's Eve" },
  ];
  if (LUNAR_NEW_YEAR[year]) days.push({ date: LUNAR_NEW_YEAR[year], key: "lunar_new_year", name: "Lunar New Year" });
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

export function specialDaysBetween(from: string, to: string): SpecialDay[] {
  const out: SpecialDay[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const s of sfSpecialDays(y)) if (s.date >= from && s.date <= to) out.push(s);
  }
  return out;
}

export function eventLocation(e: SfEvent): LatLng | null {
  if (e.location) return e.location;
  if (e.venue) return SF_VENUES[e.venue];
  return null;
}

// ---------- date helpers (UTC-safe, date-only) ----------

export function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function addDays(date: string, n: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function weekdayIndex(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** n-th given weekday (0=Sun) of a month, e.g. 4th Thursday of November. */
export function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  return iso(y, m, day);
}

export function lastWeekday(y: number, m: number, weekday: number): string {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return iso(y, m, lastDay - ((last - weekday + 7) % 7));
}

/** Gregorian Easter (anonymous algorithm). */
export function easter(y: number): string {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(y, month, day);
}
