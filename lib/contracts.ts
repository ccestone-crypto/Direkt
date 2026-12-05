// The records the other tracks hand to routing when we merge.
// Track A (data + deduction engine) owns Restaurant / SurplusBatch;
// receivers come from the SF Environment / HSA lists (see lib/sources/);
// Track B (matching) owns Match. Routing only reads these shapes. It never
// invents locations, hours or batches, so plans are only as real as these records.

import type { Temp } from "./types.ts";
import type { Restaurant } from "./types.ts";

export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export interface SourceRef {
  name: string; // e.g. "DataSF Health Inspection Scores (2024-Present)"
  url?: string;
  recordId?: string; // e.g. DPH permit number
  retrievedOn: string; // YYYY-MM-DD
}

export interface OpenHours {
  open: string; // "HH:MM"
  close: string; // "HH:MM" (may exceed 24:00 for past-midnight)
}

/**
 * Track A's restaurant record (lib/types.ts, written by scripts/fetch-restaurants.ts → data/sf-restaurants.json),
 * built from DataSF Registered Business Locations + DPH health inspections.
 * Routing uses id, name, address, lat/lng and the food-safety fields.
 */
export type RestaurantRecord = Pick<
  Restaurant,
  "id" | "name" | "address" | "zip" | "lat" | "lng" | "safety" | "preparedFoodAllowed"
> & { instructions?: string };

export interface ReceiverRecord {
  id: string;
  name: string;
  address: string;
  lat?: number; // geocode with lib/sources/geocode.ts if missing
  lng?: number;
  receivingHours: Partial<Record<Weekday, OpenHours[]>>; // when they accept deliveries
  acceptsDropoff: boolean;
  canPickUp: boolean;
  hasColdStorage: boolean;
  acceptsTemps: Temp[]; // used by matching; routing re-checks it
  contact?: string;
  instructions?: string;
  source: SourceRef;
}

export interface SurplusBatchRecord {
  id: string;
  restaurantId: string;
  description: string;
  lbs: number;
  temp: Temp;
  prepared?: boolean; // prepared food (default true for hot/cold); packaged/whole food = false
  cuFt?: number;
  readyAt: string; // "HH:MM" kitchen can hand it over from
  availableUntil: string; // "HH:MM" last hand-off time
  mustDeliverBy?: string; // "HH:MM" food-safety deadline
  maxRideMinutes?: number;
  deductionUsd?: number; // from the deduction engine; higher-value batches get routed first when capacity is short
}

export interface MatchRecord {
  batchId: string;
  receiverId: string | "compost";
}
