/**
 * Runs the matching engine on the seed scenario and prints where each batch goes.
 *
 *   node scripts/demo-matching.ts            # restaurant scenario (Saturday close)
 *   node scripts/demo-matching.ts grocery    # grocery scenario (Monday morning pull)
 *   node scripts/demo-matching.ts --why      # also list every receiver considered
 *   node scripts/demo-matching.ts --jobs     # also print routing jobs for lib/routing.ts
 */
import { readFileSync } from "node:fs";
import { carrierHandoffs, formatSF, matchEntries, toRoutingJobs } from "../lib/matching.ts";
import { CATEGORIES, type Receiver, type Restaurant, type SurplusEntry } from "../lib/types.ts";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
const receivers: Receiver[] = read("data/receivers.json").receivers;
const restaurants: Restaurant[] = read("data/demo-restaurants.json").restaurants;
const grocery = process.argv.includes("grocery");
const group = read(grocery ? "data/grocery-group.json" : "data/group.json");
const entry: SurplusEntry = read(grocery ? "data/scenario-grocery.json" : "data/scenario-tonight.json").entry;

const location = restaurants.find((r) => r.id === entry.locationId)!;
const result = matchEntries([entry], restaurants, receivers, group);
const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`;

console.log(`\n${location.name}, ${location.address}. Ready ${formatSF(entry.readyAt)}\n`);
for (const m of result.matches) {
  const d = m.destination;
  const head = `${CATEGORIES[m.batch.category].label} (${m.batch.pounds} lb, deduction ${usd(m.batch.deduction)})`;
  if (d.kind === "receiver") {
    const b = d.breakdown;
    const how =
      d.handoff === "carrier"
        ? `collects at ${formatSF(d.deliverAt)} and places it with a partner agency`
        : d.handoff === "receiver_pickup"
          ? `${d.miles} mi, collects for free with its own van, ${formatSF(d.deliverAt)}`
          : `${d.miles} mi, hand over ${formatSF(d.deliverAt)}`;
    console.log(`  ${head}\n    → ${d.receiverName}: ${how}${d.waitsForOpening ? " (waits for opening)" : ""}`);
    console.log(`      score ${usd(b.score)} = tax ${usd(b.taxValue)} − trip ${usd(b.tripCost)} + need ${usd(b.need)} + reliability ${usd(b.reliability)}${b.wait ? ` − wait ${usd(b.wait)}` : ""}`);
  } else {
    console.log(`  ${head}\n    → Compost on site. ${d.reason}`);
  }
  if (process.argv.includes("--why")) {
    for (const c of m.candidates) {
      console.log(`        ${c.passed ? "ok " : "no "} ${c.receiverName}: ${c.passed ? usd(c.breakdown!.score) : c.failures.join("; ")}`);
    }
  }
  console.log();
}
const t = result.totals;
console.log(
  `Donated ${t.donated} of ${t.batches} batches (${t.poundsDonated} lb), composted ${t.composted} (${t.poundsComposted} lb).` +
    ` Deduction kept ${usd(t.deductionKept)}, given up ${usd(t.deductionLost)}.\n`,
);
const handoffs = carrierHandoffs(result);
if (handoffs.length) console.log("Carrier bookings:", JSON.stringify(handoffs, null, 2), "\n");
if (process.argv.includes("--jobs")) console.log(JSON.stringify(toRoutingJobs(result), null, 2));
