/**
 * Where each part of the annual donation packet goes, by entity type, and what SB 1383 asks of the
 * restaurant. Plain guidance for the client and their CPA; not tax or legal advice.
 *
 * Sources: Form 8283 instructions (Rev. 12/2025); Form 1120 instructions (line 19); 26 CFR §1.170A-4A,
 * §1.170A-13; FTB Form 100 instructions (line 14); 14 CCR §18982, §18991.3, §18991.4; CalRecycle SB 1383
 * FAQ; SF Environment SB 1383 guidance for restaurants (2025).
 */
import type { EntityType } from "./deduction.ts";

const RECORDS =
  "Signed donation records: keep them with your books, don't attach them. The receiver's acknowledgment must be in hand by the " +
  "date you file (or the due date with extensions, if earlier). The IRS can ask for them later.";

const SB1383 =
  "SB 1383 table: not part of any tax return. Keep it on site with your written agreements, and give it to San Francisco " +
  "(SF Environment) when they ask, which they do annually or at an inspection.";

export const FILING_GUIDE: Record<EntityType, string[]> = {
  c_corp: [
    "Form 8283 (if required, see above): Section A, one row per contribution. Attach it to Form 1120; when e-filing, include it as a PDF " +
      "attachment or mail it with Form 8453. It can't be filed on its own.",
    "Form 1120, line 19: the deduction allowed after the 15% limit, with the line 19 statement. Reduce cost of goods sold by the basis shown, " +
      "so the food's cost isn't deducted twice.",
    "California Form 100: the deduction is the food's basis, not the federal enhanced amount (see the California section).",
    RECORDS,
    SB1383,
  ],
  s_corp: [
    "Form 8283: file it with Form 1120-S when the deduction for the food exceeds $500, and give each shareholder a copy with their Schedule K-1. " +
      "Shareholders file their own Form 8283 using the K-1 amounts.",
    "Each shareholder applies the 15% limit using net income from the business the food came from (IRC §170(e)(3)(C)(ii)).",
    "California treatment for shareholders: confirm with your CPA.",
    RECORDS,
    SB1383,
  ],
  partnership: [
    "Form 8283: file it with Form 1065 when the deduction for the food exceeds $500, and give each partner a copy with their Schedule K-1. " +
      "Partners file their own Form 8283 using the K-1 amounts.",
    "Each partner applies the 15% limit using net income from the business the food came from (IRC §170(e)(3)(C)(ii)).",
    "California treatment for partners: confirm with your CPA.",
    RECORDS,
    SB1383,
  ],
  sole_prop: [
    "Form 8283: attach it to Form 1040 when the deduction for the food exceeds $500.",
    "The 15% limit uses net income from the business the food came from.",
    RECORDS,
    SB1383,
  ],
};

export const SB1383_NOTES = [
  "Who it applies to: Tier 2 commercial edible food generators, which includes restaurants with 250 or more seats or 5,000 sq ft or more " +
    "(14 CCR §18982(a)(74)). San Francisco also covers restaurants serving more than 2,000 guests.",
  "What to keep (14 CCR §18991.4): a list of each food recovery organization, a copy of each contract or written agreement, and for each " +
    "organization its name, address and contact, the types of food, the established collection frequency, and pounds recovered per month.",
  "Generators don't report to the state. San Francisco asks for these records on site at inspection and for food recovery data annually on " +
    "request. Questions: SF Environment, ENV-ediblefoodrecovery@sfgov.org, (415) 355-3700.",
  "The receiving organizations keep their own records of pounds received from you each month and report to the City yearly.",
];
