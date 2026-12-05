// Checks the built Base44 artifacts (run `npm run build:base44` after changing lib/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newDispatchState } from "../lib/drivers.ts";
import type { RoutingInput } from "../lib/types.ts";

const bundleUrl = new URL("../base44/shared/direkt-dispatch.js", import.meta.url);
const input: RoutingInput = JSON.parse(readFileSync(new URL("./fixtures/routing-input.json", import.meta.url), "utf8"));

test("backend bundle runs on Deno: no Node built-ins, no require, no imports at all", () => {
  const src = readFileSync(bundleUrl, "utf8");
  assert.doesNotMatch(src, /\bfrom\s+["']node:|require\(|^import\s/m);
});

test("entry.ts only imports what Base44 deploys (npm:, base44:runtime, base44/shared)", () => {
  const src = readFileSync(new URL("../base44/functions/direkt-dispatch/entry.ts", import.meta.url), "utf8");
  const specs = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  for (const s of specs) assert.ok(s.startsWith("npm:") || s === "base44:runtime" || s.startsWith("../../shared/"), s);
  assert.match(src, /export default async function/);
});

test("frontend JSX copies are client-safe: the wrapper never imports leaflet itself", () => {
  const client = readFileSync(new URL("../base44/web/components/dispatch/DispatchMapClient.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(client, /leaflet/);
  assert.match(client, /import\("\.\/DispatchMap"\)/);
});

test("handler uses the server's traffic key (never one from the request) and returns a map view", async () => {
  const { handle } = await import(bundleUrl.href);
  const realFetch = globalThis.fetch;
  const keysSeen: string[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    if (String(url).includes("googleapis")) {
      keysSeen.push(init.headers["X-Goog-Api-Key"]);
      const b = JSON.parse(init.body);
      const rows = [];
      for (let i = 0; i < b.origins.length; i++) for (let j = 0; j < b.destinations.length; j++) rows.push({ originIndex: i, destinationIndex: j, status: {}, condition: "ROUTE_EXISTS", duration: "420s", distanceMeters: 2000 });
      return new Response(JSON.stringify(rows));
    }
    return new Response("no OSRM in tests", { status: 503 });
  }) as typeof fetch;
  try {
    const state = newDispatchState({ serviceDate: "2026-12-05", input, drivers: [] });
    const out = await handle(
      { action: "dispatch", state, options: { geometry: false, timeLimitMs: 300, traffic: { provider: "google", apiKey: "client-key" } } },
      { trafficKeys: { google: "server-key" } },
    );
    assert.ok(keysSeen.length > 0);
    assert.ok(keysSeen.every((k) => k === "server-key"));
    assert.ok(out.offers.length > 0);
    const view = await handle({ action: "dispatchView", state: out });
    assert.equal(view.routes.length, out.offers.length);
    assert.ok(view.pins.length > 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
