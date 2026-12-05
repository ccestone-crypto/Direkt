import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REQUIREMENTS, approvalBlockers, attachDocument, decideApplication, eligibleIds, expiringSoon, isEligible,
  newApplication, reviewDocument, setExternalStatus, setField, submitApplication, validateApplication,
} from "../lib/onboarding.ts";
import type { Application } from "../lib/onboarding.ts";

const NOW = "2026-12-05T20:00:00.000Z";
const file = (n: string, expiresOn?: string) => ({ fileRef: `https://files.example/${n}.pdf`, fileName: `${n}.pdf`, expiresOn });

function foodProgram(): Application {
  let a = newApplication("food_program", "app-fp", NOW);
  for (const [k, v] of Object.entries({
    legalName: "Test Meal Program", address: "100 Test St, San Francisco, CA", ein: "12-3456789", programType: "meal_program",
    accepts: ["hot", "ambient"], coldStorage: true, receivingHours: { fri: [["18:00", "22:00"]] }, contactEmail: "staff@example.org",
  })) a = setField(a, k, v);
  return a;
}

test("every party has the documents that make the system trustworthy", () => {
  const keys = (p: keyof typeof REQUIREMENTS) => REQUIREMENTS[p].docs.filter((d) => d.required).map((d) => d.key);
  assert.ok(keys("food_program").includes("irs_determination")); // enhanced deduction needs a 501(c)(3) donee
  assert.ok(keys("restaurant").includes("donor_agreement") && keys("food_program").includes("recipient_agreement")); // SB 1383
  assert.ok(keys("driver").includes("background_check") && keys("driver").includes("auto_insurance"));
  assert.ok(keys("volunteer").includes("volunteer_waiver"));
});

test("a food program can't submit until fields and documents are complete", () => {
  let a = newApplication("food_program", "x", NOW);
  assert.ok(validateApplication(a, NOW).length >= 8);
  a = foodProgram();
  const p = validateApplication(a, NOW);
  assert.ok(p.some((x) => /501\(c\)\(3\)/.test(x)) && p.some((x) => /Sign the Food recovery agreement/.test(x)));
  assert.throws(() => submitApplication(a, NOW), /isn't complete/);
  a = setField(a, "ein", "123456789");
  assert.ok(validateApplication(a, NOW).some((x) => /12-3456789/.test(x)));
});

test("full flow: upload → submit → HQ verifies each document → approved → eligible", () => {
  let a = foodProgram();
  a = attachDocument(a, "irs_determination", file("irs-letter"), NOW);
  a = attachDocument(a, "food_safety", file("permit"), NOW);
  assert.ok(validateApplication(a, NOW).some((x) => /expiration date/.test(x)));
  a = attachDocument(a, "food_safety", file("permit", "2027-06-30"), NOW);
  a = attachDocument(a, "recipient_agreement", { fileRef: `signed:${NOW}` }, NOW);
  a = submitApplication(a, NOW);
  assert.equal(a.status, "submitted");
  assert.throws(() => decideApplication(a, "approve", "hq-reviewer", undefined, NOW), /Can't approve yet/);
  assert.throws(() => reviewDocument(a, "food_safety", "rejected", "hq", "", NOW), /why/);
  for (const k of ["irs_determination", "food_safety", "recipient_agreement"]) a = reviewDocument(a, k, "verified", "hq-reviewer", undefined, NOW);
  assert.deepEqual(approvalBlockers(a, NOW), []);
  a = decideApplication(a, "approve", "hq-reviewer", undefined, NOW);
  assert.equal(a.status, "approved");
  assert.deepEqual(isEligible(a, NOW), { eligible: true, reasons: [] });
  assert.ok(eligibleIds([{ ...a, linkedRecordId: "rcv-1" }], "food_program", NOW).has("rcv-1"));
  // permit lapses → drops out of dispatch, with a reason
  const later = "2027-07-01T00:00:00.000Z";
  assert.equal(isEligible(a, later).eligible, false);
  assert.match(isEligible(a, later).reasons[0], /expired 2027-06-30/);
  assert.equal(expiringSoon([a], 30, "2027-06-10T00:00:00.000Z")[0].doc, "Food safety permit or food handler certificate");
});

test("rejected document → needs info → re-upload → resubmit", () => {
  let a = foodProgram();
  a = attachDocument(a, "irs_determination", file("blurry"), NOW);
  a = attachDocument(a, "food_safety", file("permit", "2027-06-30"), NOW);
  a = attachDocument(a, "recipient_agreement", { fileRef: `signed:${NOW}` }, NOW);
  a = submitApplication(a, NOW);
  a = reviewDocument(a, "irs_determination", "rejected", "hq", "Letter is unreadable", NOW);
  a = decideApplication(a, "needs_info", "hq", "Please upload a clear copy of the IRS letter", NOW);
  assert.equal(a.status, "needs_info");
  assert.ok(validateApplication(a, NOW).some((x) => /unreadable/.test(x)));
  a = attachDocument(a, "irs_determination", file("clear"), NOW);
  a = submitApplication(a, NOW);
  assert.equal(a.status, "submitted");
  assert.equal(a.docs.irs_determination.status, "uploaded");
});

test("drivers: must be 18+, outside-provider checks gate approval, no raw files or bank data", () => {
  let d = newApplication("driver", "drv", NOW);
  for (const [k, v] of Object.entries({ fullName: "Test Driver", dateOfBirth: "2010-01-01", phone: "415-555-0100", vehicle: "2018 sedan", trunkCuFt: 14 })) d = setField(d, k, v);
  assert.ok(validateApplication(d, NOW).some((x) => /at least 18/.test(x)));
  d = setField(d, "dateOfBirth", "1999-05-05");
  assert.throws(() => attachDocument(d, "payout_account", file("bank")), /outside provider/);
  assert.throws(() => attachDocument(d, "drivers_license", { fileRef: "data:image/png;base64,AAAA" }), /stored https/);
  d = attachDocument(d, "drivers_license", file("license", "2030-01-01"), NOW);
  d = attachDocument(d, "auto_insurance", file("insurance", "2027-03-01"), NOW);
  d = submitApplication(d, NOW);
  d = reviewDocument(d, "drivers_license", "verified", "hq", undefined, NOW);
  d = reviewDocument(d, "auto_insurance", "verified", "hq", undefined, NOW);
  assert.ok(approvalBlockers(d, NOW).some((x) => /Background check/.test(x)));
  d = setExternalStatus(d, "background_check", "verified", NOW);
  d = setExternalStatus(d, "payout_account", "verified", NOW);
  d = decideApplication(d, "approve", "hq", undefined, NOW);
  assert.equal(d.status, "approved");
  assert.ok(!JSON.stringify(d).match(/routing|account number|ssn/i));
});
