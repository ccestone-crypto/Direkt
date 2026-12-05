// Run the SF routing demo.
//   node scripts/demo-routing.ts            live OSRM road data (cached after the first run)
//   node scripts/demo-routing.ts --refresh  re-fetch the road matrix
//   node scripts/demo-routing.ts --offline  straight-line estimates, no network
// Writes out/plan.json, out/routes.geojson, out/manifest.csv,
// out/carrier-packets.txt, out/map.html (open it in a browser) and out/dispatch.json
// (the view the React dispatch map renders).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { planRoutes, routingCoords } from "../lib/routing.ts";
import { buildMatrix, haversineMatrix } from "../lib/osrm.ts";
import { carrierPacketText, planToGeoJSON, routesToCSV, supplierManifest } from "../lib/manifest.ts";
import { buildDispatchView } from "../lib/dispatch.ts";
import type { Matrix, RoutingInput } from "../lib/types.ts";

const args = new Set(process.argv.slice(2));
const offline = args.has("--offline");
const refresh = args.has("--refresh");
const root = new URL("../", import.meta.url);
const input: RoutingInput = JSON.parse(await readFile(new URL("data/sf-routing-sample.json", root), "utf8"));
const coords = routingCoords(input);
const cacheFile = new URL("data/cache/sf-routing-matrix.json", root);

let matrix: Matrix;
if (offline) {
  matrix = haversineMatrix(coords);
} else if (!refresh && existsSync(cacheFile)) {
  matrix = { ...JSON.parse(await readFile(cacheFile, "utf8")), source: "cached" };
} else {
  matrix = await buildMatrix(coords);
  if (matrix.source === "osrm") {
    await mkdir(new URL("data/cache/", root), { recursive: true });
    await writeFile(cacheFile, JSON.stringify(matrix));
  }
}

let plan;
try {
  plan = await planRoutes(input, { matrix, geometry: !offline });
} catch (err) {
  // Stale cache (locations changed): rebuild once.
  if (matrix.source !== "cached") throw err;
  console.warn("Cached matrix is stale; rebuilding from OSRM");
  matrix = await buildMatrix(coords);
  plan = await planRoutes(input, { matrix, geometry: !offline });
}

const manifest = supplierManifest(plan); // the restaurant group owns every supplier site here

console.log(`\nTravel data: ${plan.matrixSource} | solver: ${plan.solver.iterations} iterations in ${plan.solver.ms} ms`);
console.log(
  `Routed ${plan.totals.jobsRouted}/${plan.totals.jobs} batches (${plan.totals.lbsRouted} lbs) on ${plan.totals.vehiclesUsed} vehicles: ` +
    `${plan.totals.miles} mi, est. $${plan.totals.costUsd}\n`,
);
console.log(carrierPacketText(manifest));

const out = new URL("out/", root);
await mkdir(out, { recursive: true });
const geojson = planToGeoJSON(plan);
await writeFile(new URL("plan.json", out), JSON.stringify(plan, null, 2));
await writeFile(new URL("routes.geojson", out), JSON.stringify(geojson, null, 2));
await writeFile(new URL("manifest.csv", out), routesToCSV(plan.routes));
await writeFile(new URL("carrier-packets.txt", out), carrierPacketText(manifest));
await writeFile(new URL("map.html", out), mapHtml(geojson, manifest, input));
await writeFile(new URL("dispatch.json", out), JSON.stringify(buildDispatchView(plan, input.sites), null, 2));
console.log("Wrote out/plan.json, out/routes.geojson, out/manifest.csv, out/carrier-packets.txt, out/map.html, out/dispatch.json");

function mapHtml(geojson: unknown, m: ReturnType<typeof supplierManifest>, inp: RoutingInput): string {
  const sites = inp.sites.map((s) => ({ name: s.name, kind: s.kind, lat: s.lat, lng: s.lng }));
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Direkt Route Preview</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<style>
  body{margin:0;font:14px system-ui,sans-serif;display:flex;height:100vh;background:#fff;color:#111}
  #side{width:380px;overflow:auto;padding:12px 16px;border-right:1px solid #ddd}
  #map{flex:1}
  h1{font-size:18px;margin:4px 0 8px} h2{font-size:14px;margin:16px 0 6px}
  table{border-collapse:collapse;width:100%;font-size:12px} td,th{padding:3px 4px;border-bottom:1px solid #eee;text-align:left}
  .sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px}
  .warn{background:#fff4e5;border:1px solid #f0b46c;padding:6px 8px;border-radius:6px;margin:6px 0}
  @media (max-width:800px){body{flex-direction:column}#side{width:auto;max-height:45vh}}
</style></head><body>
<div id="side"><h1>Tonight's pickups</h1><div id="list"></div></div><div id="map"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
const GJ=${JSON.stringify(geojson)}, M=${JSON.stringify(m)}, SITES=${JSON.stringify(sites)};
const map=L.map('map').setView([37.775,-122.415],13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(map);
L.geoJSON(GJ,{
  style:f=>({color:f.properties.color,weight:5,opacity:.8}),
  pointToLayer:(f,ll)=>{const p=f.properties;
    if(p.kind==='start') return L.circleMarker(ll,{radius:6,color:p.color,fillOpacity:1}).bindPopup('<b>'+p.vehicle+'</b><br>departs '+p.label+' at '+p.departAt);
    const icon=L.divIcon({className:'',html:'<div style="background:'+p.color+';color:#fff;border-radius:10px;padding:1px 6px;font:600 11px system-ui;border:2px solid '+(p.kind==='pickup'?'#fff':'#111')+'">'+p.seq+'</div>'});
    return L.marker(ll,{icon}).bindPopup('<b>'+p.vehicle+' #'+p.seq+' '+p.kind+'</b><br>'+p.site+'<br>ETA '+p.eta+' · '+p.lbs+' lbs '+p.temp+'<br>'+p.batchId);
  }}).addTo(map);
for(const s of SITES) L.circleMarker([s.lat,s.lng],{radius:3,color:s.kind==='supplier'?'#111':'#888'}).addTo(map).bindTooltip(s.name);
let h='<table><tr><th>Pickup</th><th>Batch</th><th>ETA</th><th>Carrier</th></tr>';
for(const p of M.pickups) h+='<tr><td>'+p.siteName.split(': ')[1]+'</td><td>'+p.lbs+' lbs '+p.temp+'<br><small>'+p.description+'</small></td><td>'+p.pickupEta+'<br><small>→ '+p.deliverTo+' '+p.deliverEta+'</small></td><td>'+p.vehicleLabel+'</td></tr>';
h+='</table>';
for(const u of M.unassigned) h+='<div class="warn"><b>Not routed: '+u.batchId+'</b> ('+u.lbs+' lbs '+u.description+')<br>'+u.reason+'</div>';
h+='<h2>Carrier packets</h2>';
for(const c of M.carriers){ h+='<b>'+c.carrier+'</b>'; for(const r of c.routes) h+='<div><span class="sw" style="background:'+r.color+'"></span>'+r.vehicleLabel+': '+r.stops.length+' stops, '+r.totalMiles+' mi, '+r.start.departAt+'–'+r.endAt+'</div>'; }
document.getElementById('list').innerHTML=h;
</script></body></html>`;
}
