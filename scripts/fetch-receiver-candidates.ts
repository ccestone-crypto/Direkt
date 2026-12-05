// Writes data/receiver-candidates.json: real SF meal programs (DPH charitable
// feeding and senior nutrition permits) with coordinates. They are NOT routable
// yet. Confirm each one's receiving hours, accepted food and cold storage against
// the SF Environment food recovery list or HSA free meal sites list (or by phone),
// then copy it into data/receivers.json in the ReceiverRecord shape.
//
//   node scripts/fetch-receiver-candidates.ts

import { mkdir, writeFile } from "node:fs/promises";
import { fetchSfCharitableFeedingSites, SF_HEALTH_INSPECTIONS } from "../lib/sources/datasf.ts";
import { RECEIVER_SOURCES } from "../lib/sources/receivers.ts";

const candidates = await fetchSfCharitableFeedingSites();
candidates.sort((a, b) => a.name.localeCompare(b.name));
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(
  new URL("../data/receiver-candidates.json", import.meta.url),
  JSON.stringify(
    {
      meta: {
        generatedAt: new Date().toISOString(),
        source: `${SF_HEALTH_INSPECTIONS.url} (${SF_HEALTH_INSPECTIONS.name})`,
        verifyAgainst: [RECEIVER_SOURCES.sfEnvironment.name, RECEIVER_SOURCES.sfHsaMeals.name],
        notes: "Locations are real; receiving hours and food rules are not published here and must be verified before routing.",
      },
      candidates,
    },
    null,
    1,
  ) + "\n",
);
console.log(`Wrote data/receiver-candidates.json (${candidates.length} candidates)`);
