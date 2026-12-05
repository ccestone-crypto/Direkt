import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { confirmStop, dispatch, newDispatchState, respondToOffer, startTrip } from "../lib/drivers.ts";
import type { Driver, Trip } from "../lib/drivers.ts";
import { signOff, verifyLog, volunteerHoursSummary, volunteerLogCsv, volunteerLogFromTrip, volunteerLogHtml } from "../lib/volunteer.ts";
import type { RoutingInput } from "../lib/types.ts";

// Test fixtures only.
const fixture: RoutingInput = JSON.parse(readFileSync(new URL("./fixtures/routing-input.json", import.meta.url), "utf8"));
const input: RoutingInput = { ...fixture, vehicles: [] };
const NOW = "2026-12-05T04:00:00.000Z";
const student: Driver = {
  id: "stu-1", name: "Test Student", kind: "volunteer", volunteer: { school: "Test High School", studentId: "S123" },
  home: { label: "SoMa", lat: 37.778, lng: -122.405 }, availability: { start: "20:00", end: "23:59" },
  vehicle: { description: "Sedan", trunkCuFt: 14, maxLbs: 400 }, equipment: { insulatedBags: true, cooler: true, refrigerated: false, coolerLbs: 250, hotBagLbs: 80 },
};
const paid: Driver = { ...student, id: "paid-1", name: "Paid Driver", kind: "paid", volunteer: undefined, home: { label: "Mission", lat: 37.7599, lng: -122.4148 } };
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function completedVolunteerTrip(): Promise<Trip> {
  let s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers: [student] }), { offline: true, now: NOW, timeLimitMs: 500 });
  const offer = s.offers.find((o) => o.driverId === student.id)!;
  assert.ok(offer.volunteer && offer.pay === null && offer.supplierFee === 0 && offer.estHours > 0);
  s = respondToOffer(s, offer.id, "accept", NOW);
  let trip = startTrip(s.offers.find((o) => o.id === offer.id)!, NOW);
  let t = Date.parse(NOW);
  for (const st of trip.stops) {
    t += 12 * 60_000;
    const at = new Date(t).toISOString();
    const temp = st.temp === "cold" ? 38 : st.temp === "hot" ? 150 : undefined;
    trip = st.type === "pickup" ? confirmStop(trip, st.seq, { actualLbs: st.lbs, tempF: temp }, at) : confirmStop(trip, st.seq, { signedBy: "Staff" }, at);
  }
  return trip;
}

test("volunteers get unpaid offers with estimated hours", async () => {
  const s = await dispatch(newDispatchState({ serviceDate: "2026-12-04", input, drivers: [student, paid] }), { offline: true, now: NOW, timeLimitMs: 500 });
  for (const o of s.offers) {
    if (o.driverId === student.id) assert.ok(o.volunteer && o.pay === null);
    if (o.driverId === paid.id) assert.ok(!o.volunteer && o.pay && o.pay.total > 0);
  }
});

test("hours are split per food program and add up to the shift", async () => {
  const trip = await completedVolunteerTrip();
  const log = volunteerLogFromTrip(trip, student, NOW);
  const shift = (Date.parse(trip.stops.at(-1)!.completedAt!) - Date.parse(trip.startedAt)) / 3_600_000;
  assert.ok(Math.abs(log.totalHours - shift) < 0.02);
  assert.equal(new Set(log.entries.map((e) => e.receiverSiteId)).size, log.entries.length);
  assert.equal(log.status, "pending_signoff");
  assert.equal(log.shiftDate, "2026-12-04"); // 8pm Friday in SF
  assert.throws(() => volunteerLogFromTrip(trip, paid), /volunteer/);
});

test("each program signs its own hours; tampering breaks verification", async () => {
  const trip = await completedVolunteerTrip();
  let log = volunteerLogFromTrip(trip, student, NOW);
  const [first, ...rest] = log.entries;
  await assert.rejects(signOff(log, first.receiverSiteId, { image: "javascript:alert(1)", signerName: "X" }), /PNG\/JPEG/);
  await assert.rejects(signOff(log, first.receiverSiteId, { image: PNG, signerName: " " }), /Signer name/);
  log = await signOff(log, first.receiverSiteId, { image: PNG, signerName: "Jordan Lee", signerTitle: "Volunteer Coordinator" }, NOW);
  assert.equal(log.status, rest.length ? "partially_signed" : "signed");
  await assert.rejects(signOff(log, first.receiverSiteId, { image: PNG, signerName: "Again" }), /Already signed/);
  for (const e of rest) log = await signOff(log, e.receiverSiteId, { image: PNG, signerName: "Staff" }, NOW);
  assert.equal(log.status, "signed");
  assert.equal(log.signedHours, log.totalHours);
  assert.deepEqual(await verifyLog(log), { valid: true, problems: [] });

  const tampered = { ...log, entries: log.entries.map((e, i) => (i === 0 ? { ...e, hours: e.hours + 3 } : e)) };
  const v = await verifyLog(tampered);
  assert.equal(v.valid, false);
  assert.match(v.problems[0], /changed after Jordan Lee signed/);
});

test("downloadable log: escaped HTML with signatures, CSV safe for spreadsheets", async () => {
  const trip = await completedVolunteerTrip();
  const evil: Driver = { ...student, name: '=HYPERLINK("x")<script>' };
  let log = volunteerLogFromTrip({ ...trip }, evil, NOW);
  log = await signOff(log, log.entries[0].receiverSiteId, { image: PNG, signerName: "Jordan <b>Lee</b>" }, NOW);
  const html = volunteerLogHtml(log);
  assert.ok(!html.includes("<script>") && html.includes("&lt;script&gt;"));
  assert.ok(html.includes(PNG) && html.includes("Jordan &lt;b&gt;Lee&lt;/b&gt;"));
  const csv = volunteerLogCsv(log);
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")<script>"`));
  const sum = volunteerHoursSummary([log], student.id);
  assert.equal(sum.shifts, 1);
  assert.ok(sum.verifiedHours > 0 && sum.verifiedHours <= sum.totalHours);
});
