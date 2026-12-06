// Browser bundle for the Base44 client app's donor screens (log surplus, pickup plan, records).
// `npm run build:apps` bundles this file and the lib/ code it uses into
// apps/client/src/lib/direkt-web.js, so the app runs the same deduction, matching, routing and
// records code as the rest of the repo. Pure functions only: no network except routeGeometry.

export { CATEGORIES, channelOf } from "../../lib/types.ts";
export { DEDUCTION_DISCLAIMER } from "../../lib/deduction.ts";
export { preparedFoodHold, summarizeEntry } from "../../lib/surplus.ts";
export { formatSF } from "../../lib/matching.ts";
export { entriesByDate, planDay, serviceDateOf } from "../../lib/plan.ts";
export { buildDispatchView } from "../../lib/dispatch.ts";
export { routeGeometry } from "../../lib/osrm.ts";
export {
  buildAllRecords,
  donationLinesCsv,
  form8283Annual,
  form8283Csv,
  form8283Requirement,
  sb1383Csv,
  sb1383Monthly,
} from "../../lib/records.ts";
export { REQUIREMENTS } from "../../lib/onboarding.ts";
export {
  UPLOAD_TEMPLATE_CSV,
  analyzeUpload,
  isSb1383Csv,
  itemizedCsv,
  parseSb1383Csv,
  parseSurplusCsv,
  parseSurplusJson,
} from "../../lib/upload.ts";
