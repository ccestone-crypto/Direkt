import type { Metadata } from "next";
import { group, locations, menu } from "@/lib/demo";
import { DEDUCTION_DISCLAIMER } from "@/lib/deduction";
import SurplusForm from "./SurplusForm";

export const metadata: Metadata = { title: "Log surplus | Direkt" };

export default function RestaurantPage() {
  return (
    <SurplusForm
      locations={locations}
      menu={menu}
      tax={{
        entityType: group.entityType,
        taxYear: group.taxYear,
        taxableIncome: group.taxableIncome,
        marginalRate: group.marginalRate,
        ytdDeductions: group.ytdDeductions,
        carryforwards: group.carryforwards,
      }}
      groupName={group.name}
      marginalRateNote={group.marginalRateNote}
      disclaimer={DEDUCTION_DISCLAIMER}
    />
  );
}
