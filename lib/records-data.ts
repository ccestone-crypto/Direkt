/** Server-side data for /record and /cfo: the demo group, its locations and its donation history. */
import historyFile from "@/data/history.json";
import { group, locations } from "@/lib/demo";
import { buildAllRecords, type DonationHistory, type DonorProfile } from "@/lib/records";

export const history = historyFile as unknown as DonationHistory;

export const donor: DonorProfile = {
  legalName: group.name,
  ein: null, // set the group's EIN here (or from the Base44 entity) before filing
  entityType: group.entityType,
  taxYear: group.taxYear,
  taxableIncome: group.taxableIncome,
  marginalRate: group.marginalRate,
  carryforwards: group.carryforwards,
};

export const records = buildAllRecords(history, { donor, locations }).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

export { locations, group };
