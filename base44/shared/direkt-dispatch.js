// lib/contracts.ts
var WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// lib/osrm.ts
var DEFAULT_OSRM_URL = "https://router.project-osrm.org";
var MAX_TABLE_COORDS = 100;
var USER_AGENT = "direkt-hackathon-demo/0.1";
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function coordString(cs) {
  return cs.map((c) => `${c.lng.toFixed(6)},${c.lat.toFixed(6)}`).join(";");
}
async function getJson(url, timeoutMs) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const body = await res.json();
  if (body.code !== "Ok") throw new Error(`OSRM ${body.code}: ${body.message ?? ""}`);
  return body;
}
async function osrmMatrix(coords, opts = {}) {
  const base = opts.baseUrl ?? DEFAULT_OSRM_URL;
  const profile = opts.profile ?? "driving";
  const timeoutMs = opts.timeoutMs ?? 15e3;
  const n = coords.length;
  const minutes = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  const miles = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  const block = n <= MAX_TABLE_COORDS ? n : MAX_TABLE_COORDS / 2;
  let first = true;
  for (let si = 0; si < n; si += block) {
    for (let di = 0; di < n; di += block) {
      const src = range(si, Math.min(si + block, n));
      const dst = range(di, Math.min(di + block, n));
      let url;
      if (block === n) {
        url = `${base}/table/v1/${profile}/${coordString(coords)}?annotations=duration,distance`;
      } else {
        const req = [...src, ...dst].map((i) => coords[i]);
        const sources = src.map((_, k) => k).join(";");
        const destinations = dst.map((_, k) => src.length + k).join(";");
        url = `${base}/table/v1/${profile}/${coordString(req)}?annotations=duration,distance&sources=${sources}&destinations=${destinations}`;
      }
      if (!first) await sleep(1100);
      first = false;
      const body = await getJson(url, timeoutMs);
      for (let a = 0; a < src.length; a++) {
        for (let b = 0; b < dst.length; b++) {
          const sec = body.durations?.[a]?.[b];
          const m = body.distances?.[a]?.[b];
          if (sec != null) minutes[src[a]][dst[b]] = sec / 60;
          if (m != null) miles[src[a]][dst[b]] = m / 1609.344;
        }
      }
    }
  }
  return { coords, minutes, miles, source: "osrm" };
}
function haversineMatrix(coords, detour = 1.3, mph = 12) {
  const n = coords.length;
  const miles = coords.map((a) => coords.map((b) => haversineMiles(a, b) * detour));
  const minutes = miles.map((row) => row.map((mi) => mi / mph * 60));
  return { coords, minutes, miles, source: "haversine" };
}
async function buildMatrix(coords, opts = {}) {
  try {
    return await osrmMatrix(coords, opts);
  } catch (err) {
    console.warn(`[routing] OSRM matrix failed (${err.message}); using straight-line estimates`);
    return haversineMatrix(coords);
  }
}
async function routeGeometry(points, opts = {}) {
  const straight = { type: "LineString", coordinates: points.map((p) => [p.lng, p.lat]) };
  if (points.length < 2) return { geometry: straight, source: "straight-line" };
  const base = opts.baseUrl ?? DEFAULT_OSRM_URL;
  const profile = opts.profile ?? "driving";
  try {
    const url = `${base}/route/v1/${profile}/${coordString(points)}?overview=full&geometries=geojson`;
    const body = await getJson(url, opts.timeoutMs ?? 15e3);
    return { geometry: body.routes[0].geometry, source: "osrm" };
  } catch (err) {
    console.warn(`[routing] OSRM route failed (${err.message}); drawing straight lines`);
    return { geometry: straight, source: "straight-line" };
  }
}
function haversineMiles(a, b) {
  const R = 3958.8;
  const toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function range(a, b) {
  return Array.from({ length: b - a }, (_, i) => a + i);
}

// lib/traffic.ts
var MAX_SLICES = 12;
async function fetchTrafficSlices(coords, o) {
  if (!o.apiKey) throw new Error(`No API key for ${o.provider} traffic`);
  const step = Math.max(15, o.stepMin ?? 60);
  const count = Math.min(MAX_SLICES, Math.floor(Math.max(0, o.toMin - o.fromMin) / step) + 1);
  const tz = o.timeZone ?? "America/Los_Angeles";
  const now2 = o.now ?? /* @__PURE__ */ new Date();
  const doFetch = o.fetch ?? fetch;
  const minutes = [];
  let miles;
  let lastAt = "";
  let last;
  for (let k = 0; k < count; k++) {
    const at = localToDate(o.serviceDate, o.fromMin + k * step, tz);
    const depart = at.getTime() <= now2.getTime() + 6e4 ? "now" : at.toISOString();
    if (!(depart === "now" && lastAt === "now" && last)) {
      last = o.provider === "google" ? await googleMatrix(coords, depart, o.apiKey, doFetch) : await tomtomMatrix(coords, depart, o.apiKey, doFetch);
    }
    lastAt = depart;
    minutes.push(last.minutes);
    miles ??= last.miles;
  }
  return { provider: o.provider, startMin: o.fromMin, stepMin: step, minutes, fetchedAt: now2.toISOString(), miles };
}
function withTraffic(base, t) {
  const n = base.coords.length;
  for (const s of t.minutes) if (s.length !== n) throw new Error("Traffic slices don't match the matrix size");
  const miles = t.miles ? base.miles.map((row, i) => row.map((m, j) => Number.isFinite(t.miles[i][j]) ? t.miles[i][j] : m)) : base.miles;
  const minutes = t.minutes.map((s) => s.map((row, i) => row.map((v, j) => Number.isFinite(v) ? v : base.minutes[i][j])));
  return { ...base, miles, traffic: { provider: t.provider, startMin: t.startMin, stepMin: t.stepMin, minutes, fetchedAt: t.fetchedAt } };
}
var METERS_PER_MILE = 1609.344;
async function googleMatrix(coords, depart, key, doFetch) {
  const n = coords.length;
  const minutes = grid(n, Infinity);
  const miles = grid(n, Infinity);
  const B = 25;
  const wp = (c) => ({ waypoint: { location: { latLng: { latitude: c.lat, longitude: c.lng } } } });
  for (let oi = 0; oi < n; oi += B) {
    for (let di = 0; di < n; di += B) {
      const origins = coords.slice(oi, oi + B);
      const destinations = coords.slice(di, di + B);
      const body = {
        origins: origins.map(wp),
        destinations: destinations.map(wp),
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_AWARE"
      };
      if (depart !== "now") body.departureTime = depart;
      const res = await doFetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,status,condition"
        },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`Google Routes ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const rows = await res.json();
      for (const e of rows) {
        if (e.status && e.status.code || e.condition !== "ROUTE_EXISTS") continue;
        const i = oi + e.originIndex;
        const j = di + e.destinationIndex;
        minutes[i][j] = parseFloat(String(e.duration)) / 60;
        miles[i][j] = (e.distanceMeters ?? 0) / METERS_PER_MILE;
      }
    }
  }
  return { minutes: zeroDiagonal(minutes), miles: zeroDiagonal(miles) };
}
async function tomtomMatrix(coords, depart, key, doFetch) {
  const n = coords.length;
  const minutes = grid(n, Infinity);
  const miles = grid(n, Infinity);
  const B = 100;
  const pt = (c) => ({ point: { latitude: c.lat, longitude: c.lng } });
  for (let oi = 0; oi < n; oi += B) {
    for (let di = 0; di < n; di += B) {
      const res = await doFetch(`https://api.tomtom.com/routing/matrix/2?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origins: coords.slice(oi, oi + B).map(pt),
          destinations: coords.slice(di, di + B).map(pt),
          options: { departAt: depart, traffic: "live", travelMode: "car", routeType: "fastest" }
        })
      });
      if (!res.ok) throw new Error(`TomTom Matrix ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const out = await res.json();
      for (const c of out.data ?? []) {
        if (!c.routeSummary) continue;
        const i = oi + c.originIndex;
        const j = di + c.destinationIndex;
        minutes[i][j] = c.routeSummary.travelTimeInSeconds / 60;
        miles[i][j] = c.routeSummary.lengthInMeters / METERS_PER_MILE;
      }
    }
  }
  return { minutes: zeroDiagonal(minutes), miles: zeroDiagonal(miles) };
}
function localToDate(serviceDate, min, timeZone) {
  const [y, m, d] = serviceDate.split("-").map(Number);
  const wallUtc = Date.UTC(y, m - 1, d, 0, 0) + min * 6e4;
  let t = wallUtc - offsetMinutes(new Date(wallUtc), timeZone) * 6e4;
  t = wallUtc - offsetMinutes(new Date(t), timeZone) * 6e4;
  return new Date(t);
}
function offsetMinutes(at, timeZone) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName").value;
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}
function grid(n, v) {
  return Array.from({ length: n }, () => new Array(n).fill(v));
}
function zeroDiagonal(g) {
  for (let i = 0; i < g.length; i++) g[i][i] = 0;
  return g;
}

// lib/routing.ts
var DEFAULTS = {
  pickupServiceMinutes: 10,
  dropoffServiceMinutes: 10,
  trafficFactor: 1.2,
  returnToStart: false,
  unassignedPenalty: 500,
  iterations: 4e3,
  timeLimitMs: 3e3,
  seed: 42,
  geometry: true,
  osrmUrl: DEFAULT_OSRM_URL
};
var ROUTE_COLORS = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#4d7c0f"];
async function planRoutes(input, options = {}) {
  const opts = { ...DEFAULTS, ...stripUndefined(options) };
  const model = buildModel(input, opts);
  let matrix = options.matrix;
  if (matrix) assertMatrixMatches(matrix, model.coords);
  else if (options.offline) matrix = haversineMatrix(model.coords);
  else matrix = await buildMatrix(model.coords, { baseUrl: opts.osrmUrl });
  let trafficError;
  if (options.traffic && !options.offline && !matrix.traffic && model.V > 0) {
    try {
      matrix = withTraffic(matrix, await fetchTrafficSlices(model.coords, { ...options.traffic, ...trafficSpan(model, options.traffic.stepMin) }));
    } catch (err) {
      trafficError = err.message;
    }
  }
  const plan = solve(model, matrix, opts);
  if (trafficError) plan.trafficError = trafficError;
  if (opts.geometry && !options.offline) await attachGeometry(plan, opts.osrmUrl);
  return plan;
}
function trafficSpan(model, stepMin = 60) {
  const fromMin = Math.min(...model.shiftStart);
  const toMin = Math.max(fromMin, Math.min(Math.max(...model.shiftEnd), Math.max(...model.nodes.map((n) => n.close).filter(Number.isFinite))));
  const step = Math.max(stepMin, Math.ceil((toMin - fromMin) / 11 / 15) * 15);
  return { fromMin, toMin, stepMin: step };
}
function parseTime(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`Bad time "${s}" (expected HH:MM)`);
  return Number(m[1]) * 60 + Number(m[2]);
}
function formatTime(min) {
  const total = Math.round(min);
  const day = Math.floor(total / 1440);
  const h = Math.floor(total % 1440 / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}${day > 0 ? ` (+${day}d)` : ""}`;
}
function buildModel(input, opts) {
  const sites = /* @__PURE__ */ new Map();
  for (const s of input.sites) {
    if (sites.has(s.id)) throw new Error(`Duplicate site id ${s.id}`);
    sites.set(s.id, s);
  }
  const ids = /* @__PURE__ */ new Set();
  for (const x of [...input.vehicles, ...input.jobs]) {
    if (ids.has(x.id)) throw new Error(`Duplicate id ${x.id}`);
    ids.add(x.id);
  }
  const coords = [];
  const coordIdx = /* @__PURE__ */ new Map();
  const addCoord = (p) => {
    const key = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    let i = coordIdx.get(key);
    if (i === void 0) {
      i = coords.length;
      coords.push({ lat: p.lat, lng: p.lng });
      coordIdx.set(key, i);
    }
    return i;
  };
  const nodes = [];
  const shiftStart = [];
  const shiftEnd = [];
  for (const v of input.vehicles) {
    const s = parseTime(v.shift.start);
    const e = parseTime(v.shift.end);
    if (e < s) throw new Error(`Vehicle ${v.id}: shift ends before it starts`);
    shiftStart.push(s);
    shiftEnd.push(e);
    nodes.push({ kind: "start", coord: addCoord(v.start), open: s, close: e, service: 0, job: -1 });
  }
  input.jobs.forEach((job, k) => {
    const p = sites.get(job.pickupSiteId);
    const d = sites.get(job.dropoffSiteId);
    if (!p) throw new Error(`Job ${job.id}: unknown pickup site ${job.pickupSiteId}`);
    if (!d) throw new Error(`Job ${job.id}: unknown dropoff site ${job.dropoffSiteId}`);
    if (!(job.lbs > 0)) throw new Error(`Job ${job.id}: lbs must be > 0`);
    const pw = [parseTime(job.pickupWindow.start), parseTime(job.pickupWindow.end)];
    const dw = [parseTime(job.dropoffWindow.start), parseTime(job.dropoffWindow.end)];
    if (pw[1] < pw[0] || dw[1] < dw[0]) throw new Error(`Job ${job.id}: window ends before it starts`);
    nodes.push({ kind: "pickup", coord: addCoord(p), open: pw[0], close: pw[1], service: opts.pickupServiceMinutes, job: k, site: p });
    nodes.push({ kind: "dropoff", coord: addCoord(d), open: dw[0], close: dw[1], service: opts.dropoffServiceMinutes, job: k, site: d });
  });
  const compat = input.jobs.map(
    (job) => input.vehicles.map(
      (v) => job.lbs <= v.capacityLbs && (job.cuFt == null || v.capacityCuFt == null || job.cuFt <= v.capacityCuFt) && (job.temp !== "cold" || v.canCarry.cold) && (job.temp !== "hot" || v.canCarry.hot) && (job.temp === "ambient" || v.tempCapacityLbs?.[job.temp] == null || job.lbs <= v.tempCapacityLbs[job.temp]) && (!v.allowedDropoffSiteIds || v.allowedDropoffSiteIds.includes(job.dropoffSiteId))
    )
  );
  return {
    input,
    coords,
    nodes,
    V: input.vehicles.length,
    J: input.jobs.length,
    shiftStart,
    shiftEnd,
    compat,
    maxRide: input.jobs.map((j) => j.maxRideMinutes ?? Infinity)
  };
}
function assertMatrixMatches(matrix, coords) {
  const same = matrix.coords.length === coords.length && matrix.coords.every((c, i) => Math.abs(c.lat - coords[i].lat) < 1e-6 && Math.abs(c.lng - coords[i].lng) < 1e-6);
  if (!same) throw new Error("Cached matrix doesn't match these locations; rebuild it with routingCoords(input)");
}
var Solver = class {
  m;
  opts;
  N;
  tmin;
  tmiles;
  // Time-dependent travel minutes (live traffic), [slice][from][to] flattened; empty when free-flow.
  tsl = new Float64Array(0);
  tK = 0;
  tStart = 0;
  tStep = 60;
  pickStamp;
  pickDepart;
  stamp = 0;
  rngState;
  noise = 0;
  constructor(m, matrix, opts) {
    this.m = m;
    this.opts = opts;
    const N = this.N = m.nodes.length;
    this.tmin = new Float64Array(N * N);
    this.tmiles = new Float64Array(N * N);
    for (let a = 0; a < N; a++) {
      for (let b = 0; b < N; b++) {
        const ca = m.nodes[a].coord;
        const cb = m.nodes[b].coord;
        this.tmin[a * N + b] = ca === cb ? 0 : matrix.minutes[ca][cb] * opts.trafficFactor;
        this.tmiles[a * N + b] = ca === cb ? 0 : matrix.miles[ca][cb];
      }
    }
    if (matrix.traffic) {
      const tr = matrix.traffic;
      this.tK = tr.minutes.length;
      this.tStart = tr.startMin;
      this.tStep = tr.stepMin;
      this.tsl = new Float64Array(this.tK * N * N);
      for (let k = 0; k < this.tK; k++) {
        for (let a = 0; a < N; a++) {
          for (let b = 0; b < N; b++) {
            const ca = m.nodes[a].coord;
            const cb = m.nodes[b].coord;
            this.tsl[k * N * N + a * N + b] = ca === cb ? 0 : tr.minutes[k][ca][cb];
          }
        }
      }
    }
    this.pickStamp = new Int32Array(m.J);
    this.pickDepart = new Float64Array(m.J);
    this.rngState = opts.seed >>> 0 || 1;
  }
  /** Minutes from node a to node b leaving at time t (traffic-aware when slices exist). */
  tt(a, b, t) {
    const N = this.N;
    if (this.tK === 0) return this.tmin[a * N + b];
    const x = (t - this.tStart) / this.tStep;
    const NN = N * N;
    if (x <= 0) return this.tsl[a * N + b];
    if (x >= this.tK - 1) return this.tsl[(this.tK - 1) * NN + a * N + b];
    const i = x | 0;
    const f = x - i;
    const o = i * NN + a * N + b;
    return this.tsl[o] * (1 - f) + this.tsl[o + NN] * f;
  }
  rng() {
    let t = this.rngState = this.rngState + 1831565813 >>> 0;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  pickupNode(k) {
    return this.m.V + 2 * k;
  }
  jobOf(node) {
    return node - this.m.V >> 1;
  }
  /** Simulates one vehicle's route; returns its cost or Infinity if any constraint breaks. */
  run(v, seq, out) {
    if (seq.length === 0) return 0;
    const m = this.m;
    const N = this.N;
    const veh = m.input.vehicles[v];
    if (veh.maxStops != null && seq.length > veh.maxStops) return Infinity;
    const hotCap = veh.tempCapacityLbs?.hot ?? Infinity;
    const coldCap = veh.tempCapacityLbs?.cold ?? Infinity;
    let hot = 0;
    let cold = 0;
    const stamp = ++this.stamp;
    const open0 = m.nodes[seq[0]].open;
    let lead = this.tt(v, seq[0], open0);
    lead = this.tt(v, seq[0], open0 - lead);
    let t = Math.max(m.shiftStart[v], open0 - lead);
    const t0 = t;
    let miles = 0;
    let load = 0;
    let vol = 0;
    let peak = 0;
    let pos = v;
    for (const node of seq) {
      const nd = m.nodes[node];
      const tt = this.tt(pos, node, t);
      if (!(tt < Infinity)) return Infinity;
      t += tt;
      miles += this.tmiles[pos * N + node];
      const arrive = t;
      if (t < nd.open) t = nd.open;
      if (t > nd.close) return Infinity;
      const job = m.input.jobs[nd.job];
      if (nd.kind === "pickup") {
        if (!m.compat[nd.job][v]) return Infinity;
        load += job.lbs;
        if (load > veh.capacityLbs) return Infinity;
        vol += job.cuFt ?? 0;
        if (veh.capacityCuFt != null && vol > veh.capacityCuFt) return Infinity;
        if (job.temp === "hot" && (hot += job.lbs) > hotCap) return Infinity;
        if (job.temp === "cold" && (cold += job.lbs) > coldCap) return Infinity;
        if (load > peak) peak = load;
        this.pickStamp[nd.job] = stamp;
        this.pickDepart[nd.job] = t + nd.service;
      } else {
        if (this.pickStamp[nd.job] !== stamp) return Infinity;
        if (t - this.pickDepart[nd.job] > m.maxRide[nd.job]) return Infinity;
        load -= job.lbs;
        vol -= job.cuFt ?? 0;
        if (job.temp === "hot") hot -= job.lbs;
        if (job.temp === "cold") cold -= job.lbs;
      }
      out?.stops.push({ node, arrive, start: t, depart: t + nd.service, load });
      t += nd.service;
      pos = node;
    }
    if (this.opts.returnToStart) {
      t += this.tt(pos, v, t);
      miles += this.tmiles[pos * N + v];
    }
    if (t > m.shiftEnd[v]) return Infinity;
    const cost = veh.fixedCost + miles * veh.costPerMile + (t - t0) / 60 * veh.costPerHour;
    if (out) Object.assign(out, { t0, end: t, miles, peak, cost });
    return cost;
  }
  bestInsertion(s, k, r) {
    if (!this.m.compat[k][r]) return null;
    const seq = s.routes[r];
    const base = s.costs[r];
    const n = seq.length;
    const p = this.pickupNode(k);
    const d = p + 1;
    let best = null;
    const tmp = new Array(n + 2);
    for (let i = 0; i <= n; i++) {
      for (let j = i; j <= n; j++) {
        let w = 0;
        for (let x = 0; x < i; x++) tmp[w++] = seq[x];
        tmp[w++] = p;
        for (let x = i; x < j; x++) tmp[w++] = seq[x];
        tmp[w++] = d;
        for (let x = j; x < n; x++) tmp[w++] = seq[x];
        const c = this.run(r, tmp);
        if (c < Infinity) {
          const delta = c - base;
          if (!best || delta < best.delta) best = { delta, i, j };
        }
      }
    }
    return best;
  }
  insert(s, k, r, ins) {
    const seq = s.routes[r];
    const p = this.pickupNode(k);
    s.routes[r] = [...seq.slice(0, ins.i), p, ...seq.slice(ins.i, ins.j), p + 1, ...seq.slice(ins.j)];
    s.costs[r] = this.run(r, s.routes[r]);
  }
  /** Regret-2 insertion: place the batch that would lose the most by waiting first. */
  recreate(s, pending) {
    const R = s.routes.length;
    const cache = pending.map((k) => Array.from({ length: R }, (_, r) => this.bestInsertion(s, k, r)));
    const alive = pending.map(() => true);
    let remaining = pending.length;
    while (remaining > 0) {
      let pick = -1;
      let pickR = -1;
      let pickScore = -Infinity;
      for (let i = 0; i < pending.length; i++) {
        if (!alive[i]) continue;
        let b1 = Infinity;
        let b2 = Infinity;
        let r1 = -1;
        for (let r = 0; r < R; r++) {
          const ins = cache[i][r];
          if (!ins) continue;
          if (ins.delta < b1) {
            b2 = b1;
            b1 = ins.delta;
            r1 = r;
          } else if (ins.delta < b2) b2 = ins.delta;
        }
        if (r1 < 0) continue;
        let score = (b2 < Infinity ? b2 - b1 : 1e6) - b1 * 1e-3;
        if (this.noise > 0) score *= 1 + this.noise * (this.rng() - 0.5);
        if (score > pickScore) {
          pickScore = score;
          pick = i;
          pickR = r1;
        }
      }
      if (pick < 0) break;
      this.insert(s, pending[pick], pickR, cache[pick][pickR]);
      alive[pick] = false;
      remaining--;
      for (let i = 0; i < pending.length; i++) {
        if (alive[i]) cache[i][pickR] = this.bestInsertion(s, pending[i], pickR);
      }
    }
    for (let i = 0; i < pending.length; i++) if (alive[i]) s.unassigned.add(pending[i]);
  }
  /** Remove a random or geographically related group of batches. */
  ruin(s) {
    const assigned = [];
    s.routes.forEach((seq) => seq.forEach((n) => (n - this.m.V) % 2 === 0 && assigned.push(this.jobOf(n))));
    const pending = [...s.unassigned];
    s.unassigned.clear();
    if (assigned.length === 0) return pending;
    const maxQ = Math.max(1, Math.min(assigned.length, Math.ceil(this.m.J * 0.35), 10));
    const q = 1 + Math.floor(this.rng() * maxQ);
    let chosen;
    if (this.rng() < 0.5) {
      const a = assigned.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(this.rng() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      chosen = a.slice(0, q);
    } else {
      const seed = assigned[Math.floor(this.rng() * assigned.length)];
      const ps = this.pickupNode(seed);
      const N = this.N;
      const rel = (k) => {
        const pk = this.pickupNode(k);
        return this.tmiles[ps * N + pk] + this.tmiles[(ps + 1) * N + pk + 1] + this.rng() * 0.5;
      };
      chosen = assigned.map((k) => [k, rel(k)]).sort((x, y) => x[1] - y[1]).slice(0, q).map((x) => x[0]);
    }
    const removed = new Set(chosen);
    for (let r = 0; r < s.routes.length; r++) {
      const before = s.routes[r];
      const after = before.filter((n) => !removed.has(this.jobOf(n)));
      if (after.length === before.length) continue;
      s.routes[r] = after;
      s.costs[r] = this.run(r, after);
      if (!(s.costs[r] < Infinity)) {
        after.forEach((n) => (n - this.m.V) % 2 === 0 && removed.add(this.jobOf(n)));
        s.routes[r] = [];
        s.costs[r] = 0;
      }
    }
    return [...removed, ...pending];
  }
  total(s) {
    let t = 0;
    for (const c of s.costs) t += c;
    for (const k of s.unassigned) t += this.opts.unassignedPenalty * (this.m.input.jobs[k].priority ?? 1);
    return t;
  }
  routingCost(s) {
    return s.costs.reduce((a, b) => a + b, 0);
  }
  clone(s) {
    return { routes: s.routes.map((r) => r.slice()), costs: s.costs.slice(), unassigned: new Set(s.unassigned) };
  }
  solve() {
    const s = {
      routes: Array.from({ length: this.m.V }, () => []),
      costs: new Array(this.m.V).fill(0),
      unassigned: /* @__PURE__ */ new Set()
    };
    this.recreate(s, Array.from({ length: this.m.J }, (_, k) => k));
    let cur = s;
    let curTotal = this.total(cur);
    let best = this.clone(cur);
    let bestTotal = curTotal;
    const T0 = 0.03 * Math.max(this.routingCost(cur), 10);
    const deadline = now() + this.opts.timeLimitMs;
    const iters = this.m.J === 0 ? 0 : this.opts.iterations;
    this.noise = 0.2;
    let it = 0;
    for (; it < iters; it++) {
      if (it % 25 === 0 && now() > deadline) break;
      const cand = this.clone(cur);
      this.recreate(cand, this.ruin(cand));
      const candTotal = this.total(cand);
      const temp = T0 * (1 - it / iters) + 1e-6;
      if (candTotal < curTotal - 1e-9 || this.rng() < Math.exp((curTotal - candTotal) / temp)) {
        cur = cand;
        curTotal = candTotal;
        if (curTotal < bestTotal - 1e-9) {
          best = this.clone(cur);
          bestTotal = curTotal;
        }
      }
    }
    return { best, iterations: it };
  }
  /** Human-readable reason a batch couldn't be routed. */
  diagnose(k) {
    const m = this.m;
    const job = m.input.jobs[k];
    const vs = m.input.vehicles;
    const N = this.N;
    const p = this.pickupNode(k);
    const d = p + 1;
    const drop = m.nodes[d];
    const compatible = vs.map((_, v) => v).filter((v) => m.compat[k][v]);
    if (compatible.length === 0) {
      if (job.temp === "cold" && !vs.some((v) => v.canCarry.cold)) return "No refrigerated vehicle available for cold food";
      if (job.temp !== "ambient" && vs.some((v) => v.canCarry[job.temp])) {
        const tc = vs.filter((v) => v.canCarry[job.temp]).map((v) => v.tempCapacityLbs?.[job.temp] ?? Infinity);
        if (job.lbs > Math.max(...tc)) return `Too much ${job.temp} food (${job.lbs} lbs) for any available ${job.temp === "cold" ? "cooler/refrigerated" : "hot-holding"} space`;
      }
      if (job.temp === "hot" && !vs.some((v) => v.canCarry.hot)) return "No vehicle can hot-hold this food";
      const suitable = vs.filter((v) => job.temp === "ambient" || v.canCarry[job.temp]);
      const maxCap = Math.max(0, ...suitable.map((v) => v.capacityLbs));
      if (job.lbs > maxCap) return `Batch (${job.lbs} lbs) exceeds every suitable vehicle's capacity (max ${maxCap} lbs)`;
      if (job.cuFt != null && suitable.every((v) => v.capacityCuFt != null && job.cuFt > v.capacityCuFt)) {
        return `Batch (${job.cuFt} cu ft) doesn't fit in any suitable vehicle's cargo space`;
      }
      return "No vehicle is allowed to deliver to this receiver";
    }
    const direct = this.tt(p, d, m.nodes[p].open + m.nodes[p].service);
    const earliest = m.nodes[p].open + m.nodes[p].service + direct;
    if (earliest > drop.close) {
      return `Earliest possible arrival ${formatTime(earliest)} is after ${drop.site?.name} stops receiving at ${formatTime(drop.close)}`;
    }
    if (direct > m.maxRide[k]) {
      return `Drive time (${Math.round(direct)} min) exceeds the ${m.maxRide[k]}-min food-safety limit`;
    }
    if (!compatible.some((v) => this.run(v, [p, d]) < Infinity)) {
      return "No suitable vehicle can reach it within its shift and these time windows";
    }
    return "All suitable vehicles are fully booked in this time window";
  }
};
function solve(model, matrix, opts) {
  const t0 = now();
  const solver = new Solver(model, matrix, opts);
  const { best, iterations } = solver.solve();
  const ms = Math.round(now() - t0);
  const routes = [];
  best.routes.forEach((seq, v) => {
    if (seq.length === 0) return;
    const veh = model.input.vehicles[v];
    const detail = { stops: [], t0: 0, end: 0, miles: 0, peak: 0, cost: 0 };
    solver.run(v, seq, detail);
    const stops = detail.stops.map((st, i) => {
      const nd = model.nodes[st.node];
      const job = model.input.jobs[nd.job];
      const site = nd.site;
      const win = nd.kind === "pickup" ? job.pickupWindow : job.dropoffWindow;
      return {
        seq: i + 1,
        type: nd.kind,
        jobId: job.id,
        batchId: job.batchId,
        description: job.description,
        siteId: site.id,
        siteName: site.name,
        address: site.address,
        lat: site.lat,
        lng: site.lng,
        instructions: site.instructions,
        window: win,
        arrive: formatTime(st.arrive),
        serviceStart: formatTime(st.start),
        depart: formatTime(st.depart),
        arriveMin: round1(st.arrive),
        serviceStartMin: round1(st.start),
        departMin: round1(st.depart),
        waitMinutes: Math.round(st.start - st.arrive),
        lbs: job.lbs,
        temp: job.temp,
        loadAfterLbs: st.load
      };
    });
    routes.push({
      vehicleId: veh.id,
      vehicleLabel: veh.label,
      vehicleType: veh.type,
      carrier: veh.carrier,
      color: ROUTE_COLORS[routes.length % ROUTE_COLORS.length],
      start: { label: veh.start.label, lat: veh.start.lat, lng: veh.start.lng, departAt: formatTime(detail.t0) },
      stops,
      endAt: formatTime(detail.end),
      totalMiles: round1(detail.miles),
      totalMinutes: Math.round(detail.end - detail.t0),
      costUsd: round2(detail.cost),
      peakLoadLbs: detail.peak,
      capacityLbs: veh.capacityLbs,
      capacityCuFt: veh.capacityCuFt
    });
  });
  const unassigned = [...best.unassigned].sort((a, b) => a - b).map((k) => {
    const j = model.input.jobs[k];
    return {
      jobId: j.id,
      batchId: j.batchId,
      description: j.description,
      pickupSiteId: j.pickupSiteId,
      dropoffSiteId: j.dropoffSiteId,
      lbs: j.lbs,
      temp: j.temp,
      reason: solver.diagnose(k)
    };
  });
  const routedJobs = model.input.jobs.filter((_, k) => !best.unassigned.has(k));
  return {
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    matrixSource: matrix.source,
    traffic: matrix.traffic ? { provider: matrix.traffic.provider, fetchedAt: matrix.traffic.fetchedAt, samples: matrix.traffic.minutes.length, stepMin: matrix.traffic.stepMin } : null,
    routes,
    unassigned,
    totals: {
      jobs: model.J,
      jobsRouted: routedJobs.length,
      lbsRouted: routedJobs.reduce((a, j) => a + j.lbs, 0),
      miles: round1(routes.reduce((a, r) => a + r.totalMiles, 0)),
      vehicleMinutes: routes.reduce((a, r) => a + r.totalMinutes, 0),
      costUsd: round2(routes.reduce((a, r) => a + r.costUsd, 0)),
      vehiclesUsed: routes.length
    },
    solver: { iterations, ms, seed: opts.seed }
  };
}
async function attachGeometry(plan, baseUrl) {
  for (let i = 0; i < plan.routes.length; i++) {
    const r = plan.routes[i];
    if (i > 0) await sleep(1100);
    const pts = [{ lat: r.start.lat, lng: r.start.lng }, ...r.stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
    const { geometry, source } = await routeGeometry(pts, { baseUrl });
    r.geometry = geometry;
    r.geometrySource = source;
  }
}
function now() {
  return globalThis.performance?.now() ?? Date.now();
}
var round1 = (x) => Math.round(x * 10) / 10;
var round2 = (x) => Math.round(x * 100) / 100;
function stripUndefined(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== void 0));
}

// lib/adapters.ts
var SF_BOUNDS = { minLat: 37.7, maxLat: 37.84, minLng: -122.53, maxLng: -122.35 };
function inSanFrancisco(lat, lng) {
  return lat >= SF_BOUNDS.minLat && lat <= SF_BOUNDS.maxLat && lng >= SF_BOUNDS.minLng && lng <= SF_BOUNDS.maxLng;
}
function buildRoutingInput(args) {
  const issues = [];
  const weekday = weekdayOf(args.serviceDate);
  const sites = /* @__PURE__ */ new Map();
  const restaurants = /* @__PURE__ */ new Map();
  for (const r of args.restaurants) {
    if (!validCoord(r.lat, r.lng)) {
      issues.push({ kind: "restaurant", id: r.id, message: "Missing or invalid coordinates" });
      continue;
    }
    if (!inSanFrancisco(r.lat, r.lng)) {
      issues.push({ kind: "restaurant", id: r.id, message: "Outside San Francisco service area" });
      continue;
    }
    restaurants.set(r.id, r);
    sites.set(r.id, {
      id: r.id,
      kind: "supplier",
      name: r.name,
      address: /san francisco/i.test(r.address) ? r.address : `${r.address}, San Francisco, CA${r.zip ? ` ${r.zip}` : ""}`,
      lat: r.lat,
      lng: r.lng,
      instructions: r.instructions
    });
  }
  const receivers = /* @__PURE__ */ new Map();
  for (const r of args.receivers) {
    if (!validCoord(r.lat, r.lng)) {
      issues.push({ kind: "receiver", id: r.id, message: "Missing coordinates; geocode the address first" });
      continue;
    }
    if (!inSanFrancisco(r.lat, r.lng)) {
      issues.push({ kind: "receiver", id: r.id, message: "Outside San Francisco service area" });
      continue;
    }
    if (!r.acceptsDropoff) {
      issues.push({ kind: "receiver", id: r.id, message: "Doesn't accept drop-offs; only receiver pickup can serve it" });
    }
    receivers.set(r.id, r);
    sites.set(r.id, { id: r.id, kind: "receiver", name: r.name, address: r.address, lat: r.lat, lng: r.lng, contact: r.contact, instructions: r.instructions });
  }
  const batches = new Map(args.batches.map((b) => [b.id, b]));
  const jobs = [];
  for (const m of args.matches) {
    if (m.receiverId === "compost") continue;
    const b = batches.get(m.batchId);
    if (!b) {
      issues.push({ kind: "match", id: m.batchId, message: "Match refers to an unknown batch" });
      continue;
    }
    const rcv = receivers.get(m.receiverId);
    if (!rcv || !sites.has(b.restaurantId)) {
      issues.push({ kind: "batch", id: b.id, message: !rcv ? `Receiver ${m.receiverId} unavailable` : `Restaurant ${b.restaurantId} unavailable` });
      continue;
    }
    const donor = restaurants.get(b.restaurantId);
    const prepared = b.prepared ?? b.temp !== "ambient";
    if (prepared && (!donor.preparedFoodAllowed || donor.safety === "blocked")) {
      issues.push({ kind: "batch", id: b.id, message: `${donor.name} can't donate prepared food right now (recent inspection: ${donor.safety})` });
      continue;
    }
    if (!rcv.acceptsTemps.includes(b.temp)) {
      issues.push({ kind: "batch", id: b.id, message: `${rcv.name} doesn't accept ${b.temp} food` });
      continue;
    }
    if (b.temp === "cold" && !rcv.hasColdStorage) {
      issues.push({ kind: "batch", id: b.id, message: `${rcv.name} has no cold storage` });
      continue;
    }
    const ready = parseTime(b.readyAt);
    const deadline = b.mustDeliverBy ? parseTime(b.mustDeliverBy) : Infinity;
    const window = (rcv.receivingHours[weekday] ?? []).map((h) => ({ open: parseTime(h.open), close: Math.min(parseTime(h.close), deadline) })).find((h) => h.close > ready && h.close > h.open);
    if (!window) {
      issues.push({ kind: "batch", id: b.id, message: `${rcv.name} isn't receiving on ${weekday} after ${b.readyAt}` });
      continue;
    }
    jobs.push({
      id: `job-${b.id}`,
      batchId: b.id,
      description: b.description,
      pickupSiteId: b.restaurantId,
      dropoffSiteId: rcv.id,
      lbs: b.lbs,
      temp: b.temp,
      cuFt: b.cuFt,
      pickupWindow: { start: b.readyAt, end: b.availableUntil },
      dropoffWindow: { start: hhmm(window.open), end: hhmm(window.close) },
      maxRideMinutes: b.maxRideMinutes
    });
  }
  const used = new Set(jobs.flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  return {
    input: { sites: [...sites.values()].filter((s) => used.has(s.id)), vehicles: args.vehicles ?? [], jobs },
    issues
  };
}
function weekdayOf(date) {
  const d = /* @__PURE__ */ new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`Bad serviceDate "${date}" (expected YYYY-MM-DD)`);
  return WEEKDAYS[d.getUTCDay()];
}
function validCoord(lat, lng) {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng);
}
function hhmm(min) {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(Math.round(min % 60)).padStart(2, "0")}`;
}

// lib/drivers.ts
var DEFAULT_HOT_BAG_LBS = 40;
var DEFAULT_COOLER_LBS = 50;
function driverCanCarry(d) {
  return {
    hot: d.equipment.insulatedBags || d.equipment.refrigerated,
    cold: d.equipment.cooler || d.equipment.refrigerated
  };
}
function driverToVehicle(d, rates, reliabilityWeight = 0.5) {
  const reliabilityNudge = d.rating == null ? 0 : Math.max(0, 5 - d.rating) * reliabilityWeight;
  return {
    id: d.id,
    label: `${d.name} \xB7 ${d.vehicle.description}`,
    type: "gig_car",
    carrier: "Direkt drivers",
    start: d.home,
    shift: d.availability,
    capacityLbs: d.vehicle.maxLbs,
    capacityCuFt: d.vehicle.trunkCuFt,
    canCarry: driverCanCarry(d),
    tempCapacityLbs: {
      // A powered fridge is limited only by the trunk; bags and coolers by their own size.
      hot: d.equipment.refrigerated ? void 0 : d.equipment.insulatedBags ? d.equipment.hotBagLbs ?? DEFAULT_HOT_BAG_LBS : 0,
      cold: d.equipment.refrigerated ? void 0 : d.equipment.cooler ? d.equipment.coolerLbs ?? DEFAULT_COOLER_LBS : 0
    },
    maxStops: rates.maxStopsPerOffer,
    costPerMile: rates.perMile,
    costPerHour: rates.perMinute * 60,
    fixedCost: rates.basePerTrip + reliabilityNudge
  };
}
function quotePay(route, rates) {
  const miles = route.totalMiles;
  const minutes = route.totalMinutes;
  const lbs = route.stops.filter((s) => s.type === "pickup").reduce((a, s) => a + s.lbs, 0);
  const base = rates.basePerTrip;
  const stops = rates.perStop * route.stops.length;
  const distance = rates.perMile * miles;
  const time = rates.perMinute * minutes;
  const weight = rates.perLb * lbs;
  const subtotal = base + stops + distance + time + weight;
  const floor = Math.max(
    rates.minimumPerTrip,
    (rates.minimumEngagedHourly ?? 0) * (minutes / 60) + (rates.minimumPerEngagedMile ?? 0) * miles
  );
  const minimumTopUp = Math.max(0, floor - subtotal);
  const total = round22(subtotal + minimumTopUp);
  return {
    base: round22(base),
    stops: round22(stops),
    distance: round22(distance),
    time: round22(time),
    weight: round22(weight),
    minimumTopUp: round22(minimumTopUp),
    total,
    miles,
    minutes,
    lbs,
    estHourly: minutes > 0 ? round22(total / (minutes / 60)) : total
  };
}
async function dispatch(state, opts = {}) {
  const now2 = opts.now ?? (/* @__PURE__ */ new Date()).toISOString();
  const ttl = opts.offerTtlSeconds ?? 90;
  const live = state.offers.filter((o) => o.status === "offered" || o.status === "accepted");
  const heldJobs = new Set(live.flatMap((o) => o.jobIds));
  const busyVehicles = new Set(live.map((o) => o.vehicleId));
  const excluded = new Set(state.excludedDriverIds);
  const jobs = state.jobs.filter((j) => !heldJobs.has(j.id));
  if (jobs.length === 0) return { ...state, unassigned: [] };
  const driverVehicles = state.drivers.filter((d) => !excluded.has(d.id) && !busyVehicles.has(d.id)).map((d) => driverToVehicle(d, state.rates, opts.reliabilityWeight));
  const fleet = state.fleet.filter((v) => !busyVehicles.has(v.id));
  const vehicles = [...driverVehicles, ...fleet];
  const usedSites = new Set(jobs.flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  const input = { sites: state.sites.filter((s) => usedSites.has(s.id)), vehicles, jobs };
  const { now: _n, offerTtlSeconds: _t, reliabilityWeight: _r, ...routingOpts } = opts;
  const plan = vehicles.length ? await planRoutes(input, routingOpts) : { routes: [], unassigned: jobs.map((j) => unassignedFromJob(j, "No drivers online")) };
  const driverIds = new Set(state.drivers.map((d) => d.id));
  const expiresAt = new Date(Date.parse(now2) + ttl * 1e3).toISOString();
  const offers = plan.routes.map((route) => {
    const isDriver = driverIds.has(route.vehicleId);
    const pay = isDriver ? quotePay(route, state.rates) : null;
    const cost = pay ? pay.total : route.costUsd;
    return {
      id: `offer-${route.vehicleId}-${Date.parse(now2).toString(36)}`,
      driverId: isDriver ? route.vehicleId : null,
      vehicleId: route.vehicleId,
      route,
      jobIds: [...new Set(route.stops.map((s) => s.jobId))],
      pay,
      supplierFee: round22(cost * (1 + state.rates.platformFeePct)),
      status: "offered",
      offeredAt: now2,
      expiresAt
    };
  });
  return { ...state, offers: [...state.offers, ...offers], unassigned: plan.unassigned };
}
function respondToOffer(state, offerId, response, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const offer = state.offers.find((o) => o.id === offerId);
  if (!offer) throw new Error(`Unknown offer ${offerId}`);
  if (offer.status !== "offered") throw new Error(`Offer ${offerId} is already ${offer.status}`);
  if (Date.parse(now2) > Date.parse(offer.expiresAt)) throw new Error(`Offer ${offerId} has expired`);
  const status = response === "accept" ? "accepted" : "declined";
  return {
    ...state,
    offers: state.offers.map((o) => o.id === offerId ? { ...o, status, respondedAt: now2 } : o),
    excludedDriverIds: status === "declined" && offer.driverId ? [...state.excludedDriverIds, offer.driverId] : state.excludedDriverIds
  };
}
function expireOffers(state, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const t = Date.parse(now2);
  const expired = state.offers.filter((o) => o.status === "offered" && Date.parse(o.expiresAt) < t);
  if (!expired.length) return { state, changed: false };
  const ids = new Set(expired.map((o) => o.id));
  return {
    state: {
      ...state,
      offers: state.offers.map((o) => ids.has(o.id) ? { ...o, status: "expired" } : o),
      excludedDriverIds: [...state.excludedDriverIds, ...expired.flatMap((o) => o.driverId ? [o.driverId] : [])]
    },
    changed: true
  };
}
function startTrip(offer, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (offer.status !== "accepted") throw new Error("Only accepted offers can start a trip");
  return {
    id: `trip-${offer.id}`,
    offerId: offer.id,
    driverId: offer.driverId,
    vehicleId: offer.vehicleId,
    status: "active",
    stops: offer.route.stops.map((s) => ({ ...s, status: "pending", flags: [] })),
    pay: offer.pay,
    startedAt: now2
  };
}
var SAFE_TEMP_F = { coldMax: 41, hotMin: 135 };
function confirmStop(trip, seq, ev, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (trip.status !== "active") throw new Error("Trip is not active");
  const idx = trip.stops.findIndex((s) => s.seq === seq);
  if (idx < 0) throw new Error(`No stop ${seq}`);
  const next = trip.stops.findIndex((s) => s.status === "pending");
  if (idx !== next) throw new Error(`Complete stop ${trip.stops[next]?.seq} first`);
  const stop = trip.stops[idx];
  const flags = [];
  if (stop.type === "pickup") {
    if (!(typeof ev.actualLbs === "number" && ev.actualLbs > 0)) throw new Error("Enter the weighed amount (lbs) at pickup");
    if (stop.temp !== "ambient" && typeof ev.tempF !== "number") throw new Error(`Record the food temperature for ${stop.temp} food`);
    const tempFlag = checkTemp(stop.temp, ev.tempF);
    if (tempFlag) flags.push(tempFlag);
    if (Math.abs(ev.actualLbs - stop.lbs) / stop.lbs > 0.25) {
      flags.push(`Weight ${ev.actualLbs} lbs differs from the planned ${stop.lbs} lbs by more than 25%`);
    }
  } else {
    if (!ev.signedBy?.trim()) throw new Error("Enter the name of the person who received the food");
    const pickup = trip.stops.find((s) => s.type === "pickup" && s.jobId === stop.jobId);
    if (pickup?.flags.some((f) => f.startsWith("Unsafe"))) flags.push("Picked up outside safe temperature; receiver should inspect before accepting");
    const tempFlag = checkTemp(stop.temp, ev.tempF);
    if (tempFlag) flags.push(tempFlag);
  }
  const stops = trip.stops.map((s, i) => i === idx ? { ...s, ...ev, status: "done", completedAt: now2, flags } : s);
  const done = stops.every((s) => s.status === "done");
  return { ...trip, stops, status: done ? "completed" : "active", completedAt: done ? now2 : void 0 };
}
function checkTemp(temp, tempF) {
  if (typeof tempF !== "number") return null;
  if (temp === "cold" && tempF > SAFE_TEMP_F.coldMax) return `Unsafe: cold food at ${tempF}\xB0F (must be \u2264${SAFE_TEMP_F.coldMax}\xB0F)`;
  if (temp === "hot" && tempF < SAFE_TEMP_F.hotMin) return `Unsafe: hot food at ${tempF}\xB0F (must be \u2265${SAFE_TEMP_F.hotMin}\xB0F)`;
  return null;
}
function donationEvidence(trip) {
  const jobIds = [...new Set(trip.stops.map((s) => s.jobId))];
  return jobIds.map((jobId) => {
    const p = trip.stops.find((s) => s.jobId === jobId && s.type === "pickup");
    const d = trip.stops.find((s) => s.jobId === jobId && s.type === "dropoff");
    return {
      batchId: p.batchId,
      donorSiteId: p.siteId,
      receiverSiteId: d.siteId,
      actualLbs: p.actualLbs ?? null,
      pickupTempF: p.tempF ?? null,
      dropoffTempF: d.tempF ?? null,
      pickedUpAt: p.completedAt ?? null,
      deliveredAt: d.completedAt ?? null,
      receivedBy: d.signedBy ?? null,
      photos: [p.photoUrl, d.photoUrl].filter(Boolean),
      flags: [...p.flags, ...d.flags],
      complete: p.status === "done" && d.status === "done"
    };
  });
}
function earningsSummary(trips, driverId) {
  const mine = trips.filter((t) => t.driverId === driverId && t.status === "completed" && t.pay);
  const total = mine.reduce((a, t) => a + t.pay.total, 0);
  const minutes = mine.reduce((a, t) => a + t.pay.minutes, 0);
  return {
    trips: mine.length,
    totalUsd: round22(total),
    lbsDelivered: mine.reduce((a, t) => a + t.stops.filter((s) => s.type === "pickup").reduce((x, s) => x + (s.actualLbs ?? s.lbs), 0), 0),
    miles: Math.round(mine.reduce((a, t) => a + t.pay.miles, 0) * 10) / 10,
    activeMinutes: minutes,
    estHourly: minutes ? round22(total / (minutes / 60)) : 0
  };
}
function navigationUrl(stop) {
  return `https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lng}&travelmode=driving`;
}
function unassignedFromJob(j, reason) {
  return { jobId: j.id, batchId: j.batchId, description: j.description, pickupSiteId: j.pickupSiteId, dropoffSiteId: j.dropoffSiteId, lbs: j.lbs, temp: j.temp, reason };
}
var round22 = (x) => Math.round(x * 100) / 100;

// lib/manifest.ts
function supplierManifest(plan, supplierSiteIds) {
  const mine = (siteId) => !supplierSiteIds || supplierSiteIds.includes(siteId);
  const pickups = [];
  const byCarrier = /* @__PURE__ */ new Map();
  for (const r of plan.routes) {
    const ours = r.stops.filter((s) => s.type === "pickup" && mine(s.siteId));
    if (ours.length === 0) continue;
    for (const p of ours) {
      const drop = r.stops.find((s) => s.type === "dropoff" && s.jobId === p.jobId);
      pickups.push({
        siteName: p.siteName,
        address: p.address,
        batchId: p.batchId,
        description: p.description,
        lbs: p.lbs,
        temp: p.temp,
        carrier: r.carrier,
        vehicleLabel: r.vehicleLabel,
        pickupWindow: `${p.window.start}\u2013${p.window.end}`,
        pickupEta: p.serviceStart,
        deliverTo: drop.siteName,
        deliverEta: drop.serviceStart
      });
    }
    const list = byCarrier.get(r.carrier) ?? [];
    list.push(r);
    byCarrier.set(r.carrier, list);
  }
  pickups.sort((a, b) => a.siteName.localeCompare(b.siteName) || a.pickupEta.localeCompare(b.pickupEta));
  return {
    generatedAt: plan.generatedAt,
    supplierSiteIds: supplierSiteIds ?? "all",
    pickups,
    carriers: [...byCarrier].map(([carrier, routes]) => ({ carrier, routes, csv: routesToCSV(routes) })),
    unassigned: plan.unassigned.filter((u) => mine(u.pickupSiteId))
  };
}
function routesToCSV(routes) {
  const header = [
    "carrier",
    "vehicle",
    "vehicle_type",
    "stop_seq",
    "stop_type",
    "site",
    "address",
    "lat",
    "lng",
    "window_start",
    "window_end",
    "eta",
    "depart",
    "batch_id",
    "description",
    "lbs",
    "temp",
    "load_after_lbs",
    "instructions"
  ];
  const rows = [header.join(",")];
  for (const r of routes) {
    rows.push(
      [r.carrier, r.vehicleLabel, r.vehicleType, 0, "start", r.start.label, "", r.start.lat, r.start.lng, "", "", r.start.departAt, r.start.departAt, "", "", "", "", 0, ""].map(csvCell).join(",")
    );
    for (const s of r.stops) {
      rows.push(
        [
          r.carrier,
          r.vehicleLabel,
          r.vehicleType,
          s.seq,
          s.type,
          s.siteName,
          s.address,
          s.lat,
          s.lng,
          s.window.start,
          s.window.end,
          s.serviceStart,
          s.depart,
          s.batchId,
          s.description,
          s.lbs,
          s.temp,
          s.loadAfterLbs,
          s.instructions ?? ""
        ].map(csvCell).join(",")
      );
    }
  }
  return rows.join("\n") + "\n";
}
function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// lib/dispatch.ts
var PIN_STYLES = {
  restaurant: { color: "#ea580c", label: "Restaurant", glyph: "R" },
  receiver: { color: "#2563eb", label: "Receiver (meal program)", glyph: "M" },
  pantry: { color: "#16a34a", label: "Pantry / food bank", glyph: "P" }
};
var PANTRY_NAME = /\b(pantry|pantries|food bank)\b/i;
function pinKind(site) {
  if (site.kind === "supplier") return "restaurant";
  if (site.kind !== "receiver") return null;
  if (site.receiverType) return site.receiverType === "pantry" ? "pantry" : "receiver";
  return PANTRY_NAME.test(site.name) ? "pantry" : "receiver";
}
function buildDispatchView(plan, sites) {
  const pins = /* @__PURE__ */ new Map();
  for (const s of sites) {
    const kind = pinKind(s);
    if (!kind) continue;
    pins.set(s.id, {
      id: s.id,
      kind,
      name: s.name,
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      color: PIN_STYLES[kind].color,
      instructions: s.instructions,
      visits: []
    });
  }
  for (const r of plan.routes) {
    for (const s of r.stops) {
      pins.get(s.siteId)?.visits.push({
        vehicleId: r.vehicleId,
        vehicleLabel: r.vehicleLabel,
        routeColor: r.color,
        seq: s.seq,
        type: s.type,
        eta: s.serviceStart,
        window: `${s.window.start}\u2013${s.window.end}`,
        lbs: s.lbs,
        temp: s.temp,
        batchId: s.batchId,
        description: s.description
      });
    }
  }
  for (const p of pins.values()) p.visits.sort((a, b) => a.eta.localeCompare(b.eta));
  const routes = plan.routes.map(toDispatchRoute);
  const all = [...[...pins.values()].map((p) => [p.lat, p.lng]), ...routes.flatMap((r) => r.positions)];
  return {
    generatedAt: plan.generatedAt,
    pins: [...pins.values()],
    routes,
    unassigned: plan.unassigned,
    bounds: boundsOf(all),
    totals: plan.totals
  };
}
function toDispatchRoute(r) {
  const road = r.geometry && r.geometry.coordinates.length >= 2 && r.geometrySource !== "straight-line";
  const positions = road ? r.geometry.coordinates.map(([lng, lat]) => [lat, lng]) : [[r.start.lat, r.start.lng], ...r.stops.map((s) => [s.lat, s.lng])];
  return {
    vehicleId: r.vehicleId,
    label: r.vehicleLabel,
    carrier: r.carrier,
    color: r.color,
    positions,
    straightLine: !road,
    start: r.start,
    stops: r.stops.length,
    miles: r.totalMiles,
    minutes: r.totalMinutes,
    endAt: r.endAt
  };
}
function boundsOf(points) {
  if (points.length === 0) return null;
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const [lat, lng] of points) {
    s = Math.min(s, lat);
    n = Math.max(n, lat);
    w = Math.min(w, lng);
    e = Math.max(e, lng);
  }
  return [[s, w], [n, e]];
}

// base44/src/direkt-dispatch.ts
async function handle(body, ctx = {}) {
  if (body && typeof body === "object" && body.state?.serviceDate) {
    body = { ...body, options: routingOptions(body.options, body.state.serviceDate, ctx) };
  }
  switch (body?.action) {
    case "buildInput":
      return buildRoutingInput(body.args);
    case "dispatch":
      return dispatch(body.state, body.options ?? {});
    case "respond": {
      const s = respondToOffer(body.state, body.offerId, body.response, body.now);
      return body.response === "decline" ? dispatch(s, { ...body.options ?? {}, now: body.now }) : s;
    }
    case "expire": {
      const { state, changed } = expireOffers(body.state, body.now);
      return changed ? dispatch(state, { ...body.options ?? {}, now: body.now }) : state;
    }
    case "startTrip": {
      const offer = body.state.offers.find((o) => o.id === body.offerId);
      if (!offer) throw new Error(`Unknown offer ${body.offerId}`);
      const trip = startTrip(offer, body.now);
      return { ...trip, stops: trip.stops.map((s) => ({ ...s, navigationUrl: navigationUrl(s) })) };
    }
    case "confirmStop": {
      const trip = confirmStop(body.trip, body.seq, body.evidence ?? {}, body.now);
      return { trip, evidence: trip.status === "completed" ? donationEvidence(trip) : null };
    }
    case "earnings":
      return earningsSummary(body.trips, body.driverId);
    case "manifest": {
      const routes = body.state.offers.filter((o) => o.status === "accepted" || o.status === "offered").map((o) => o.route);
      return supplierManifest({ routes, unassigned: body.state.unassigned }, body.supplierSiteIds);
    }
    case "dispatchView": {
      const routes = body.state.offers.filter((o) => o.status === "accepted" || o.status === "offered").map((o) => o.route);
      return buildDispatchView({ routes, unassigned: body.state.unassigned, generatedAt: (/* @__PURE__ */ new Date()).toISOString(), totals: void 0 }, body.state.sites);
    }
    default:
      throw new Error(`Unknown action "${body?.action}"`);
  }
}
function routingOptions(options, serviceDate, ctx) {
  const o = { ...options ?? {} };
  const want = o.traffic;
  delete o.traffic;
  if (want === false) return o;
  const keys = ctx.trafficKeys ?? {};
  const provider = want?.provider === "google" || want?.provider === "tomtom" ? want.provider : keys.google ? "google" : keys.tomtom ? "tomtom" : void 0;
  const apiKey = provider ? keys[provider] : void 0;
  if (provider && apiKey) {
    const traffic = { provider, apiKey, serviceDate, stepMin: typeof want?.stepMin === "number" ? want.stepMin : void 0 };
    o.traffic = traffic;
  }
  return o;
}
export {
  handle
};
