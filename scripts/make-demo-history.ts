// Generates SYNTHETIC donation histories for the two demo accounts, used by /record and /cfo:
//   data/history.json          the restaurant group (data/group.json), evening pickups
//   data/history-grocery.json  the grocery account (data/grocery-group.json), morning pickups
// Deterministic, so re-running gives the same files.
//
//   node scripts/make-demo-history.ts
//
// Locations and menu come from the demo data. Receivers are fictional on purpose: these
// records include signed acknowledgments, and we won't put a real charity's name on a fake one.
// Every record built from this file is watermarked as demo data.

import { readFile, writeFile } from "node:fs/promises";
import { CATEGORIES, type Channel, type FoodCategory, type MenuItem, type Restaurant } from "../lib/types.ts";
import { preparedFoodHold } from "../lib/surplus.ts";
import type { DonationHistory, HistoryDonation, HistoryReceiver } from "../lib/records.ts";

const root = new URL("../", import.meta.url);
const json = async (p: string) => JSON.parse(await readFile(new URL(p, root), "utf8"));
const menu: MenuItem[] = (await json("data/menu.json")).items;
const restaurants: Restaurant[] = (await json("data/demo-restaurants.json")).restaurants;

const receivers: HistoryReceiver[] = [
  { id: "rcv-demo-1", name: "Harbor Light Community Kitchen (demo)", address: "Demo address, San Francisco, CA", ein: null, kind: "meal_program", contact: "Demo contact", agreementOnFile: true },
  { id: "rcv-demo-2", name: "Mission Neighbors Pantry (demo)", address: "Demo address, San Francisco, CA", ein: null, kind: "pantry", contact: "Demo contact", agreementOnFile: true },
  { id: "rcv-demo-3", name: "Tenderloin Supper Program (demo)", address: "Demo address, San Francisco, CA", ein: null, kind: "meal_program", contact: "Demo contact", agreementOnFile: true },
  { id: "rcv-demo-4", name: "Sunset Family Food Bank (demo)", address: "Demo address, San Francisco, CA", ein: null, kind: "pantry", contact: "Demo contact", agreementOnFile: true },
];

const from = new Date("2026-09-01T12:00:00Z");
const to = new Date("2026-11-30T12:00:00Z");

interface Spec {
  groupFile: string;
  out: string;
  channel: Channel;
  idPrefix: string;
  seed: number;
  nightsPerWeek: (li: number) => number;
  firstPickupMin: number; // earliest pickup, minutes after midnight
  pickupSpreadMin: number;
  quantity: (m: MenuItem, rnd: () => number) => number;
  maxItems: number;
  note: string;
}

async function generate(spec: Spec) {
  const group = await json(spec.groupFile);
  const locations = (group.locationIds as string[]).map((id) => restaurants.find((r) => r.id === id)!);
  const items = menu.filter((m) => (m.channel ?? "restaurant") === spec.channel);

  let seed = spec.seed;
  const rnd = () => {
    let t = (seed = (seed + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const donations: HistoryDonation[] = [];

  for (const [li, loc] of locations.entries()) {
    const hold = preparedFoodHold(loc);
    const allowed = items.filter((m) => !(hold && CATEGORIES[m.category].prepared));
    const perWeek = spec.nightsPerWeek(li);
    // Each location mostly gives to one or two receivers near it (a standing arrangement).
    const usual = [receivers[li % receivers.length], receivers[(li + 1) % receivers.length]];
    for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
      if (rnd() > perWeek / 7) continue;
      const date = d.toISOString().slice(0, 10);
      const n = 1 + Math.floor(rnd() * spec.maxItems);
      const chosen = new Set<MenuItem>();
      while (chosen.size < Math.min(n, allowed.length)) chosen.add(pick(allowed));
      const lines = [...chosen].map((m, k) => {
        const quantity = spec.quantity(m, rnd);
        return {
          id: `${date}-${li}-${k}`,
          sku: m.sku,
          name: m.name,
          category: m.category as FoodCategory,
          quantity,
          unit: m.unit,
          pounds: Math.round(quantity * m.lbsPerUnit * 10) / 10,
          unitFmv: m.unitPrice,
          unitBasis: m.unitCost,
        };
      });
      const receiver = rnd() < 0.8 ? usual[0] : usual[1];
      const pickupMin = spec.firstPickupMin + Math.floor(rnd() * spec.pickupSpreadMin);
      const rideMin = 12 + Math.floor(rnd() * 25);
      const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const tc = lines.some((i) => CATEGORIES[i.category].tempControlled);
      const hot = lines.some((i) => i.category === "hot_prepared");
      // A load of only frozen food travels frozen (0–9°F); anything else chilled rides at fridge temperature.
      const frozen = lines.filter((i) => CATEGORIES[i.category].tempControlled).every((i) => i.category === "frozen");
      donations.push({
        id: `${spec.idPrefix}-${date.replaceAll("-", "")}-${String(li + 1).padStart(2, "0")}`,
        locationId: loc.id,
        receiverId: receiver.id,
        date,
        pickedUpAt: `${date}T${hhmm(pickupMin)}:00-08:00`,
        deliveredAt: `${date}T${hhmm(pickupMin + rideMin)}:00-08:00`,
        safeHarbor: true,
        items: lines,
        pickupTempF: tc ? (hot ? 150 + Math.floor(rnd() * 15) : frozen ? Math.floor(rnd() * 6) : 34 + Math.floor(rnd() * 5)) : null,
        dropoffTempF: tc ? (hot ? 140 + Math.floor(rnd() * 12) : frozen ? 2 + Math.floor(rnd() * 8) : 35 + Math.floor(rnd() * 5)) : null,
        receivedBy: "Demo receiving staff",
        acknowledgedAt: `${date}T${hhmm(pickupMin + rideMin + 5)}:00-08:00`,
      });
    }
  }

  const history: DonationHistory = {
    _note: spec.note,
    demo: true,
    period: { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) },
    receivers,
    donations,
  };
  await writeFile(new URL(spec.out, root), JSON.stringify(history, null, 1) + "\n");
  console.log(`Wrote ${spec.out}: ${donations.length} donations, ${history.period.from} to ${history.period.to}`);
}

await generate({
  groupFile: "data/group.json",
  out: "data/history.json",
  channel: "restaurant",
  idPrefix: "DON",
  seed: 20260901,
  nightsPerWeek: (li) => 2 + (li % 3), // 2–4
  firstPickupMin: 20 * 60,
  pickupSpreadMin: 150,
  quantity: (m, rnd) => (m.unit === "lb" ? 4 + Math.floor(rnd() * 12) : 1 + Math.floor(rnd() * 5)),
  maxItems: 4,
  note:
    "SYNTHETIC demo history for the demo group in data/group.json. Restaurants are real SF businesses " +
    "(DataSF) with made-up shared ownership; receivers, donations, weights, temperatures and signatures " +
    "are all invented. Never file anything built from this file.",
});

await generate({
  groupFile: "data/grocery-group.json",
  out: "data/history-grocery.json",
  channel: "grocery",
  idPrefix: "GRO",
  seed: 20260902,
  nightsPerWeek: (li) => 3 + (li % 3), // 3–5 morning pulls a week
  firstPickupMin: 9 * 60,
  pickupSpreadMin: 150,
  // Cases come off the shelf one to four at a time; single items (chickens, loaves) by the dozen.
  quantity: (m, rnd) => (m.unit.startsWith("case") ? 1 + Math.floor(rnd() * 4) : 6 + Math.floor(rnd() * 19)),
  maxItems: 5,
  note:
    "SYNTHETIC demo history for the grocery account in data/grocery-group.json. Stores are real SF businesses " +
    "(DataSF) with made-up shared ownership; receivers, donations, weights, temperatures and signatures " +
    "are all invented. Never file anything built from this file.",
});
