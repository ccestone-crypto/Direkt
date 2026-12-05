import type { Metadata } from "next";
import { accounts, menu } from "@/lib/demo";
import { DEDUCTION_DISCLAIMER } from "@/lib/deduction";
import SurplusForm from "./SurplusForm";

export const metadata: Metadata = { title: "Log surplus | Direkt" };

export default function RestaurantPage() {
  return <SurplusForm accounts={accounts} menu={menu} disclaimer={DEDUCTION_DISCLAIMER} />;
}
