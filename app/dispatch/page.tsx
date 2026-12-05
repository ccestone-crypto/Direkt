import type { Metadata } from "next";
import fleetFile from "@/data/fleet.json";
import restaurantScenario from "@/data/scenario-tonight.json";
import groceryScenario from "@/data/scenario-grocery.json";
import { accounts, locations, receivers } from "@/lib/demo";
import type { SurplusEntry, Vehicle } from "@/lib/types";
import DispatchBoard, { type DemoScenario } from "./DispatchBoard";

export const metadata: Metadata = { title: "Pickup plan | Direkt" };

const demos: DemoScenario[] = [
  { key: "demo-restaurant", label: "Demo: Saturday close at Homey Kitchen", entry: restaurantScenario.entry as SurplusEntry },
  { key: "demo-grocery", label: "Demo: Monday morning pull at Safeway #909", entry: groceryScenario.entry as SurplusEntry },
];

export default function DispatchPage() {
  return (
    <DispatchBoard
      accounts={accounts.map((a) => ({
        id: a.id,
        name: a.name,
        locationIds: a.locationIds,
        tax: { entityType: a.entityType, taxYear: a.taxYear, taxableIncome: a.taxableIncome, marginalRate: a.marginalRate, ytdDeductions: a.ytdDeductions, carryforwards: a.carryforwards },
      }))}
      locations={locations}
      receivers={receivers}
      fleet={fleetFile.vehicles as Vehicle[]}
      demos={demos}
    />
  );
}
