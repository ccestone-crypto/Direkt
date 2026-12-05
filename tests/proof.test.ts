import { test } from "node:test";
import assert from "node:assert/strict";
import { transferProof } from "../lib/records.ts";

const h = (type: string, by: any = "system") => ({ at: "2026-12-05T05:00:00.000Z", by, type });

test("proof is complete only with both code checks and a delivered order", () => {
  const full = transferProof({ orderNumber: "DK-AB23", batchId: "b", status: "delivered", history: [h("assigned"), h("arrived_pickup", "driver"), h("handoff", "restaurant"), h("loaded", "driver"), h("arrived_dropoff", "driver"), h("delivered", "driver")] });
  assert.equal(full.complete, true);
  assert.deepEqual(full.events.map((e) => e.type), ["arrived_pickup", "handoff", "loaded", "arrived_dropoff", "delivered"]);
  const noPin = transferProof({ orderNumber: "DK-AB24", batchId: "b", status: "picked_up", history: [h("handoff", "restaurant"), h("loaded", "driver")] });
  assert.equal(noPin.complete, false);
  const wrong = transferProof({ orderNumber: "DK-AB25", batchId: "b", status: "locked", history: [h("wrong_code", "restaurant"), h("locked", "restaurant")] });
  assert.equal(wrong.complete, false);
  assert.equal(wrong.events.length, 0);
});
