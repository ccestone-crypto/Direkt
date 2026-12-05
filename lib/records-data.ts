/** Server-side data for /record and /cfo: each demo account, its locations and its donation history. */
import historyFile from "@/data/history.json";
import groceryHistoryFile from "@/data/history-grocery.json";
import { accounts, type Account } from "@/lib/demo";
import { buildAllRecords, type DonationHistory, type DonationRecord, type DonorProfile } from "@/lib/records";

export interface RecordSet {
  account: Account;
  history: DonationHistory;
  donor: DonorProfile;
  records: DonationRecord[];
  locations: Account["locations"];
}

function recordSet(account: Account, file: unknown): RecordSet {
  const history = file as DonationHistory;
  const donor: DonorProfile = {
    legalName: account.name,
    ein: null, // set the account's EIN here (or from the Base44 entity) before filing
    entityType: account.entityType,
    taxYear: account.taxYear,
    taxableIncome: account.taxableIncome,
    marginalRate: account.marginalRate,
    carryforwards: account.carryforwards,
    channel: account.channel,
  };
  const records = buildAllRecords(history, { donor, locations: account.locations }).sort(
    (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
  );
  return { account, history, donor, records, locations: account.locations };
}

export const recordSets: RecordSet[] = [recordSet(accounts[0], historyFile), recordSet(accounts[1], groceryHistoryFile)];

/** The account named by ?account=…, or the restaurant group. */
export function recordSetFor(accountId?: string | null): RecordSet {
  return recordSets.find((s) => s.account.id === accountId) ?? recordSets[0];
}

/** Every account's records, for pages that look one up by id. */
export const allRecords: DonationRecord[] = recordSets.flatMap((s) => s.records);

export function recordSetOf(record: DonationRecord): RecordSet {
  return recordSets.find((s) => s.records.includes(record)) ?? recordSets[0];
}

/** CSV file names: the restaurant group's keep their plain names; other accounts' start with the account id. */
export function exportFile(set: RecordSet, name: string): string {
  return set === recordSets[0] ? name : `${set.account.id}-${name}`;
}

// The restaurant group, for code written before there were two accounts.
export const { history, donor, records, locations } = recordSets[0];
export const group = recordSets[0].account;
