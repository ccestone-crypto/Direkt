import { test } from "node:test";
import assert from "node:assert/strict";
import { osrmMatrix } from "../lib/osrm.ts";

const coords = Array.from({ length: 6 }, (_, i) => ({ lat: 37.7 + i * 0.01, lng: -122.4 }));

function fakeOsrm(calls: string[]) {
  return (async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const n = u.pathname.split("/").pop()!.split(";").length;
    const src = u.searchParams.get("sources")?.split(";").map(Number) ?? [...Array(n).keys()];
    const dst = u.searchParams.get("destinations")?.split(";").map(Number) ?? [...Array(n).keys()];
    const grid = (f: (i: number, j: number) => number) => src.map((i) => dst.map((j) => f(i, j)));
    return new Response(JSON.stringify({ code: "Ok", durations: grid(() => 60), distances: grid(() => 1609.344) }));
  }) as typeof fetch;
}

test("a self-hosted OSRM with a big table limit builds the matrix in one request, no throttling", async () => {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = fakeOsrm(calls);
  try {
    const t0 = Date.now();
    const m = await osrmMatrix(coords, { baseUrl: "http://osrm.local:5000", maxTableSize: 2000 });
    assert.equal(calls.length, 1);
    assert.ok(Date.now() - t0 < 500);
    assert.equal(m.minutes[0][5], 1);
  } finally {
    globalThis.fetch = real;
  }
});

test("a small table limit chunks into source × destination blocks and still fills every cell", async () => {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = fakeOsrm(calls);
  try {
    const m = await osrmMatrix(coords, { baseUrl: "http://osrm.local:5000", maxTableSize: 4 });
    assert.equal(calls.length, 9); // blocks of 2 → 3 × 3
    for (const row of m.miles) for (const v of row) assert.ok(Math.abs(v - 1) < 1e-9);
  } finally {
    globalThis.fetch = real;
  }
});
