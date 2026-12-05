/** Seed data for the demo: real SF restaurants (DataSF) plus a synthetic group, POS menu and tax profile. */
import restaurantsFile from "@/data/demo-restaurants.json";
import groupFile from "@/data/group.json";
import menuFile from "@/data/menu.json";
import type { EntityType, Carryforward } from "@/lib/deduction";
import type { MenuItem, Restaurant } from "@/lib/types";

export interface Group {
  name: string;
  entityType: EntityType;
  taxYear: number;
  taxableIncome: number;
  marginalRate: number;
  marginalRateNote: string;
  ytdDeductions: number;
  carryforwards: Carryforward[];
  locationIds: string[];
}

export const group = groupFile as unknown as Group;
export const menu = menuFile.items as MenuItem[];

const all = restaurantsFile.restaurants as Restaurant[];
export const locations: Restaurant[] = group.locationIds
  .map((id) => all.find((r) => r.id === id))
  .filter((r): r is Restaurant => Boolean(r));
