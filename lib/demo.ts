/**
 * Seed data for the demo: real SF restaurants, grocers and wholesalers (DataSF),
 * grouped into two synthetic donor accounts, plus a stand-in POS item list.
 */
import restaurantsFile from "@/data/demo-restaurants.json";
import groupFile from "@/data/group.json";
import groceryGroupFile from "@/data/grocery-group.json";
import menuFile from "@/data/menu.json";
import receiversFile from "@/data/receivers.json";
import type { EntityType, Carryforward } from "@/lib/deduction";
import { channelOf, type Channel, type MenuItem, type Receiver, type Restaurant } from "@/lib/types";

/** A donor account: one taxpayer with one or more locations. */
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

export interface Account extends Group {
  id: string;
  channel: Channel;
  locations: Restaurant[];
}

const all = restaurantsFile.restaurants as Restaurant[];

function account(id: string, file: unknown): Account {
  const g = file as Group;
  const locations = g.locationIds
    .map((lid) => all.find((r) => r.id === lid))
    .filter((r): r is Restaurant => Boolean(r));
  return { ...g, id, channel: channelOf(locations[0]?.segment ?? ""), locations };
}

export const accounts: Account[] = [account("bay-table", groupFile), account("bay-grocers", groceryGroupFile)];

/** The restaurant group, kept for code written before there were two accounts. */
export const group = accounts[0];
export const locations: Restaurant[] = accounts.flatMap((a) => a.locations);
export const menu = menuFile.items as MenuItem[];
export const receivers = receiversFile.receivers as Receiver[];
