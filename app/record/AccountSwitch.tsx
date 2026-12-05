import Link from "next/link";
import { recordSets, type RecordSet } from "@/lib/records-data";

/** Switches /record and /cfo between the demo accounts. The restaurant group is the default (no ?account). */
export default function AccountSwitch({ current, path, params = {} }: { current: RecordSet; path: string; params?: Record<string, string> }) {
  return (
    <nav className="account-switch no-print" aria-label="Donor account">
      {recordSets.map((s, i) => {
        const q = new URLSearchParams({ ...(i === 0 ? {} : { account: s.account.id }), ...params }).toString();
        const n = s.locations.length;
        return (
          <Link key={s.account.id} href={q ? `${path}?${q}` : path} aria-current={s === current ? "page" : undefined}>
            <strong>{s.account.name.replace(/ \(demo account\)$/, "")}</strong>
            <span>{s.account.channel === "grocery" ? `${n} stores and wholesalers` : `${n} restaurants`}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export const accountQuery = (set: RecordSet) => (set === recordSets[0] ? "" : `account=${set.account.id}`);
