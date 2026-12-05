// lib/types.ts
var CATEGORIES = {
  hot_prepared: { label: "Hot prepared", tempControlled: true, prepared: true, dot: "#C2412D" },
  cold_prepared: { label: "Cold prepared", tempControlled: true, prepared: true, dot: "#7A4FA3" },
  protein: { label: "Raw protein", tempControlled: true, prepared: false, dot: "#A8324F" },
  dairy: { label: "Dairy", tempControlled: true, prepared: false, dot: "#2C6DB3" },
  frozen: { label: "Frozen", tempControlled: true, prepared: false, dot: "#5BA4C4" },
  produce: { label: "Produce", tempControlled: false, prepared: false, dot: "#3E8A4F" },
  bakery: { label: "Bakery", tempControlled: false, prepared: false, dot: "#C98E12" },
  packaged: { label: "Packaged", tempControlled: false, prepared: false, dot: "#6B7378" }
};

// lib/deduction.ts
var ENHANCED_CAP_RATE = 0.15;
var SAFE_HARBOR_BASIS_RATE = 0.25;
var CARRYFORWARD_YEARS = 5;
var CORPORATE_FLOOR_RATE = 0.01;
var CORPORATE_FLOOR_FIRST_YEAR = 2026;
var DEDUCTION_DISCLAIMER = "Estimate only, not tax advice. Starting in 2026, the One Big Beautiful Bill Act (P.L. 119-21) added a 1% of taxable income floor on corporate charitable deductions and a 0.5% of AGI floor for individuals who itemize. How these floors apply to enhanced food-inventory deductions under \xA7170(e)(3) is still being clarified, so these figures leave the floors out. Confirm with a CPA before filing.";
var cents = (n) => Math.round(n * 100) / 100;
function assertAmount(name, n) {
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`${name} must be a non-negative number, got ${n}`);
  }
}
function safeHarborBasis(fmv) {
  assertAmount("fmv", fmv);
  return fmv * SAFE_HARBOR_BASIS_RATE;
}
function itemDeduction(basis, fmv) {
  assertAmount("basis", basis);
  assertAmount("fmv", fmv);
  if (fmv <= basis) return fmv;
  return Math.min(basis + 0.5 * (fmv - basis), 2 * basis);
}
function lineDeduction(item, opts = {}) {
  assertAmount("quantity", item.quantity);
  const safeHarbor = opts.safeHarbor ?? false;
  if (!safeHarbor && item.unitBasis === void 0) {
    throw new Error(`"${item.name}" has no unit cost. Enter one or use the 25% safe harbor.`);
  }
  const unitBasis = safeHarbor ? safeHarborBasis(item.unitFmv) : item.unitBasis;
  const unitDeduction = itemDeduction(unitBasis, item.unitFmv);
  const deduction = cents(unitDeduction * item.quantity);
  const cogsAdjustment = cents(unitBasis * item.quantity);
  return {
    name: item.name,
    quantity: item.quantity,
    unitBasis: cents(unitBasis),
    unitFmv: cents(item.unitFmv),
    unitDeduction: cents(unitDeduction),
    deduction,
    cogsAdjustment,
    excessOverBasis: cents(deduction - cogsAdjustment),
    basisMethod: safeHarbor ? "safe_harbor" : "actual"
  };
}
function applyEntityCap(total, taxableIncome, opts = {}) {
  assertAmount("total", total);
  if (!Number.isFinite(taxableIncome)) throw new RangeError("taxableIncome must be a number");
  const year = opts.year ?? CORPORATE_FLOOR_FIRST_YEAR;
  const income = Math.max(0, taxableIncome);
  let floorReduction = 0;
  let current = total;
  if (opts.estimateCorporateFloor && (opts.entityType ?? "c_corp") === "c_corp" && year >= CORPORATE_FLOOR_FIRST_YEAR) {
    floorReduction = Math.min(current, income * CORPORATE_FLOOR_RATE);
    current -= floorReduction;
  }
  const limit = income * ENHANCED_CAP_RATE;
  const prior = [...opts.carryforwards ?? []].filter((c) => c.amount > 0 && c.year < year).sort((a, b) => a.year - b.year);
  const expired = prior.filter((c) => year - c.year > CARRYFORWARD_YEARS);
  const live = prior.filter((c) => year - c.year <= CARRYFORWARD_YEARS);
  const allowedFromCurrent = Math.min(current, limit);
  let room = limit - allowedFromCurrent;
  let allowedFromCarryforward = 0;
  const remaining = [];
  for (const c of live) {
    const used = Math.min(c.amount, room);
    room -= used;
    allowedFromCarryforward += used;
    if (c.amount - used > 0) remaining.push({ year: c.year, amount: cents(c.amount - used) });
  }
  const carryforward = cents(current - allowedFromCurrent);
  if (carryforward > 0) remaining.push({ year, amount: carryforward });
  return {
    limit: cents(limit),
    allowed: cents(allowedFromCurrent + allowedFromCarryforward),
    allowedFromCurrent: cents(allowedFromCurrent),
    allowedFromCarryforward: cents(allowedFromCarryforward),
    carryforward,
    carryforwards: remaining,
    expired: expired.map((c) => ({ year: c.year, amount: cents(c.amount) })),
    floorReduction: cents(floorReduction)
  };
}
function estimatedTaxSavings(deduction, marginalRate) {
  assertAmount("deduction", deduction);
  if (!(marginalRate >= 0 && marginalRate <= 1)) {
    throw new RangeError(`marginalRate must be between 0 and 1, got ${marginalRate}`);
  }
  return cents(deduction * marginalRate);
}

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
  const maxTable = Math.max(2, opts.maxTableSize ?? MAX_TABLE_COORDS);
  const delay = opts.requestDelayMs ?? (base === DEFAULT_OSRM_URL ? 1100 : 0);
  const block = n <= maxTable ? n : Math.floor(maxTable / 2);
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
      if (!first && delay > 0) await sleep(delay);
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
  const step2 = Math.max(15, o.stepMin ?? 60);
  const count = Math.min(MAX_SLICES, Math.floor(Math.max(0, o.toMin - o.fromMin) / step2) + 1);
  const tz = o.timeZone ?? "America/Los_Angeles";
  const now2 = o.now ?? /* @__PURE__ */ new Date();
  const doFetch = o.fetch ?? fetch;
  const minutes = [];
  let miles;
  let lastAt = "";
  let last;
  for (let k = 0; k < count; k++) {
    const at = localToDate(o.serviceDate, o.fromMin + k * step2, tz);
    const depart = at.getTime() <= now2.getTime() + 6e4 ? "now" : at.toISOString();
    if (!(depart === "now" && lastAt === "now" && last)) {
      last = o.provider === "google" ? await googleMatrix(coords, depart, o.apiKey, doFetch) : await tomtomMatrix(coords, depart, o.apiKey, doFetch);
    }
    lastAt = depart;
    minutes.push(last.minutes);
    miles ??= last.miles;
  }
  return { provider: o.provider, startMin: o.fromMin, stepMin: step2, minutes, fetchedAt: now2.toISOString(), miles };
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
  extraBatchServiceMinutes: 3,
  trafficFactor: 1.2,
  returnToStart: false,
  unassignedPenalty: 500,
  iterations: 4e3,
  timeLimitMs: 3e3,
  seed: 42,
  geometry: true,
  osrmUrl: DEFAULT_OSRM_URL
};
var ROUTE_COLORS = ["#6a4fd1", "#0b8793", "#c23a7a", "#9a6a2c", "#4a5fd8", "#5f8a1c", "#b3452c", "#2f7f6f"];
async function planRoutes(input, options = {}) {
  const opts = { ...DEFAULTS, ...stripUndefined(options) };
  const model = buildModel(input, opts);
  let matrix = options.matrix;
  if (matrix) assertMatrixMatches(matrix, model.coords);
  else if (options.offline) matrix = haversineMatrix(model.coords);
  else matrix = await buildMatrix(model.coords, { baseUrl: opts.osrmUrl, maxTableSize: opts.osrmMaxTableSize });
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
  const step2 = Math.max(stepMin, Math.ceil((toMin - fromMin) / 11 / 15) * 15);
  return { fromMin, toMin, stepMin: step2 };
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
    nodes.push({ kind: "pickup", coord: addCoord(p), open: pw[0], close: pw[1], service: job.pickupServiceMinutes ?? opts.pickupServiceMinutes, job: k, site: p });
    nodes.push({ kind: "dropoff", coord: addCoord(d), open: dw[0], close: dw[1], service: job.dropoffServiceMinutes ?? opts.dropoffServiceMinutes, job: k, site: d });
  });
  const compat = input.jobs.map(
    (job) => input.vehicles.map(
      (v) => job.lbs <= v.capacityLbs && (job.cuFt == null || v.capacityCuFt == null || job.cuFt <= v.capacityCuFt) && (job.temp !== "cold" || v.canCarry.cold) && (job.temp !== "hot" || v.canCarry.hot) && (job.temp === "ambient" || v.tempCapacityLbs?.[job.temp] == null || job.lbs <= v.tempCapacityLbs[job.temp]) && (!v.allowedDropoffSiteIds || v.allowedDropoffSiteIds.includes(job.dropoffSiteId)) && (!job.vehicleIds || job.vehicleIds.includes(v.id))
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
    const maxStops = veh.maxStops ?? Infinity;
    let physical = 0;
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
      const sameVisit = pos !== v && m.nodes[pos].coord === nd.coord;
      if (!sameVisit && ++physical > maxStops) return Infinity;
      const service = sameVisit ? Math.min(nd.service, this.opts.extraBatchServiceMinutes) : nd.service;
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
        this.pickDepart[nd.job] = t + service;
      } else {
        if (this.pickStamp[nd.job] !== stamp) return Infinity;
        if (t - this.pickDepart[nd.job] > m.maxRide[nd.job]) return Infinity;
        load -= job.lbs;
        vol -= job.cuFt ?? 0;
        if (job.temp === "hot") hot -= job.lbs;
        if (job.temp === "cold") cold -= job.lbs;
      }
      out?.stops.push({ node, arrive, start: t, depart: t + service, load, sameVisit });
      t += service;
      pos = node;
    }
    if (this.opts.returnToStart) {
      t += this.tt(pos, v, t);
      miles += this.tmiles[pos * N + v];
    }
    if (t > m.shiftEnd[v]) return Infinity;
    const cost = veh.fixedCost + miles * veh.costPerMile + (t - t0) / 60 * veh.costPerHour;
    if (out) Object.assign(out, { t0, end: t, miles, peak, cost, physical });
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
    const detail = { stops: [], physical: 0, t0: 0, end: 0, miles: 0, peak: 0, cost: 0 };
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
        loadAfterLbs: st.load,
        sameVisit: st.sameVisit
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
      physicalStops: detail.physical,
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
      vehiclesUsed: routes.length,
      physicalStops: routes.reduce((a, r) => a + r.physicalStops, 0)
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
      const sfo = r.zip === "94128" || /airport/i.test(r.address);
      issues.push({ kind: "restaurant", id: r.id, message: sfo ? "At SFO (San Mateo County), outside the SF service area" : "Outside San Francisco service area" });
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
      maxRideMinutes: b.maxRideMinutes,
      // Leaving a batch unrouted forfeits its deduction, so weight by value ($100 ≈ +1).
      priority: b.deductionUsd != null ? 1 + b.deductionUsd / 100 : void 0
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
var CATEGORY_TEMP = {
  hot_prepared: "hot",
  cold_prepared: "cold",
  protein: "cold",
  dairy: "cold",
  frozen: "cold",
  // travels in a refrigerated vehicle, like other chilled food
  produce: "ambient",
  bakery: "ambient",
  packaged: "ambient"
};

// lib/drivers.ts
var DEFAULT_PAY_RATES = {
  basePerTrip: 3,
  perStop: 1,
  perMile: 0.75,
  perMinute: 0.2,
  perLb: 0.02,
  minimumPerTrip: 8,
  platformFeePct: 0.15,
  maxStopsPerOffer: 6
};
var DEFAULT_HOT_BAG_LBS = 40;
var VOLUNTEER_ROUTING_COST_PER_MILE = 0.1;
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
    carrier: d.kind === "volunteer" ? "Direkt volunteers" : "Direkt drivers",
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
    // Volunteers cost nothing to dispatch; a small per-mile weight still keeps their routes short.
    costPerMile: d.kind === "volunteer" ? VOLUNTEER_ROUTING_COST_PER_MILE : rates.perMile,
    costPerHour: d.kind === "volunteer" ? 0 : rates.perMinute * 60,
    fixedCost: (d.kind === "volunteer" ? 0 : rates.basePerTrip) + reliabilityNudge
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
function newDispatchState(args) {
  return {
    serviceDate: args.serviceDate,
    sites: args.input.sites,
    jobs: args.input.jobs,
    drivers: args.drivers,
    fleet: args.input.vehicles,
    rates: args.rates ?? DEFAULT_PAY_RATES,
    offers: [],
    excludedDriverIds: [],
    unassigned: []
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
  const volunteerIds = new Set(state.drivers.filter((d) => d.kind === "volunteer").map((d) => d.id));
  const expiresAt = new Date(Date.parse(now2) + ttl * 1e3).toISOString();
  const offers = plan.routes.map((route) => {
    const isDriver = driverIds.has(route.vehicleId);
    const isVolunteer = volunteerIds.has(route.vehicleId);
    const pay = isDriver && !isVolunteer ? quotePay(route, state.rates) : null;
    const cost = isVolunteer ? 0 : pay ? pay.total : route.costUsd;
    return {
      id: `offer-${route.vehicleId}-${Date.parse(now2).toString(36)}`,
      driverId: isDriver ? route.vehicleId : null,
      vehicleId: route.vehicleId,
      route,
      jobIds: [...new Set(route.stops.map((s) => s.jobId))],
      pay,
      supplierFee: round22(cost * (1 + state.rates.platformFeePct)),
      volunteer: isVolunteer,
      estHours: Math.round(route.totalMinutes / 60 * 100) / 100,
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
    volunteer: offer.volunteer,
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
  const raw = String(v ?? "");
  const s = typeof v === "string" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// lib/dispatch.ts
var PIN_STYLES = {
  restaurant: { color: "#f7bd9c", ink: "#9a4317", label: "Donor (restaurant or store)", glyph: "D" },
  receiver: { color: "#a9c8f4", ink: "#24519c", label: "Receiver (meal program)", glyph: "M" },
  pantry: { color: "#a8dcbf", ink: "#1f6b47", label: "Pantry / food bank", glyph: "P" }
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

// lib/stacking.ts
async function proposeAddOn(state, trip, opts = {}) {
  if (trip.status !== "active" || !trip.driverId) return null;
  const driver = state.drivers.find((d) => d.id === trip.driverId);
  const offer = state.offers.find((o) => o.id === trip.offerId);
  if (!driver || !offer) return null;
  const now2 = opts.now ?? (/* @__PURE__ */ new Date()).toISOString();
  const tz = opts.timeZone ?? "America/Los_Angeles";
  const nowHHMM = localHHMM(now2, tz);
  const pending = trip.stops.filter((s) => s.status === "pending");
  if (!pending.length) return null;
  const done = trip.stops.filter((s) => s.status === "done");
  const last = done[done.length - 1];
  const here = opts.here ?? (last ? { lat: last.lat, lng: last.lng } : driver.home);
  const live = new Set(state.offers.filter((o) => o.status === "offered" || o.status === "accepted").flatMap((o) => o.jobIds));
  const radius = opts.radiusMiles ?? 2;
  const routePts = [here, ...pending.map((s) => ({ lat: s.lat, lng: s.lng }))];
  const sites = new Map(state.sites.map((s) => [s.id, s]));
  const candidates = state.jobs.filter((j) => {
    if (live.has(j.id)) return false;
    const p = sites.get(j.pickupSiteId);
    return p ? routePts.some((pt) => haversineMiles(pt, p) <= radius) : false;
  });
  if (!candidates.length) return null;
  const hereSite = { id: `here-${trip.id}`, kind: "depot", name: "Current location", address: "Driver's current location", lat: here.lat, lng: here.lng };
  const pickedUp = new Set(done.filter((s) => s.type === "pickup").map((s) => s.jobId));
  const pickupAt = new Map(done.filter((s) => s.type === "pickup").map((s) => [s.jobId, s.completedAt]));
  const committed = [...new Set(pending.map((s) => s.jobId))].map((jobId) => {
    const orig = state.jobs.find((j) => j.id === jobId);
    const drop = pending.find((s) => s.jobId === jobId && s.type === "dropoff");
    const base2 = orig ?? {
      id: jobId,
      batchId: drop.batchId,
      description: drop.description,
      pickupSiteId: drop.siteId,
      dropoffSiteId: drop.siteId,
      lbs: drop.lbs,
      temp: drop.temp,
      pickupWindow: drop.window,
      dropoffWindow: drop.window
    };
    const onBoard = pickedUp.has(jobId);
    return {
      ...base2,
      vehicleIds: [driver.id],
      priority: 100,
      // never drop committed food to make room
      ...onBoard ? {
        pickupSiteId: hereSite.id,
        pickupWindow: { start: nowHHMM, end: "47:59" },
        pickupServiceMinutes: 0,
        // Food-safety clock keeps running from the real pickup.
        maxRideMinutes: base2.maxRideMinutes != null ? Math.max(0, base2.maxRideMinutes - minutesSince(pickupAt.get(jobId), now2)) : void 0
      } : {}
    };
  });
  const vehicle = { ...driverToVehicle(driver, state.rates), start: { label: "Current location", lat: here.lat, lng: here.lng }, shift: { start: nowHHMM, end: driver.availability.end } };
  vehicle.maxStops = vehicle.maxStops != null ? vehicle.maxStops + 2 : void 0;
  const used = new Set([...committed, ...candidates].flatMap((j) => [j.pickupSiteId, j.dropoffSiteId]));
  const { now: _n, here: _h, radiusMiles: _r, ttlSeconds: _t, timeZone: _z, ...routing } = opts;
  const plan = await planRoutes(
    { sites: [hereSite, ...state.sites.filter((s) => used.has(s.id))], vehicles: [vehicle], jobs: [...committed, ...candidates] },
    { ...routing, geometry: routing.geometry ?? false }
  );
  const route = plan.routes[0];
  if (!route) return null;
  const routed = new Set(route.stops.map((s) => s.jobId));
  if (committed.some((j) => !routed.has(j.id))) return null;
  const addedJobIds = candidates.filter((j) => routed.has(j.id)).map((j) => j.id);
  if (!addedJobIds.length) return null;
  const alone = await planRoutes(
    { sites: [hereSite, ...state.sites.filter((s) => committed.some((j) => j.pickupSiteId === s.id || j.dropoffSiteId === s.id))], vehicles: [vehicle], jobs: committed },
    { ...routing, geometry: false }
  );
  const base = alone.routes[0];
  const extraMiles = round12(route.totalMiles - (base?.totalMiles ?? 0));
  const extraMinutes = Math.round(route.totalMinutes - (base?.totalMinutes ?? 0));
  const extraLbs = candidates.filter((j) => addedJobIds.includes(j.id)).reduce((a, j) => a + j.lbs, 0);
  const extraPay = offer.volunteer ? null : addOnPay(route, base, state.rates, addedJobIds.length * 2);
  return {
    id: `addon-${trip.id}-${Date.parse(now2).toString(36)}`,
    tripId: trip.id,
    offerId: offer.id,
    driverId: driver.id,
    addedJobIds,
    route: { ...route, stops: route.stops.filter((s) => s.siteId !== hereSite.id) },
    extraMiles,
    extraMinutes,
    extraLbs,
    extraPay,
    extraHours: Math.round(Math.max(0, extraMinutes) / 60 * 100) / 100,
    expiresAt: new Date(Date.parse(now2) + (opts.ttlSeconds ?? 60) * 1e3).toISOString()
  };
}
function acceptAddOn(state, trip, addOn, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (Date.parse(now2) > Date.parse(addOn.expiresAt)) throw new Error("Add-on offer expired");
  if (addOn.tripId !== trip.id) throw new Error("Add-on is for a different trip");
  const live = new Set(state.offers.filter((o) => o.id !== addOn.offerId && (o.status === "offered" || o.status === "accepted")).flatMap((o) => o.jobIds));
  if (addOn.addedJobIds.some((j) => live.has(j))) throw new Error("A batch in this add-on was just taken by another driver");
  const done = trip.stops.filter((s) => s.status === "done");
  let seq = done.reduce((a, s) => Math.max(a, s.seq), 0);
  const pending = addOn.route.stops.map((s) => ({ ...s, seq: ++seq, status: "pending", flags: [] }));
  const newTrip = { ...trip, stops: [...done, ...pending] };
  const offer = state.offers.find((o) => o.id === addOn.offerId);
  const pay = offer.pay && addOn.extraPay != null ? { ...offer.pay, total: round23(offer.pay.total + addOn.extraPay), miles: round12(offer.pay.miles + addOn.extraMiles), minutes: offer.pay.minutes + addOn.extraMinutes, lbs: offer.pay.lbs + addOn.extraLbs } : offer.pay;
  const updated = {
    ...offer,
    jobIds: [.../* @__PURE__ */ new Set([...offer.jobIds, ...addOn.addedJobIds])],
    route: { ...offer.route, stops: [...offer.route.stops.filter((s) => done.some((d) => d.seq === s.seq)), ...addOn.route.stops] },
    pay,
    estHours: round23(offer.estHours + addOn.extraHours)
  };
  return {
    state: { ...state, offers: state.offers.map((o) => o.id === offer.id ? updated : o), unassigned: state.unassigned.filter((u) => !addOn.addedJobIds.includes(u.jobId)) },
    trip: { ...newTrip, pay },
    offer: updated
  };
}
function addOnPay(withAdd, alone, rates, addedStops) {
  const a = quotePay(withAdd, { ...rates, minimumPerTrip: 0 });
  const b = alone ? quotePay(alone, { ...rates, minimumPerTrip: 0 }).total : 0;
  const floor = rates.perStop * addedStops + rates.perLb * (a.lbs - (alone ? quotePay(alone, rates).lbs : 0));
  return round23(Math.max(a.total - b, floor));
}
function minutesSince(iso2, now2) {
  return iso2 ? Math.max(0, (Date.parse(now2) - Date.parse(iso2)) / 6e4) : 0;
}
function localHHMM(iso2, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso2));
  return `${parts.find((p) => p.type === "hour").value}:${parts.find((p) => p.type === "minute").value}`;
}
var round12 = (x) => Math.round(x * 10) / 10;
var round23 = (x) => Math.round(x * 100) / 100;

// lib/onboarding.ts
var REQUIREMENTS = {
  restaurant: {
    party: "restaurant",
    title: "Restaurant or food business",
    summary: "Donate surplus food and get audit-ready records for the enhanced deduction.",
    fields: [
      { key: "legalName", label: "Legal business name", required: true, kind: "text" },
      { key: "dba", label: "Doing business as (name on the door)", required: false, kind: "text" },
      { key: "address", label: "Location address (San Francisco)", required: true, kind: "address" },
      { key: "ein", label: "EIN", required: true, kind: "ein", help: "Format 12-3456789. The deduction belongs to this taxpayer." },
      { key: "entityType", label: "Entity type", required: true, kind: "select", options: ["c_corp", "s_corp", "partnership", "sole_prop"] },
      { key: "contactEmail", label: "Contact email", required: true, kind: "email" },
      { key: "taxableIncome", label: "Estimated taxable income this year (for the 15% limit)", required: false, kind: "number", help: "Can be added later by your accountant." }
    ],
    docs: [
      { key: "business_registration", label: "SF Business Registration Certificate", why: "Confirms the business and matches it to the city's registry.", required: true, expires: true },
      { key: "health_permit", label: "SF DPH health permit", why: "Required to donate prepared food; we also check recent inspection results.", required: true, expires: true },
      { key: "donor_agreement", label: "Food donation agreement (SB 1383)", why: "California requires a written agreement between large food generators and food recovery organizations.", required: true, expires: false, signInApp: true }
    ]
  },
  food_program: {
    party: "food_program",
    title: "Food bank, pantry, shelter or meal program",
    summary: "Receive donations that match what you can accept, with advance notice.",
    fields: [
      { key: "legalName", label: "Organization legal name", required: true, kind: "text" },
      { key: "address", label: "Receiving address (San Francisco)", required: true, kind: "address" },
      { key: "ein", label: "EIN", required: true, kind: "ein" },
      { key: "programType", label: "Program type", required: true, kind: "select", options: ["meal_program", "shelter", "pantry", "food_bank"] },
      { key: "accepts", label: "Food you can accept", required: true, kind: "multiselect", options: ["hot", "cold", "frozen", "ambient"] },
      { key: "coldStorage", label: "Refrigerated storage on site", required: true, kind: "boolean" },
      { key: "receivingHours", label: "Receiving hours", required: true, kind: "hours" },
      { key: "contactEmail", label: "Contact email", required: true, kind: "email" }
    ],
    docs: [
      { key: "irs_determination", label: "IRS 501(c)(3) determination letter", why: "The enhanced deduction (IRC \xA7170(e)(3)) only applies to gifts to qualifying charities that use the food to care for people in need. HQ also checks the EIN in the IRS Tax Exempt Organization Search.", required: true, expires: false },
      { key: "food_safety", label: "Food safety permit or food handler certificate", why: "Shows the site can store and serve donated food safely.", required: true, expires: true },
      { key: "recipient_agreement", label: "Food recovery agreement (SB 1383)", why: "The written agreement donors need for SB 1383, and the use-of-property statement for the donor's tax record.", required: true, expires: false, signInApp: true }
    ]
  },
  driver: {
    party: "driver",
    title: "Paid driver",
    summary: "Earn money moving food from restaurants to food programs, sized to your trunk.",
    fields: [
      { key: "fullName", label: "Full name", required: true, kind: "text" },
      { key: "dateOfBirth", label: "Date of birth", required: true, kind: "date", help: "You must be at least 18." },
      { key: "phone", label: "Mobile phone", required: true, kind: "phone" },
      { key: "vehicle", label: "Vehicle (year, make, model)", required: true, kind: "text" },
      { key: "trunkCuFt", label: "Trunk space (cu ft)", required: true, kind: "number" },
      { key: "equipment", label: "Equipment", required: false, kind: "multiselect", options: ["insulated_bags", "cooler", "refrigerated"] }
    ],
    docs: [
      { key: "drivers_license", label: "Driver's license (front)", why: "Confirms you can legally drive.", required: true, expires: true },
      { key: "auto_insurance", label: "Proof of auto insurance", why: "Required for every trip.", required: true, expires: true },
      { key: "background_check", label: "Background check", why: "Run by a screening provider after you consent. We only see the result.", required: true, expires: false, external: true },
      { key: "payout_account", label: "Payout account", why: "Set up with the payments provider. Direkt never sees your bank details.", required: true, expires: false, external: true }
    ]
  },
  volunteer: {
    party: "volunteer",
    title: "Student volunteer driver",
    summary: "Log verified service hours by driving donations for food programs.",
    fields: [
      { key: "fullName", label: "Full name", required: true, kind: "text" },
      { key: "dateOfBirth", label: "Date of birth", required: true, kind: "date", help: "You must be at least 18 to drive." },
      { key: "school", label: "School", required: true, kind: "text" },
      { key: "studentId", label: "Student ID (for your hours log)", required: false, kind: "text" },
      { key: "email", label: "Email", required: true, kind: "email" },
      { key: "trunkCuFt", label: "Trunk space (cu ft)", required: true, kind: "number" },
      { key: "equipment", label: "Equipment", required: false, kind: "multiselect", options: ["insulated_bags", "cooler"] }
    ],
    docs: [
      { key: "drivers_license", label: "Driver's license (front)", why: "Confirms you can legally drive.", required: true, expires: true },
      { key: "auto_insurance", label: "Proof of auto insurance", why: "Required for every trip.", required: true, expires: true },
      { key: "volunteer_waiver", label: "Volunteer liability waiver", why: "Covers you and the food programs while you volunteer.", required: true, expires: false, signInApp: true }
    ]
  },
  carrier: {
    party: "carrier",
    title: "Food rescue or refrigerated carrier",
    summary: "Take larger and refrigerated loads, and get manifests for your drivers.",
    fields: [
      { key: "legalName", label: "Company legal name", required: true, kind: "text" },
      { key: "ein", label: "EIN", required: true, kind: "ein" },
      { key: "contactEmail", label: "Dispatch contact email", required: true, kind: "email" },
      { key: "fleet", label: "Vehicles (count, refrigerated count)", required: true, kind: "text" }
    ],
    docs: [
      { key: "insurance_coi", label: "Certificate of insurance (commercial auto)", why: "Covers your vehicles and drivers on Direkt routes.", required: true, expires: true },
      { key: "carrier_agreement", label: "Carrier services agreement", why: "Terms for routes, manifests and food-safety handling.", required: true, expires: false, signInApp: true },
      { key: "reefer_logs", label: "Sample refrigeration temperature log", why: "Shows cold loads stay at 41\xB0F or below.", required: false, expires: false }
    ]
  }
};
function newApplication(party, id, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const docs = {};
  for (const d of REQUIREMENTS[party].docs) docs[d.key] = { key: d.key, status: "missing" };
  return { id, party, fields: {}, docs, status: "draft", history: [{ at: now2, by: "system", event: "created" }], createdAt: now2 };
}
function validateApplication(app, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const req = REQUIREMENTS[app.party];
  const problems = [];
  for (const f of req.fields) {
    const v = app.fields[f.key];
    const empty = v == null || v === "" || Array.isArray(v) && v.length === 0;
    if (empty) {
      if (f.required) problems.push(`${f.label} is required`);
      continue;
    }
    const err = checkField(f, v, now2);
    if (err) problems.push(`${f.label}: ${err}`);
  }
  for (const d of req.docs) {
    const rec = app.docs[d.key];
    if (!d.required || d.external) continue;
    if (!rec || rec.status === "missing" || !rec.fileRef) problems.push(d.signInApp ? `Sign the ${d.label}` : `Upload your ${d.label}`);
    else if (rec.status === "rejected") problems.push(`${d.label} was rejected: ${rec.note ?? "upload a new one"}`);
    else if (d.expires && !rec.expiresOn) problems.push(`${d.label}: add its expiration date`);
    else if (d.expires && rec.expiresOn <= now2.slice(0, 10)) problems.push(`${d.label} has expired`);
  }
  return problems;
}
function setField(app, key, value) {
  if (!REQUIREMENTS[app.party].fields.some((f) => f.key === key)) throw new Error(`Unknown field ${key}`);
  if (app.status === "approved" || app.status === "rejected") throw new Error("This application is closed; changes go through HQ");
  return { ...app, fields: { ...app.fields, [key]: value } };
}
function attachDocument(app, key, file, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const d = REQUIREMENTS[app.party].docs.find((x) => x.key === key);
  if (!d) throw new Error(`Unknown document ${key}`);
  if (d.external) throw new Error(`${d.label} is completed with an outside provider`);
  if (!/^(https:\/\/\S+|signed:\S+)$/.test(file.fileRef)) throw new Error("fileRef must be a stored https file URL or an in-app signature");
  if (file.expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(file.expiresOn)) throw new Error("expiresOn must be YYYY-MM-DD");
  const status = app.status === "needs_info" ? "needs_info" : app.status;
  return {
    ...app,
    status,
    docs: { ...app.docs, [key]: { key, status: "uploaded", fileRef: file.fileRef, fileName: file.fileName, expiresOn: file.expiresOn } },
    history: [...app.history, { at: now2, by: "applicant", event: d.signInApp ? `signed ${key}` : `uploaded ${key}` }]
  };
}
function setExternalStatus(app, key, status, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const d = REQUIREMENTS[app.party].docs.find((x) => x.key === key);
  if (!d?.external) throw new Error(`${key} isn't handled by an outside provider`);
  return {
    ...app,
    docs: { ...app.docs, [key]: { key, status, reviewedBy: "provider", reviewedAt: now2 } },
    history: [...app.history, { at: now2, by: "system", event: `${key} ${status}` }]
  };
}
function submitApplication(app, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (app.status !== "draft" && app.status !== "needs_info") throw new Error(`Can't submit an application that is ${app.status}`);
  const problems = validateApplication(app, now2);
  if (problems.length) throw Object.assign(new Error("Application isn't complete"), { problems });
  return { ...app, status: "submitted", history: [...app.history, { at: now2, by: "applicant", event: "submitted" }] };
}
function reviewDocument(app, key, decision, reviewer, note, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (app.status !== "submitted" && app.status !== "needs_info") throw new Error("Only submitted applications can be reviewed");
  const rec = app.docs[key];
  if (!rec || rec.status === "missing") throw new Error("Nothing uploaded to review");
  if (decision === "rejected" && !note?.trim()) throw new Error("Say why the document was rejected");
  return {
    ...app,
    docs: { ...app.docs, [key]: { ...rec, status: decision, note: note?.trim(), reviewedBy: reviewer, reviewedAt: now2 } },
    history: [...app.history, { at: now2, by: "hq", event: `${decision} ${key}`, note }]
  };
}
function decideApplication(app, decision, reviewer, note, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (app.status !== "submitted" && app.status !== "needs_info") throw new Error("Only submitted applications can be decided");
  if (decision === "approve") {
    const blockers = approvalBlockers(app, now2);
    if (blockers.length) throw Object.assign(new Error("Can't approve yet"), { problems: blockers });
  }
  if (decision !== "approve" && !note?.trim()) throw new Error("Add a note for the applicant");
  const status = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "needs_info";
  return { ...app, status, history: [...app.history, { at: now2, by: "hq", event: status, note: note?.trim() || `by ${reviewer}` }] };
}
function approvalBlockers(app, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const out = validateApplication(app, now2);
  for (const d of REQUIREMENTS[app.party].docs) {
    if (d.required && app.docs[d.key]?.status !== "verified") out.push(`${d.label} isn't verified`);
  }
  return [...new Set(out)];
}
function isEligible(app, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const reasons = [];
  if (app.status !== "approved") reasons.push(`Application is ${app.status.replace("_", " ")}`);
  for (const d of REQUIREMENTS[app.party].docs) {
    const rec = app.docs[d.key];
    if (d.required && d.expires && rec?.expiresOn && rec.expiresOn <= now2.slice(0, 10)) reasons.push(`${d.label} expired ${rec.expiresOn}`);
  }
  return { eligible: reasons.length === 0, reasons };
}
function eligibleIds(apps, party, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const parties = Array.isArray(party) ? party : [party];
  return new Set(apps.filter((a) => parties.includes(a.party) && isEligible(a, now2).eligible).map((a) => a.linkedRecordId ?? a.id));
}
function expiringSoon(apps, days = 30, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const today = now2.slice(0, 10);
  const limit = new Date(Date.parse(`${today}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
  const out = [];
  for (const a of apps) {
    if (a.status !== "approved") continue;
    for (const d of REQUIREMENTS[a.party].docs) {
      const e = a.docs[d.key]?.expiresOn;
      if (d.expires && e && e > today && e <= limit) out.push({ applicationId: a.id, party: a.party, doc: d.label, expiresOn: e });
    }
  }
  return out.sort((x, y) => x.expiresOn.localeCompare(y.expiresOn));
}
function checkField(f, v, now2) {
  switch (f.kind) {
    case "ein":
      return /^\d{2}-\d{7}$/.test(String(v)) ? null : "use the format 12-3456789";
    case "email":
      return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v)) ? null : "not a valid email";
    case "phone":
      return String(v).replace(/\D/g, "").length >= 10 ? null : "enter a 10-digit phone number";
    case "number":
      return Number.isFinite(Number(v)) && Number(v) >= 0 ? null : "must be a number";
    case "date": {
      const d = String(v);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return "use YYYY-MM-DD";
      if (f.key === "dateOfBirth" && ageOn(d, now2) < 18) return "you must be at least 18 to drive";
      return null;
    }
    case "select":
      return f.options.includes(String(v)) ? null : `choose one of ${f.options.join(", ")}`;
    case "multiselect":
      return Array.isArray(v) && v.every((x) => f.options.includes(String(x))) ? null : "unknown option";
    case "boolean":
      return typeof v === "boolean" ? null : "yes or no";
    case "hours":
      return typeof v === "object" && v !== null && Object.keys(v).length > 0 ? null : "add at least one receiving window";
    default:
      return String(v).trim().length > 1 ? null : "too short";
  }
}
function ageOn(dob, now2) {
  const [y, m, d] = dob.split("-").map(Number);
  const t = new Date(now2);
  let age = t.getUTCFullYear() - y;
  if (t.getUTCMonth() + 1 < m || t.getUTCMonth() + 1 === m && t.getUTCDate() < d) age--;
  return age;
}

// lib/orders.ts
var ARRIVAL_RADIUS_MILES = 0.15;
var MAX_CODE_ATTEMPTS = 5;
var CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function ordersFromOffer(offer, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (offer.status !== "accepted") throw new Error("Create orders only for accepted offers");
  const jobs = [...new Set(offer.route.stops.map((s) => s.jobId))];
  return jobs.map((jobId) => {
    const p = offer.route.stops.find((s) => s.jobId === jobId && s.type === "pickup");
    const d = offer.route.stops.find((s) => s.jobId === jobId && s.type === "dropoff");
    return {
      id: `ord-${offer.id}-${jobId}`,
      orderNumber: `DK-${randomCode(4)}`,
      offerId: offer.id,
      tripId: `trip-${offer.id}`,
      jobId,
      batchId: p.batchId,
      description: p.description,
      lbs: p.lbs,
      temp: p.temp,
      driverId: offer.driverId,
      vehicleLabel: offer.route.vehicleLabel,
      carrier: offer.route.carrier,
      volunteer: offer.volunteer,
      pickup: { siteId: p.siteId, name: p.siteName, address: p.address, lat: p.lat, lng: p.lng, eta: p.serviceStart, window: `${p.window.start}\u2013${p.window.end}` },
      dropoff: { siteId: d.siteId, name: d.siteName, address: d.address, lat: d.lat, lng: d.lng, eta: d.serviceStart, window: `${d.window.start}\u2013${d.window.end}` },
      pickupCode: randomCode(6),
      dropoffPin: randomDigits(4),
      status: "assigned",
      failedAttempts: 0,
      history: [{ at: now2, by: "system", type: "assigned", note: `${offer.route.vehicleLabel} (${offer.route.carrier})` }]
    };
  });
}
function cancelOrders(orders, offerId, reason, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  return orders.map(
    (o) => o.offerId === offerId && !["delivered", "cancelled"].includes(o.status) ? { ...o, status: "cancelled", history: [...o.history, { at: now2, by: "system", type: "cancelled", note: reason }] } : o
  );
}
function markArrived(order, where, gps, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const from = where === "pickup" ? "assigned" : "picked_up";
  const to = where === "pickup" ? "driver_arrived_pickup" : "driver_arrived_dropoff";
  assertStatus(order, [from, to]);
  if (order.status === to) return order;
  const site = where === "pickup" ? order.pickup : order.dropoff;
  if (gps) {
    const miles = haversineMiles(gps, site);
    if (miles > ARRIVAL_RADIUS_MILES) throw new Error(`You're ${miles.toFixed(2)} mi from ${site.name}. Get closer before checking in.`);
  }
  return step(order, to, "driver", `arrived_${where}`, now2, gps ? `GPS ${gps.lat.toFixed(5)},${gps.lng.toFixed(5)}` : void 0);
}
function confirmHandoff(order, enteredCode, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  assertStatus(order, ["driver_arrived_pickup", "assigned"]);
  return checkCode(order, normalize(enteredCode) === order.pickupCode, "handed_off", "restaurant", "handoff", now2, "Pickup code doesn't match this order");
}
function completePickup(trip, order, evidence, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  if (order.status !== "handed_off") throw new Error("The restaurant hasn't confirmed the handoff yet (pickup code)");
  const stop = trip.stops.find((s) => s.jobId === order.jobId && s.type === "pickup");
  if (!stop || trip.id !== order.tripId) throw new Error("This order isn't on this trip");
  const t = confirmStop(trip, stop.seq, evidence, now2);
  const done = t.stops.find((s) => s.seq === stop.seq);
  return { trip: t, order: step(order, "picked_up", "driver", "loaded", now2, `${evidence.actualLbs} lbs${done.flags.length ? `; ${done.flags.join("; ")}` : ""}`) };
}
function completeDropoff(trip, order, pin, evidence, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  assertStatus(order, ["driver_arrived_dropoff", "picked_up"]);
  const checked = checkCode(order, pin.trim() === order.dropoffPin, "delivered", "driver", "delivered", now2, "Delivery PIN doesn't match. Ask the food program's staff for the PIN on their screen");
  const stop = trip.stops.find((s) => s.jobId === order.jobId && s.type === "dropoff");
  if (!stop || trip.id !== order.tripId) throw new Error("This order isn't on this trip");
  const t = confirmStop(trip, stop.seq, evidence, now2);
  return { trip: t, order: checked };
}
function driverView(orders, driverId) {
  return orders.filter((o) => o.driverId === driverId && o.status !== "cancelled").map((o) => ({
    ...strip(o),
    pickupCode: ["assigned", "driver_arrived_pickup"].includes(o.status) ? o.pickupCode : void 0,
    pickupQr: ["assigned", "driver_arrived_pickup"].includes(o.status) ? qrPayload(o) : void 0,
    next: nextStep(o, "driver")
  }));
}
function restaurantView(orders, siteId) {
  return orders.filter((o) => o.pickup.siteId === siteId && o.status !== "cancelled").map((o) => ({ ...strip(o), next: nextStep(o, "restaurant") }));
}
function receiverView(orders, siteId) {
  return orders.filter((o) => o.dropoff.siteId === siteId && o.status !== "cancelled").map((o) => ({
    ...strip(o),
    dropoffPin: o.status === "delivered" ? void 0 : o.dropoffPin,
    next: nextStep(o, "receiver")
  }));
}
function qrPayload(o) {
  return `direkt:pickup:${o.id}:${o.pickupCode}`;
}
function parseQr(payload) {
  const m = /^direkt:pickup:(.+):([A-Z0-9]{6})$/.exec(payload.trim());
  return m ? { orderId: m[1], code: m[2] } : null;
}
function nextStep(o, who) {
  const steps = {
    assigned: { driver: `Head to ${o.pickup.name} (ETA ${o.pickup.eta})`, restaurant: `Driver on the way (ETA ${o.pickup.eta}). Stage ${o.lbs} lbs`, receiver: `Scheduled. Arriving ~${o.dropoff.eta}` },
    driver_arrived_pickup: { driver: `Show code to staff for ${o.orderNumber}`, restaurant: `Driver is here. Enter or scan their code for ${o.orderNumber}`, receiver: "Driver is at the restaurant" },
    handed_off: { driver: "Weigh, check temperature, confirm pickup", restaurant: "Handed off. Driver loading", receiver: "Food handed off to driver" },
    picked_up: { driver: `Drive to ${o.dropoff.name} (ETA ${o.dropoff.eta})`, restaurant: "Picked up", receiver: `On the way. Arriving ~${o.dropoff.eta}` },
    driver_arrived_dropoff: { driver: "Ask staff for the delivery PIN", restaurant: "At the food program", receiver: `Driver is here. Give them PIN for ${o.orderNumber}` },
    delivered: { driver: "Delivered", restaurant: "Delivered. Record updated", receiver: "Received" },
    cancelled: { driver: "Cancelled", restaurant: "Cancelled. Being reassigned", receiver: "Cancelled. Being reassigned" },
    locked: { driver: "Too many wrong codes. Contact support", restaurant: "Locked after wrong codes. Contact support", receiver: "Locked. Contact support" }
  };
  return steps[o.status][who];
}
function checkCode(order, ok, to, by, type, now2, msg) {
  if (ok) return step(order, to, by, type, now2);
  const failedAttempts = order.failedAttempts + 1;
  const locked = failedAttempts >= MAX_CODE_ATTEMPTS;
  const updated = {
    ...order,
    failedAttempts,
    status: locked ? "locked" : order.status,
    history: [...order.history, { at: now2, by, type: locked ? "locked" : "wrong_code" }]
  };
  const err = new Error(locked ? "Too many wrong codes. The order is locked; contact support" : `${msg} (${MAX_CODE_ATTEMPTS - failedAttempts} tries left)`);
  err.order = updated;
  throw err;
}
function step(o, status, by, type, at, note) {
  return { ...o, status, failedAttempts: 0, history: [...o.history, { at, by, type, note }] };
}
function assertStatus(o, allowed) {
  if (o.status === "locked") throw new Error("Order is locked after too many wrong codes; contact support");
  if (o.status === "cancelled") throw new Error("Order was cancelled");
  if (!allowed.includes(o.status)) throw new Error(`Order ${o.orderNumber} is ${o.status.replace(/_/g, " ")}`);
}
function strip(o) {
  const { pickupCode: _p, dropoffPin: _d, failedAttempts: _f, ...rest } = o;
  return rest;
}
function normalize(code) {
  const qr = parseQr(code);
  return (qr ? qr.code : code).toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function randomCode(n) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}
function randomDigits(n) {
  const bytes = crypto.getRandomValues(new Uint32Array(n));
  return [...bytes].map((b) => String(b % 10)).join("");
}

// lib/calendar.ts
var SF_VENUES = {
  oracle_park: { name: "Oracle Park", lat: 37.7786, lng: -122.3893 },
  chase_center: { name: "Chase Center", lat: 37.768, lng: -122.3877 },
  moscone_center: { name: "Moscone Center", lat: 37.7842, lng: -122.4016 },
  golden_gate_park_polo: { name: "Golden Gate Park Polo Field", lat: 37.768, lng: -122.493 },
  civic_center_plaza: { name: "Civic Center Plaza", lat: 37.7793, lng: -122.4193 },
  bill_graham_auditorium: { name: "Bill Graham Civic Auditorium", lat: 37.7783, lng: -122.4177 },
  embarcadero: { name: "The Embarcadero (Ferry Building)", lat: 37.7955, lng: -122.3937 },
  kezar_stadium: { name: "Kezar Stadium", lat: 37.7669, lng: -122.4554 }
};
var LUNAR_NEW_YEAR = {
  2025: "2025-01-29",
  2026: "2026-02-17",
  2027: "2027-02-06",
  2028: "2028-01-26",
  2029: "2029-02-13",
  2030: "2030-02-03"
};
function sfSpecialDays(year) {
  const d = (m, day) => iso(year, m, day);
  const days = [
    { date: d(1, 1), key: "new_years_day", name: "New Year's Day" },
    { date: nthWeekday(year, 1, 1, 3), key: "mlk_day", name: "Martin Luther King Jr. Day" },
    { date: nthWeekday(year, 2, 0, 2), key: "super_bowl", name: "Super Bowl Sunday (second Sunday in February)" },
    { date: d(2, 14), key: "valentines", name: "Valentine's Day" },
    { date: nthWeekday(year, 2, 1, 3), key: "presidents_day", name: "Presidents' Day" },
    { date: d(3, 17), key: "st_patricks", name: "St. Patrick's Day" },
    { date: easter(year), key: "easter", name: "Easter Sunday" },
    { date: nthWeekday(year, 5, 0, 2), key: "mothers_day", name: "Mother's Day" },
    { date: lastWeekday(year, 5, 1), key: "memorial_day", name: "Memorial Day" },
    { date: nthWeekday(year, 6, 0, 3), key: "fathers_day", name: "Father's Day" },
    { date: d(6, 19), key: "juneteenth", name: "Juneteenth" },
    { date: lastWeekday(year, 6, 0), key: "sf_pride", name: "SF Pride Parade (last Sunday in June)" },
    { date: d(7, 4), key: "independence_day", name: "Independence Day" },
    { date: nthWeekday(year, 9, 1, 1), key: "labor_day", name: "Labor Day" },
    { date: nthWeekday(year, 10, 1, 2), key: "indigenous_peoples_day", name: "Indigenous Peoples' Day" },
    { date: d(10, 31), key: "halloween", name: "Halloween" },
    { date: d(11, 11), key: "veterans_day", name: "Veterans Day" },
    { date: addDays(nthWeekday(year, 11, 4, 4), -1), key: "thanksgiving_eve", name: "Day before Thanksgiving" },
    { date: nthWeekday(year, 11, 4, 4), key: "thanksgiving", name: "Thanksgiving" },
    { date: addDays(nthWeekday(year, 11, 4, 4), 1), key: "black_friday", name: "Day after Thanksgiving" },
    { date: d(12, 24), key: "christmas_eve", name: "Christmas Eve" },
    { date: d(12, 25), key: "christmas", name: "Christmas Day" },
    { date: d(12, 31), key: "new_years_eve", name: "New Year's Eve" }
  ];
  if (LUNAR_NEW_YEAR[year]) days.push({ date: LUNAR_NEW_YEAR[year], key: "lunar_new_year", name: "Lunar New Year" });
  return days.sort((a, b) => a.date.localeCompare(b.date));
}
function specialDaysBetween(from, to) {
  const out = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const s of sfSpecialDays(y)) if (s.date >= from && s.date <= to) out.push(s);
  }
  return out;
}
function eventLocation(e) {
  if (e.location) return e.location;
  if (e.venue) return SF_VENUES[e.venue];
  return null;
}
function iso(y, m, d) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function addDays(date, n) {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 864e5;
  return new Date(t).toISOString().slice(0, 10);
}
function weekdayIndex(date) {
  return (/* @__PURE__ */ new Date(`${date}T12:00:00Z`)).getUTCDay();
}
function nthWeekday(y, m, weekday, n) {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const day = 1 + (weekday - first + 7) % 7 + (n - 1) * 7;
  return iso(y, m, day);
}
function lastWeekday(y, m, weekday) {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return iso(y, m, lastDay - (last - weekday + 7) % 7);
}
function easter(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = (h + l - 7 * m + 114) % 31 + 1;
  return iso(y, month, day);
}

// lib/forecast.ts
var TEMPS = ["ambient", "hot", "cold"];
var DEFAULT_PRIORS = {
  thanksgiving_eve: 1.3,
  thanksgiving: 0.7,
  black_friday: 1.1,
  christmas_eve: 1.3,
  christmas: 0.6,
  new_years_eve: 1.4,
  new_years_day: 0.8,
  valentines: 1.2,
  mothers_day: 1.25,
  super_bowl: 1.15,
  lunar_new_year: 1.2,
  sf_pride: 1.2,
  independence_day: 1.1,
  halloween: 1.05,
  "event:sports": 1.3,
  "event:convention": 1.3,
  "event:festival": 1.25,
  "event:concert": 1.2,
  "event:parade": 1.15,
  "event:other": 1.1
};
var PRIOR_WEIGHT = 3;
function eventKeys(m, locationId, date) {
  const at = m.coords.get(locationId);
  if (!at) return [];
  const out = [];
  for (const e of m.ctx.events ?? []) {
    if (e.date !== date) continue;
    const where = eventLocation(e);
    if (!where) continue;
    const r = e.radiusMiles ?? 1;
    const d = haversineMiles(at, where);
    if (d > r) continue;
    out.push({ key: `event:${e.type}`, name: `${e.name} (${d.toFixed(1)} mi away)`, weight: 1 - d / r * 0.5 });
  }
  return out;
}
function dayKeys(m, locationId, date) {
  return [
    ...(m.special.get(date) ?? []).map((s) => ({ key: s.key, name: s.name, weight: 1 })),
    ...eventKeys(m, locationId, date)
  ];
}
function buildModel2(ctx, horizonFrom, horizonTo) {
  const byLoc = /* @__PURE__ */ new Map();
  for (const a of ctx.history) {
    const list = byLoc.get(a.locationId) ?? [];
    list.push(a);
    byLoc.set(a.locationId, list);
  }
  for (const list of byLoc.values()) list.sort((x, y) => x.date.localeCompare(y.date));
  const from = ctx.history.reduce((min, a) => a.date < min ? a.date : min, horizonFrom);
  const special = /* @__PURE__ */ new Map();
  for (const s of specialDaysBetween(from, horizonTo)) special.set(s.date, [...special.get(s.date) ?? [], s]);
  const coords = /* @__PURE__ */ new Map();
  for (const l of ctx.locations) if (l.lat != null && l.lng != null) coords.set(l.id, { lat: l.lat, lng: l.lng });
  const m = { ctx, priors: { ...DEFAULT_PRIORS, ...ctx.priors ?? {} }, byLoc, coords, special, effects: /* @__PURE__ */ new Map(), sigma: 0.35 };
  const resid = [];
  for (const [loc, list] of byLoc) {
    for (const a of list) {
      const total = sum(a.lbs);
      if (total <= 0) continue;
      const b = baseline(m, loc, a.date);
      const base = b ? sum(b.amount) : 0;
      if (!b || base <= 0) continue;
      const keys = dayKeys(m, loc, a.date);
      const lr = Math.log(total / base);
      if (keys.length === 0) {
        resid.push(lr);
        continue;
      }
      for (const k of keys) {
        const e = m.effects.get(k.key) ?? { pooled: { sumLogRatio: 0, n: 0 }, byLoc: /* @__PURE__ */ new Map() };
        e.pooled.sumLogRatio += lr / keys.length;
        e.pooled.n += 1;
        const l = e.byLoc.get(loc) ?? { sumLogRatio: 0, n: 0 };
        l.sumLogRatio += lr / keys.length;
        l.n += 1;
        e.byLoc.set(loc, l);
        m.effects.set(k.key, e);
      }
    }
  }
  if (resid.length >= 5) {
    const mean = resid.reduce((a, b) => a + b, 0) / resid.length;
    m.sigma = Math.min(1.2, Math.max(0.1, Math.sqrt(resid.reduce((a, b) => a + (b - mean) ** 2, 0) / (resid.length - 1))));
  }
  return m;
}
function effectMultiplier(m, key, loc) {
  const priorLog = Math.log(m.priors[key] ?? 1);
  const e = m.effects.get(key);
  if (!e || e.pooled.n === 0) return { mult: Math.exp(priorLog), n: 0, source: "prior" };
  const pooledLog = (priorLog * PRIOR_WEIGHT + e.pooled.sumLogRatio) / (PRIOR_WEIGHT + e.pooled.n);
  const l = e.byLoc.get(loc);
  const locLog = l ? (pooledLog * PRIOR_WEIGHT + l.sumLogRatio) / (PRIOR_WEIGHT + l.n) : pooledLog;
  return { mult: Math.exp(locLog), n: e.pooled.n, source: "learned" };
}
function baseline(m, loc, date) {
  const list = (m.byLoc.get(loc) ?? []).filter((a) => a.date < date && dayKeys(m, loc, a.date).length === 0);
  if (list.length === 0) return null;
  const anchor = list[list.length - 1].date < date ? addDays(list[list.length - 1].date, 1) : date;
  const wd = weekdayIndex(date);
  const lookback = addDays(anchor, -7 * (m.ctx.lookbackWeeks ?? 8));
  const recent = list.filter((a) => a.date >= addDays(anchor, -7 * 12));
  const same = list.filter((a) => weekdayIndex(a.date) === wd && a.date >= lookback).reverse();
  const pool = same.length >= 3 ? same : [...recent].reverse();
  if (pool.length === 0) return null;
  const pAll = recent.length ? recent.filter((a) => sum(a.lbs) > 0).length / recent.length : 0;
  let w1 = 0;
  let wsum = 0;
  const lbs = zero();
  const usd = zero();
  let wPos = 0;
  pool.forEach((a, i) => {
    const w = 0.85 ** i;
    wsum += w;
    if (sum(a.lbs) <= 0) return;
    w1 += w;
    wPos += w;
    for (const t of TEMPS) {
      lbs[t] += w * a.lbs[t];
      usd[t] += w * a.deductionUsd[t];
    }
  });
  const p = (w1 + 2 * pAll) / (wsum + 2);
  if (wPos === 0) {
    recent.filter((a) => sum(a.lbs) > 0).forEach((a) => {
      wPos += 1;
      for (const t of TEMPS) {
        lbs[t] += a.lbs[t];
        usd[t] += a.deductionUsd[t];
      }
    });
  }
  const amount = zero();
  const usdPerLb = zero();
  for (const t of TEMPS) {
    usdPerLb[t] = lbs[t] > 0 ? usd[t] / lbs[t] : 0;
    amount[t] = wPos > 0 ? lbs[t] / wPos : 0;
  }
  return { p: wPos > 0 ? p : 0, amount, usdPerLb, days: pool.length };
}
var Z90 = 1.2816;
function forecastLocation(ctx, locationId, date, model) {
  const m = model ?? buildModel2(ctx, date, date);
  const b = baseline(m, locationId, date);
  const empty = { p10: 0, p50: 0, p90: 0 };
  const none = { mean: 0, sd: 0 };
  if (!b) {
    return {
      locationId,
      date,
      status: "insufficient_history",
      donateProbability: 0,
      lbs: { ambient: empty, hot: empty, cold: empty },
      totalLbs: empty,
      deductionUsd: empty,
      expected: { lbs: { ambient: none, hot: none, cold: none }, totalLbs: none, deductionUsd: none },
      factors: [],
      historyDays: 0
    };
  }
  const factors = dayKeys(m, locationId, date).map((k) => {
    const e = effectMultiplier(m, k.key, locationId);
    const mult2 = 1 + (e.mult - 1) * k.weight;
    return { key: k.key, name: k.name, multiplier: round3(mult2), basis: e.source, observations: e.n };
  });
  const mult = factors.reduce((a, f) => a * f.multiplier, 1);
  const sigma = Math.sqrt(m.sigma ** 2 + factors.filter((f) => f.basis === "prior").length * 0.2 ** 2);
  const amt = TEMPS.reduce((a, t) => a + b.amount[t] * mult, 0);
  const usdAmt = TEMPS.reduce((a, t) => a + b.amount[t] * mult * b.usdPerLb[t], 0);
  const p = b.p;
  const q = (x) => mixtureQuantile(x, p, amt, sigma);
  const tot = { p10: round13(q(0.1)), p50: round13(q(0.5)), p90: round13(q(0.9)) };
  const scale = (r, k, round) => ({ p10: round(r.p10 * k), p50: round(r.p50 * k), p90: round(r.p90 * k) });
  const lbs = {};
  const lbsM = {};
  const totM = mixtureMoments(p, amt, sigma);
  for (const t of TEMPS) {
    const share = amt > 0 ? b.amount[t] * mult / amt : 0;
    lbs[t] = scale(tot, share, round13);
    lbsM[t] = { mean: round13(totM.mean * share), sd: round13(totM.sd * share) };
  }
  const usdK = amt > 0 ? usdAmt / amt : 0;
  return {
    locationId,
    date,
    status: "ok",
    donateProbability: round3(p),
    lbs,
    totalLbs: tot,
    deductionUsd: scale(tot, usdK, cents),
    expected: {
      lbs: lbsM,
      totalLbs: { mean: round13(totM.mean), sd: round13(totM.sd) },
      deductionUsd: { mean: cents(totM.mean * usdK), sd: cents(totM.sd * usdK) }
    },
    factors,
    historyDays: b.days
  };
}
function aggregate(forecasts, pick = (f) => f.expected.deductionUsd) {
  const ok = forecasts.filter((f) => f.status === "ok");
  let mean = 0;
  let nightVar = 0;
  const byLoc = /* @__PURE__ */ new Map();
  for (const f of ok) {
    const m = pick(f);
    mean += m.mean;
    nightVar += m.sd ** 2;
    const cv = m.mean > 0 ? m.sd / m.mean : 0;
    const rel = cv / Math.sqrt(Math.max(1, f.historyDays));
    const key = `${f.locationId}|${weekdayIndex(f.date)}`;
    const l = byLoc.get(key) ?? { mean: 0, relErr: 0 };
    l.mean += m.mean;
    l.relErr = Math.max(l.relErr, rel);
    byLoc.set(key, l);
  }
  let levelVar = 0;
  for (const l of byLoc.values()) levelVar += (l.mean * l.relErr) ** 2;
  const sd = Math.sqrt(nightVar + levelVar);
  return { p10: cents(Math.max(0, mean - Z90 * sd)), p50: cents(mean), p90: cents(mean + Z90 * sd), mean: cents(mean), sd: cents(sd) };
}
function mixtureMoments(p, mean, sigma) {
  const m2 = mean * mean * Math.exp(sigma * sigma);
  const mu = p * mean;
  return { mean: mu, sd: Math.sqrt(Math.max(0, p * m2 - mu * mu)) };
}
function mixtureQuantile(q, p, mean, sigma) {
  if (p <= 0 || mean <= 0 || q <= 1 - p) return 0;
  const qq = (q - (1 - p)) / p;
  return Math.exp(Math.log(mean) - sigma * sigma / 2 + sigma * normInv(qq));
}
function normInv(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < pl) {
    const q2 = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q2 + c[1]) * q2 + c[2]) * q2 + c[3]) * q2 + c[4]) * q2 + c[5]) / ((((d[0] * q2 + d[1]) * q2 + d[2]) * q2 + d[3]) * q2 + 1);
  }
  if (p > 1 - pl) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function forecastRange(ctx, locationIds, dates) {
  const first = dates.reduce((a, d) => d < a ? d : a, dates[0]);
  const last = dates.reduce((a, d) => d > a ? d : a, dates[0]);
  const m = buildModel2(ctx, first, last);
  return dates.flatMap((d) => locationIds.map((id) => forecastLocation(ctx, id, d, m)));
}
function upcomingSpikes(ctx, locationIds, from, days = 60, minMultiplier = 1.1) {
  const to = addDays(from, days);
  const m = buildModel2(ctx, from, to);
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const id of locationIds) {
      const keys = dayKeys(m, id, d);
      if (!keys.length) continue;
      const factors = keys.map((k) => {
        const e = effectMultiplier(m, k.key, id);
        return { key: k.key, name: k.name, multiplier: round3(1 + (e.mult - 1) * k.weight), basis: e.source, observations: e.n };
      });
      const mult = factors.reduce((a, f) => a * f.multiplier, 1);
      if (mult >= minMultiplier) out.push({ date: d, locationId: id, factors, multiplier: round3(mult) });
    }
  }
  return out;
}
var DEFAULT_CAPACITY = { driverLoadLbs: 150, coolerLbsPerDriver: 50, hotBagLbsPerDriver: 40, reeferVanLbs: 1500, maxCoolerDrivers: 4 };
function capacityPlan(forecasts, opts = {}) {
  const a = opts.assumptions ?? DEFAULT_CAPACITY;
  const byDate = /* @__PURE__ */ new Map();
  for (const f of forecasts) if (f.status === "ok") byDate.set(f.date, [...byDate.get(f.date) ?? [], f]);
  return [...byDate].sort(([x], [y]) => x.localeCompare(y)).map(([date, fs]) => {
    const lbs = {};
    for (const t of TEMPS) {
      const r = aggregate(fs, (f) => f.expected.lbs[t]);
      lbs[t] = { p10: round13(r.p10), p50: round13(r.p50), p90: round13(r.p90) };
    }
    const coldInCoolers = lbs.cold.p90 <= a.coolerLbsPerDriver * a.maxCoolerDrivers;
    const coolerDrivers = coldInCoolers ? Math.ceil(lbs.cold.p90 / a.coolerLbsPerDriver) : 0;
    const reeferVans = coldInCoolers ? 0 : Math.ceil(lbs.cold.p90 / a.reeferVanLbs);
    const hotBagDrivers = Math.ceil(lbs.hot.p90 / a.hotBagLbsPerDriver);
    const carLbs = lbs.ambient.p90 + lbs.hot.p90 + (coldInCoolers ? lbs.cold.p90 : 0);
    const drivers = Math.max(coolerDrivers + hotBagDrivers, Math.ceil(carLbs / a.driverLoadLbs));
    const expected = aggregate(fs).mean;
    const totalP50 = lbs.ambient.p50 + lbs.hot.p50 + lbs.cold.p50;
    const booked = opts.booked?.[date];
    let atRisk = 0;
    if (booked) {
      const capacity = booked.drivers * a.driverLoadLbs + booked.reeferVans * a.reeferVanLbs;
      const shortfall = Math.max(0, totalP50 - capacity);
      atRisk = totalP50 > 0 ? cents(expected * shortfall / totalP50) : 0;
    }
    return { date, lbs, recommend: { drivers, coolerDrivers, hotBagDrivers, reeferVans }, booked, deductionAtRiskUsd: atRisk, expectedDeductionUsd: expected };
  });
}
function annualOutlook(profile, restOfYear) {
  const ok = restOfYear.filter((f) => f.status === "ok");
  const { p10, p50, p90 } = aggregate(ok);
  const r = { p10, p50, p90 };
  const total = cents(profile.ytdDeductions + r.p50);
  const cap = applyEntityCap(total, profile.taxableIncome, { year: profile.taxYear, entityType: profile.entityType, carryforwards: profile.carryforwards });
  const headroom = cents(Math.max(0, cap.limit - cap.allowed));
  const notes = [];
  if (cap.carryforward > 0) {
    notes.push(`Projected donations exceed this year's 15% limit by $${cap.carryforward.toLocaleString()}. The excess carries forward up to 5 years.`);
  } else {
    notes.push(`About $${headroom.toLocaleString()} of room left under the 15% limit this year.`);
  }
  const missing = restOfYear.length - ok.length;
  if (missing > 0) notes.push(`${missing} restaurant-nights have too little history to forecast and are left out of the projection.`);
  return {
    ytdDeductions: profile.ytdDeductions,
    projectedRemaining: r,
    projectedTotal: total,
    cap,
    capHeadroom: headroom,
    projectedTaxSavings: estimatedTaxSavings(cap.allowed, profile.marginalRate),
    notes
  };
}
function preventionHints(history, minLbs = 40, minWeeks = 4) {
  const names = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const groups = /* @__PURE__ */ new Map();
  for (const a of history) {
    const k = `${a.locationId}|${weekdayIndex(a.date)}`;
    groups.set(k, [...groups.get(k) ?? [], sum(a.lbs)]);
  }
  const out = [];
  for (const [k, v] of groups) {
    if (v.length < minWeeks) continue;
    const s = [...v].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)];
    if (med < minLbs) continue;
    const [locationId, wd] = k.split("|");
    out.push({
      locationId,
      weekday: names[Number(wd)],
      medianLbs: round13(med),
      weeks: v.length,
      message: `${names[Number(wd)]}: a median of ${round13(med)} lbs left over across ${v.length} weeks. Consider prepping less; food not made saves more than its donation deduction.`
    });
  }
  return out.sort((a, b) => b.medianLbs - a.medianLbs);
}
function zero() {
  return { ambient: 0, hot: 0, cold: 0 };
}
function sum(r) {
  return r.ambient + r.hot + r.cold;
}
var round13 = (x) => Math.round(x * 10) / 10;
var round3 = (x) => Math.round(x * 1e3) / 1e3;

// lib/volunteer.ts
var MAX_SIGNATURE_BYTES = 5e5;
var MAX_SHIFT_HOURS = 12;
function volunteerLogFromTrip(trip, driver, now2 = (/* @__PURE__ */ new Date()).toISOString(), timeZone = "America/Los_Angeles") {
  if (!trip.volunteer || driver.kind !== "volunteer") throw new Error("Only volunteer trips earn service hours");
  if (trip.driverId !== driver.id) throw new Error("Trip belongs to a different driver");
  if (trip.status !== "completed") throw new Error("Finish every stop before logging hours");
  const receiverOf = /* @__PURE__ */ new Map();
  for (const s of trip.stops) if (s.type === "dropoff") receiverOf.set(s.jobId, { id: s.siteId, name: s.siteName, address: s.address });
  const byReceiver = /* @__PURE__ */ new Map();
  let cursor = Date.parse(trip.startedAt);
  for (const s of trip.stops) {
    const done = Date.parse(s.completedAt);
    const rcv = receiverOf.get(s.jobId);
    const e = byReceiver.get(rcv.id) ?? {
      id: `${trip.id}:${rcv.id}`,
      receiverSiteId: rcv.id,
      receiverName: rcv.name,
      receiverAddress: rcv.address,
      start: new Date(cursor).toISOString(),
      end: s.completedAt,
      hours: 0,
      batches: [],
      lbsDelivered: 0
    };
    e.hours += Math.max(0, done - cursor) / 36e5;
    e.end = s.completedAt;
    if (s.type === "pickup") {
      e.batches.push({ batchId: s.batchId, description: s.description, lbs: s.actualLbs ?? s.lbs, donorName: s.siteName });
      e.lbsDelivered += s.actualLbs ?? s.lbs;
    }
    byReceiver.set(rcv.id, e);
    cursor = Math.max(cursor, done);
  }
  const entries = [...byReceiver.values()].map((e) => ({ ...e, hours: round24(e.hours), lbsDelivered: round14(e.lbsDelivered) }));
  const total = round24(entries.reduce((a, e) => a + e.hours, 0));
  if (total > MAX_SHIFT_HOURS) throw new Error(`A ${total}-hour shift is longer than ${MAX_SHIFT_HOURS} hours; check the stop times`);
  return {
    id: `vlog-${trip.id}`,
    tripId: trip.id,
    driverId: driver.id,
    volunteerName: driver.name,
    school: driver.volunteer?.school,
    studentId: driver.volunteer?.studentId,
    shiftDate: localDate(trip.startedAt, timeZone),
    entries,
    signOffs: [],
    status: "pending_signoff",
    totalHours: total,
    signedHours: 0,
    createdAt: now2
  };
}
async function signOff(log, receiverSiteId, sig, now2 = (/* @__PURE__ */ new Date()).toISOString()) {
  const entries = log.entries.filter((e) => e.receiverSiteId === receiverSiteId);
  if (!entries.length) throw new Error("This program has no hours in this log");
  if (log.signOffs.some((s) => s.receiverSiteId === receiverSiteId)) throw new Error("Already signed by this program");
  if (!sig.signerName?.trim()) throw new Error("Signer name is required");
  validateSignatureImage(sig.image);
  const hours = round24(entries.reduce((a, e) => a + e.hours, 0));
  const so = {
    receiverSiteId,
    entryIds: entries.map((e) => e.id),
    hours,
    signerName: sig.signerName.trim(),
    signerTitle: sig.signerTitle?.trim() || void 0,
    signatureImage: sig.image,
    signedAt: now2,
    fingerprint: await fingerprint(log, entries, sig.signerName.trim(), now2)
  };
  const signOffs = [...log.signOffs, so];
  const signedHours = round24(signOffs.reduce((a, s) => a + s.hours, 0));
  const programs = new Set(log.entries.map((e) => e.receiverSiteId));
  return {
    ...log,
    signOffs,
    signedHours,
    status: signOffs.length === programs.size ? "signed" : "partially_signed"
  };
}
async function verifyLog(log) {
  const problems = [];
  for (const so of log.signOffs) {
    const entries = log.entries.filter((e) => so.entryIds.includes(e.id));
    if (entries.length !== so.entryIds.length) problems.push(`${so.receiverSiteId}: signed entries are missing`);
    const fp = await fingerprint(log, entries, so.signerName, so.signedAt);
    if (fp !== so.fingerprint) problems.push(`${so.receiverSiteId}: hours or details changed after ${so.signerName} signed`);
  }
  return { valid: problems.length === 0, problems };
}
function volunteerHoursSummary(logs, driverId) {
  const mine = logs.filter((l) => l.driverId === driverId);
  return {
    shifts: mine.length,
    totalHours: round24(mine.reduce((a, l) => a + l.totalHours, 0)),
    verifiedHours: round24(mine.reduce((a, l) => a + l.signedHours, 0)),
    pendingHours: round24(mine.reduce((a, l) => a + (l.totalHours - l.signedHours), 0)),
    lbsDelivered: round14(mine.reduce((a, l) => a + l.entries.reduce((x, e) => x + e.lbsDelivered, 0), 0))
  };
}
function volunteerLogFileName(log, ext) {
  const name = log.volunteerName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "volunteer";
  return `direkt-volunteer-hours-${name}-${log.shiftDate}.${ext}`;
}
function volunteerLogCsv(log) {
  const rows = [["shift_date", "volunteer", "school", "student_id", "program", "program_address", "start", "end", "hours", "lbs_delivered", "batches", "status", "signed_by", "signed_at", "verification_code"]];
  for (const e of log.entries) {
    const so = log.signOffs.find((s) => s.entryIds.includes(e.id));
    rows.push([
      log.shiftDate,
      log.volunteerName,
      log.school ?? "",
      log.studentId ?? "",
      e.receiverName,
      e.receiverAddress,
      e.start,
      e.end,
      e.hours.toFixed(2),
      String(e.lbsDelivered),
      e.batches.map((b) => b.batchId).join(" "),
      so ? "signed" : "pending",
      so ? `${so.signerName}${so.signerTitle ? `, ${so.signerTitle}` : ""}` : "",
      so?.signedAt ?? "",
      so ? so.fingerprint.slice(0, 16) : ""
    ]);
  }
  return rows.map((r) => r.map(csvCell2).join(",")).join("\n") + "\n";
}
function volunteerLogHtml(log) {
  const fmtTime = (iso2) => new Date(iso2).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
  const pending = log.status !== "signed";
  const blocks = log.entries.map((e) => {
    const so = log.signOffs.find((s) => s.entryIds.includes(e.id));
    const batches = e.batches.map((b) => `<li>${esc(b.description)} (${b.lbs} lbs from ${esc(b.donorName)}, batch ${esc(b.batchId)})</li>`).join("");
    const sign = so ? `<div class="sig"><img src="${esc(so.signatureImage)}" alt="Signature of ${esc(so.signerName)}"><div><b>${esc(so.signerName)}</b>${so.signerTitle ? `, ${esc(so.signerTitle)}` : ""}<br>Signed ${esc(new Date(so.signedAt).toLocaleString("en-US", { timeZone: "America/Los_Angeles" }))}<br><span class="code">Verification code ${esc(so.fingerprint.slice(0, 16))}</span></div></div>` : `<div class="pending">Awaiting sign-off from ${esc(e.receiverName)}</div>`;
    return `<section><h2>${esc(e.receiverName)}</h2><p class="addr">${esc(e.receiverAddress)}</p>
<table><tr><th>Time</th><td>${fmtTime(e.start)} to ${fmtTime(e.end)}</td></tr><tr><th>Hours</th><td>${e.hours.toFixed(2)}</td></tr><tr><th>Food delivered</th><td>${e.lbsDelivered} lbs</td></tr></table>
<ul>${batches}</ul>${sign}</section>`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Volunteer Hours Log</title>
<style>
:root{--ink:#111;--muted:#555;--line:#ddd;--warn:#9a3412;--bg:#fff}
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:var(--bg);max-width:760px;margin:24px auto;padding:0 16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0}.addr,.meta{color:var(--muted);margin:2px 0 8px}
section{border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:14px 0;break-inside:avoid}
table{border-collapse:collapse}th{text-align:left;color:var(--muted);font-weight:500;padding:2px 16px 2px 0}td{padding:2px 0}
.sig{display:flex;gap:14px;align-items:center;margin-top:10px;border-top:1px dashed var(--line);padding-top:10px}
.sig img{max-height:64px;max-width:220px;border-bottom:1px solid var(--ink)}.code{font:12px ui-monospace,monospace;color:var(--muted)}
.pending{margin-top:10px;color:var(--warn);font-weight:600}.total{font-size:16px;font-weight:600}
.banner{background:#fff7ed;border:1px solid #fdba74;color:var(--warn);padding:8px 12px;border-radius:6px}
@media print{.noprint{display:none}body{margin:0}}
</style></head><body>
<h1>Volunteer Hours Log</h1>
<p class="meta">${esc(log.volunteerName)}${log.school ? ` \xB7 ${esc(log.school)}` : ""}${log.studentId ? ` \xB7 ID ${esc(log.studentId)}` : ""} \xB7 Shift ${esc(log.shiftDate)} \xB7 Food recovery driving, San Francisco</p>
${pending ? `<p class="banner">Not fully verified: ${(log.totalHours - log.signedHours).toFixed(2)} of ${log.totalHours.toFixed(2)} hours still need a food program's signature.</p>` : ""}
<p class="total">Verified hours: ${log.signedHours.toFixed(2)} of ${log.totalHours.toFixed(2)}</p>
${blocks}
<p class="meta">Log ${esc(log.id)} \xB7 trip ${esc(log.tripId)} \xB7 generated ${esc((/* @__PURE__ */ new Date()).toISOString())}. Each verification code is a fingerprint of the hours a program signed; changing them afterwards breaks the code.</p>
<p class="noprint"><button onclick="print()">Print or save as PDF</button></p>
</body></html>`;
}
function validateSignatureImage(img) {
  if (/^https:\/\/\S+$/i.test(img)) return;
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(img ?? "");
  if (!m) throw new Error("Signature must be a PNG/JPEG upload (data URL) or an https link to the stored file");
  const bytes = Math.floor(m[2].length * 3 / 4);
  if (bytes > MAX_SIGNATURE_BYTES) throw new Error("Signature image is too large (max 500 KB)");
}
async function fingerprint(log, entries, signer, signedAt) {
  const canonical = JSON.stringify({
    log: log.id,
    trip: log.tripId,
    driver: log.driverId,
    volunteer: log.volunteerName,
    studentId: log.studentId ?? null,
    shiftDate: log.shiftDate,
    entries: entries.map((e) => [e.id, e.receiverSiteId, e.start, e.end, e.hours, e.lbsDelivered, e.batches.map((b) => [b.batchId, b.lbs])]),
    signer,
    signedAt
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function localDate(iso2, timeZone) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso2));
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function csvCell2(v) {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
var round14 = (x) => Math.round(x * 10) / 10;
var round24 = (x) => Math.round(x * 100) / 100;

// lib/records.ts
var PROOF_EVENTS = {
  arrived_pickup: "Driver checked in at the restaurant",
  handoff: "Restaurant verified the driver's pickup code and released the food",
  loaded: "Driver confirmed loading",
  arrived_dropoff: "Driver checked in at the receiver",
  delivered: "Receiver's delivery PIN verified: food received"
};
function transferProof(order) {
  const events = order.history.filter((e) => e.type in PROOF_EVENTS).map((e) => ({ type: e.type, label: PROOF_EVENTS[e.type], at: e.at, by: e.by, ...e.note ? { note: e.note } : {} }));
  const has = (t) => events.some((e) => e.type === t);
  return { orderNumber: order.orderNumber, complete: has("handoff") && has("delivered") && order.status === "delivered", events };
}
var DONEE_STATEMENT = [
  "Received the food described on this record on the date shown.",
  "No goods or services were provided in return for this contribution.",
  "The donee is an organization described in IRC \xA7501(c)(3) and is not a private foundation (other than an operating foundation).",
  "The food will be used in compliance with IRC \xA7170(e)(3): only for purposes related to the donee's exempt purpose, solely for the care of the ill, the needy or infants, and it will not be transferred in exchange for money, other property or services.",
  "The donee will keep adequate books and records and make them available to the Internal Revenue Service on request."
];
var DONOR_CERTIFICATION = [
  "The food was apparently wholesome food when donated.",
  "The food complied with the Federal Food, Drug, and Cosmetic Act on the date of the contribution and for the 180 days before it."
];
var FMV_METHOD = "Menu price charged for the same item at or near the date of contribution (POS)";
var FMV_METHOD_GROCERY = "Shelf price charged for the same item at or near the date of contribution (POS)";
function buildDonationRecord(d, ctx) {
  const order = d.order ?? (d.batchId ? ctx.orders?.find((o) => o.batchId === d.batchId) : void 0);
  const loc = ctx.locations.find((l) => l.id === d.locationId);
  const rcv = ctx.receivers.find((r) => r.id === d.receiverId);
  if (!loc) throw new Error(`Donation ${d.id}: unknown location ${d.locationId}`);
  if (!rcv) throw new Error(`Donation ${d.id}: unknown receiver ${d.receiverId}`);
  const lines = d.items.map((it) => {
    const l = lineDeduction({ name: it.name, quantity: it.quantity, unitBasis: it.unitBasis, unitFmv: it.unitFmv }, { safeHarbor: d.safeHarbor });
    return {
      ...l,
      sku: it.sku,
      category: it.category,
      categoryLabel: CATEGORIES[it.category].label,
      unit: it.unit,
      pounds: it.pounds,
      fmv: cents(it.unitFmv * it.quantity)
    };
  });
  const sum2 = (f) => cents(lines.reduce((s, l) => s + f(l), 0));
  return {
    id: d.id,
    demo: ctx.demo,
    date: d.date,
    donor: { legalName: ctx.donor.legalName, ein: ctx.donor.ein, entityType: ctx.donor.entityType, location: { id: loc.id, name: loc.name, address: loc.address } },
    receiver: rcv,
    pickedUpAt: d.pickedUpAt,
    deliveredAt: d.deliveredAt,
    lines,
    totals: {
      pounds: Math.round(lines.reduce((s, l) => s + l.pounds, 0) * 10) / 10,
      fmv: sum2((l) => l.fmv),
      basis: sum2((l) => l.cogsAdjustment),
      deduction: sum2((l) => l.deduction),
      excessOverBasis: sum2((l) => l.excessOverBasis)
    },
    basisMethod: d.safeHarbor ? "safe_harbor" : "actual",
    fmvMethod: ctx.donor.channel === "grocery" ? FMV_METHOD_GROCERY : FMV_METHOD,
    howAcquired: ctx.donor.channel === "grocery" ? HOW_ACQUIRED_GROCERY : HOW_ACQUIRED,
    foodTypes: [...new Set(lines.map((l) => l.categoryLabel))],
    temperatures: { pickupF: d.pickupTempF, dropoffF: d.dropoffTempF },
    acknowledgment: { receivedBy: d.receivedBy, acknowledgedAt: d.acknowledgedAt, statement: DONEE_STATEMENT },
    donorCertification: DONOR_CERTIFICATION,
    proof: order ? transferProof(order) : null,
    disclaimer: DEDUCTION_DISCLAIMER
  };
}
function buildAllRecords(history, ctx) {
  return history.donations.map((d) => buildDonationRecord(d, { ...ctx, receivers: history.receivers, demo: history.demo }));
}
function sb1383Monthly(records) {
  const rows = /* @__PURE__ */ new Map();
  for (const r of records) {
    const month = r.date.slice(0, 7);
    const key = `${month}|${r.donor.location.id}|${r.receiver.id}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        month,
        locationName: r.donor.location.name,
        receiverName: r.receiver.name,
        receiverKind: r.receiver.kind,
        receiverAddress: r.receiver.address,
        receiverContact: r.receiver.contact ?? null,
        agreementOnFile: r.receiver.agreementOnFile ?? null,
        pounds: 0,
        collections: 0,
        frequency: "",
        foodTypes: [],
        types: /* @__PURE__ */ new Set()
      };
      rows.set(key, row);
    }
    row.pounds += r.totals.pounds;
    row.collections += 1;
    for (const t of r.foodTypes) row.types.add(t);
  }
  return [...rows.values()].map(({ types, ...row }) => {
    const weeks = daysInMonth(row.month) / 7;
    return {
      ...row,
      pounds: Math.round(row.pounds * 10) / 10,
      frequency: `${row.collections} collection${row.collections === 1 ? "" : "s"} (\u2248${Math.round(row.collections / weeks * 10) / 10}/week)`,
      foodTypes: [...types].sort()
    };
  }).sort((a, b) => a.month.localeCompare(b.month) || a.locationName.localeCompare(b.locationName) || a.receiverName.localeCompare(b.receiverName));
}
function daysInMonth(ym) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function cfoProjection(records, history, donor, locations) {
  const days = Math.round((Date.parse(history.period.to) - Date.parse(history.period.from)) / 864e5) + 1;
  const scale = 365 / days;
  const per = locations.map((l) => {
    const mine = records.filter((r) => r.donor.location.id === l.id);
    const periodDeduction = cents(mine.reduce((s, r) => s + r.totals.deduction, 0));
    const periodBasis = mine.reduce((s, r) => s + r.totals.basis, 0);
    const pounds = mine.reduce((s, r) => s + r.totals.pounds, 0);
    return {
      locationId: l.id,
      name: l.name,
      donations: mine.length,
      pounds: Math.round(pounds),
      periodDeduction,
      annualDeduction: cents(periodDeduction * scale),
      annualBasis: cents(periodBasis * scale),
      annualPounds: Math.round(pounds * scale)
    };
  });
  const annualDeduction = cents(per.reduce((s, l) => s + l.annualDeduction, 0));
  const cap = applyEntityCap(annualDeduction, donor.taxableIncome, { year: donor.taxYear, entityType: donor.entityType, carryforwards: donor.carryforwards });
  const isC = donor.entityType === "c_corp";
  const federalRate = donor.federalRate ?? (isC ? 0.21 : donor.marginalRate);
  const californiaRate = isC ? donor.californiaRate ?? 0.0884 : 0;
  const californiaDeduction = isC ? Math.min(per.reduce((s, l) => s + l.annualBasis, 0), donor.taxableIncome * 0.1) : 0;
  const federal = estimatedTaxSavings(cap.allowed, federalRate);
  const california = cents(californiaDeduction * californiaRate);
  return {
    period: { ...history.period, days },
    locations: per.sort((a, b) => b.annualDeduction - a.annualDeduction),
    annualDeduction,
    annualPounds: per.reduce((s, l) => s + l.annualPounds, 0),
    cap,
    savings: { federal, california, total: cents(federal + california), federalRate, californiaRate, californiaDeduction: cents(californiaDeduction) },
    demo: history.demo
  };
}
function toCsv(header, rows) {
  const cell = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
function sb1383Csv(rows) {
  return toCsv(
    ["month", "location", "food_recovery_organization", "organization_type", "address", "contact", "written_agreement_on_file", "pounds_recovered", "collections", "frequency", "food_types"],
    rows.map((r) => [r.month, r.locationName, r.receiverName, r.receiverKind, r.receiverAddress, r.receiverContact ?? "", r.agreementOnFile == null ? "not recorded" : r.agreementOnFile ? "yes" : "NO", r.pounds, r.collections, r.frequency, r.foodTypes.join("; ")])
  );
}
var money = (n) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
var HOW_ACQUIRED = "Purchase (ingredients bought and prepared as inventory for sale)";
var HOW_ACQUIRED_GROCERY = "Purchase (bought as inventory for resale)";
var FMV_METHOD_8283 = "Comparable sales: the donor's own selling price for the same item (IRC \xA7170(e)(3)(C)(v))";
function describe(r) {
  return `Food inventory, ${r.totals.pounds} lbs: ${r.lines.map((l) => `${l.quantity} ${l.unit} ${l.name}`).join("; ")}. Apparently wholesome, fit for human consumption.`;
}
function form8283Annual(records, taxYear) {
  return records.filter((r) => r.date.startsWith(String(taxYear))).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).map((r) => ({
    donationId: r.id,
    doneeName: r.receiver.name,
    doneeAddress: r.receiver.address,
    doneeEin: r.receiver.ein,
    description: describe(r),
    date: r.date,
    dateAcquired: r.date,
    howAcquired: r.howAcquired,
    basis: r.totals.basis,
    fmv: r.totals.fmv,
    deduction: r.totals.deduction,
    reduction: cents(r.totals.fmv - r.totals.deduction),
    excessOverBasis: r.totals.excessOverBasis,
    fmvMethod: FMV_METHOD_8283
  }));
}
function form8283Requirement(records, donor, taxYear) {
  const mine = records.filter((r) => r.date.startsWith(String(taxYear)));
  const measure = cents(mine.reduce((s, r) => s + r.totals.excessOverBasis, 0));
  const widelyHeldC = donor.entityType === "c_corp" && donor.closelyHeld === false;
  const threshold = widelyHeldC ? 5e3 : 500;
  const required = measure > threshold;
  const attach = [];
  if (required) {
    attach.push("Form 8283, Section A, one row per contribution (use continuation sheets as needed)");
    attach.push("Statement for column (h): each contribution's FMV, the deduction claimed and how the reduction was computed (the reduction statement in this packet)");
  } else if (mine.length) {
    attach.push('Statement titled "Deduction for Donation of Inventory": contribution deduction, minus cost of goods sold if sold instead, equals the amount tested (in this packet)');
  }
  if (donor.entityType === "c_corp") {
    attach.push("Form 1120 line 19 statement: the kind of property contributed (food inventory) and the method used to determine its FMV");
  }
  if (donor.entityType === "s_corp" || donor.entityType === "partnership") {
    attach.push("A copy of the completed Form 8283 to each shareholder or partner with their Schedule K-1");
  }
  const who = widelyHeldC ? "a C corporation that isn't closely held or a personal service corporation" : donor.entityType === "c_corp" ? "a closely held (or personal service) C corporation" : "this entity type";
  return {
    required,
    threshold,
    measure,
    reason: `Deduction minus cost of goods sold for the year's food inventory is ${money(measure)}; the threshold for ${who} is ${money(threshold)}.` + (donor.entityType === "c_corp" && donor.closelyHeld === void 0 ? " Ownership not recorded, so the stricter $500 threshold is used." : ""),
    attach
  };
}
function form8283Csv(rows) {
  return toCsv(
    [
      "donation_id",
      "a_donee_name",
      "a_donee_address",
      "donee_ein",
      "c_description_and_condition",
      "d_date_of_contribution",
      "e_date_acquired",
      "f_how_acquired",
      "g_cost_or_adjusted_basis",
      "h_amount_claimed_reduced_from_fmv",
      "fmv_before_reduction",
      "reduction",
      "i_fmv_method",
      "excess_over_basis"
    ],
    rows.map((r) => [r.donationId, r.doneeName, r.doneeAddress, r.doneeEin ?? "", r.description, r.date, r.dateAcquired, r.howAcquired, r.basis, r.deduction, r.fmv, r.reduction, r.fmvMethod, r.excessOverBasis])
  );
}
function dailyActualsFromRecords(records, period, locationIds) {
  const zero2 = () => ({ ambient: 0, hot: 0, cold: 0 });
  const byKey = /* @__PURE__ */ new Map();
  for (let d = period.from; d <= period.to; d = nextDay(d)) {
    for (const id of locationIds) byKey.set(`${id}|${d}`, { locationId: id, date: d, lbs: zero2(), deductionUsd: zero2() });
  }
  for (const r of records) {
    const a = byKey.get(`${r.donor.location.id}|${r.date}`);
    if (!a) continue;
    for (const l of r.lines) {
      const t = CATEGORY_TEMP[l.category];
      a.lbs[t] += l.pounds;
      a.deductionUsd[t] += l.deduction;
    }
  }
  return [...byKey.values()].sort((x, y) => x.date.localeCompare(y.date) || x.locationId.localeCompare(y.locationId));
}
function nextDay(d) {
  const t = /* @__PURE__ */ new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}
function datesFrom(from, n) {
  const out = [from];
  while (out.length < n) out.push(nextDay(out[out.length - 1]));
  return out;
}
function cfoForecast(records, history, donor, locations) {
  const ids = locations.map((l) => l.id);
  const days = Math.round((Date.parse(history.period.to) - Date.parse(history.period.from)) / 864e5) + 1;
  const ctx = { history: dailyActualsFromRecords(records, history.period, ids), locations };
  const start = nextDay(history.period.to);
  const horizon = datesFrom(start, 365);
  const fc = forecastRange(ctx, ids, horizon);
  const sumRange = (xs) => {
    const { p10, p50, p90 } = aggregate(xs);
    return { p10, p50, p90 };
  };
  const per = locations.map((l) => {
    const mine = fc.filter((f) => f.locationId === l.id);
    return { locationId: l.id, name: l.name, range: sumRange(mine), nightsForecast: mine.length, nightsWithoutHistory: mine.filter((f) => f.status !== "ok").length };
  }).sort((a, b) => b.range.p50 - a.range.p50);
  const year = donor.taxYear;
  const inYear = records.filter((r) => r.date.startsWith(String(year)));
  const recorded = cents(inYear.reduce((s, r) => s + r.totals.deduction, 0));
  const rest = fc.filter((f) => f.date.startsWith(String(year)));
  const outlook = annualOutlook(
    { entityType: donor.entityType, taxYear: year, taxableIncome: donor.taxableIncome, marginalRate: donor.marginalRate, ytdDeductions: recorded, carryforwards: donor.carryforwards },
    rest
  );
  const isC = donor.entityType === "c_corp";
  const federalRate = donor.federalRate ?? (isC ? 0.21 : donor.marginalRate);
  const californiaRate = isC ? donor.californiaRate ?? 0.0884 : 0;
  const dedAll = records.reduce((s, r) => s + r.totals.deduction, 0);
  const basisRatio = dedAll > 0 ? records.reduce((s, r) => s + r.totals.basis, 0) / dedAll : 0;
  const yearBasis = (recorded + outlook.projectedRemaining.p50) * basisRatio;
  const californiaDeduction = isC ? Math.min(yearBasis, donor.taxableIncome * 0.1) : 0;
  const federal = estimatedTaxSavings(outlook.cap.allowed, federalRate);
  const california = cents(californiaDeduction * californiaRate);
  const missing = per.reduce((s, l) => s + l.nightsWithoutHistory, 0);
  const notes = [...outlook.notes.filter((n) => !/restaurant-nights/.test(n))];
  if (missing > 0) notes.push(`${missing} restaurant-nights have too little history to forecast and are left out, not estimated.`);
  if (inYear.length && inYear.reduce((a, r) => r.date < a ? r.date : a, inYear[0].date) > `${year}-01-01`) {
    notes.push(`Recorded ${year} donations start ${inYear.reduce((a, r) => r.date < a ? r.date : a, inYear[0].date)}; anything donated earlier in the year isn't in the records, so the year's total is understated.`);
  }
  return {
    demo: history.demo,
    history: { ...history.period, days },
    horizon: { from: horizon[0], to: horizon[horizon.length - 1], days: horizon.length },
    total: sumRange(fc),
    locations: per,
    nightsWithoutHistory: missing,
    runRate: cents(records.reduce((s, r) => s + (r.date >= history.period.from && r.date <= history.period.to ? r.totals.deduction : 0), 0) * 365 / days),
    taxYear: {
      year,
      recorded,
      recordedFrom: inYear.length ? inYear.reduce((a, r) => r.date < a ? r.date : a, inYear[0].date) : null,
      restOfYear: outlook.projectedRemaining,
      outlook,
      savings: { federal, california, total: cents(federal + california), federalRate, californiaRate, californiaDeduction: cents(californiaDeduction) }
    },
    notes
  };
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
    case "forecast":
      return forecastRange(body.context, body.locationIds, body.dates);
    case "capacityPlan":
      return capacityPlan(forecastRange(body.context, body.locationIds, body.dates), { booked: body.booked });
    case "spikes":
      return upcomingSpikes(body.context, body.locationIds, body.from, body.days);
    case "annualOutlook":
      return annualOutlook(body.profile, forecastRange(body.context, body.locationIds, body.dates));
    case "prevention":
      return preventionHints(body.history, body.minLbs);
    case "volunteerLog":
      return volunteerLogFromTrip(body.trip, body.driver, body.now);
    case "signOff":
      return signOff(body.log, body.receiverSiteId, body.signature, body.now);
    case "verifyLog":
      return verifyLog(body.log);
    case "volunteerExport": {
      const format = body.format === "csv" ? "csv" : "html";
      return {
        fileName: volunteerLogFileName(body.log, format),
        mimeType: format === "csv" ? "text/csv" : "text/html",
        content: format === "csv" ? volunteerLogCsv(body.log) : volunteerLogHtml(body.log)
      };
    }
    case "volunteerSummary":
      return volunteerHoursSummary(body.logs, body.driverId);
    case "onboardingRequirements":
      return REQUIREMENTS[body.party] ?? (() => {
        throw new Error("Unknown party");
      })();
    case "newApplication":
      return newApplication(body.party, body.id, body.now);
    case "updateApplication": {
      let app = body.app;
      for (const [k, v] of Object.entries(body.fields ?? {})) app = setField(app, k, v);
      if (body.document) app = attachDocument(app, body.document.key, body.document, body.now);
      return app;
    }
    case "validateApplication":
      return validateApplication(body.app, body.now);
    case "submitApplication":
      try {
        return { ok: true, app: submitApplication(body.app, body.now) };
      } catch (err) {
        if (!err.problems) throw err;
        return { ok: false, app: body.app, problems: err.problems };
      }
    case "reviewDocument":
      return reviewDocument(body.app, body.key, body.decision, body.reviewer, body.note, body.now);
    case "externalCheck":
      return setExternalStatus(body.app, body.key, body.status, body.now);
    case "decideApplication":
      try {
        return { ok: true, app: decideApplication(body.app, body.decision, body.reviewer, body.note, body.now) };
      } catch (err) {
        if (!err.problems) throw err;
        return { ok: false, app: body.app, problems: err.problems };
      }
    case "eligibility":
      return { ids: [...eligibleIds(body.apps, body.party, body.now)], expiringSoon: expiringSoon(body.apps, 30, body.now) };
    case "proposeAddOn":
      return proposeAddOn(body.state, body.trip, { ...body.options ?? {}, here: body.here, now: body.now });
    case "acceptAddOn": {
      const res = acceptAddOn(body.state, body.trip, body.addOn, body.now);
      const orders = ordersFromOffer(res.offer, body.now).filter((o) => body.addOn.addedJobIds.includes(o.jobId));
      return { ...res, orders };
    }
    case "createOrders":
      return ordersFromOffer(body.offer, body.now);
    case "cancelOrders":
      return cancelOrders(body.orders, body.offerId, body.reason ?? "reassigned", body.now);
    case "orderView": {
      const view = { driver: driverView, restaurant: restaurantView, receiver: receiverView }[body.role];
      if (!view) throw new Error('role must be "driver", "restaurant" or "receiver"');
      return view(body.orders, body.id);
    }
    case "arrive":
      return markArrived(body.order, body.where, body.gps, body.now);
    case "handoff":
      try {
        return { ok: true, order: confirmHandoff(body.order, body.code, body.now) };
      } catch (err) {
        if (!err.order) throw err;
        return { ok: false, order: err.order, error: err.message };
      }
    case "pickup":
      return completePickup(body.trip, body.order, body.evidence ?? {}, body.now);
    case "dropoff":
      try {
        return { ok: true, ...completeDropoff(body.trip, body.order, String(body.pin ?? ""), body.evidence ?? {}, body.now) };
      } catch (err) {
        if (!err.order) throw err;
        return { ok: false, order: err.order, error: err.message };
      }
    case "donationRecords": {
      const recs = buildAllRecords(body.history, { donor: body.donor, locations: body.locations });
      return body.ids ? recs.filter((r) => body.ids.includes(r.id)) : recs;
    }
    case "form8283": {
      const recs = buildAllRecords(body.history, { donor: body.donor, locations: body.locations });
      const year = body.taxYear ?? body.donor.taxYear;
      const rows = form8283Annual(recs, year);
      return { requirement: form8283Requirement(recs, body.donor, year), rows, csv: form8283Csv(rows), demo: body.history.demo };
    }
    case "sb1383": {
      const recs = buildAllRecords(body.history, { donor: body.donor, locations: body.locations }).filter((r) => !body.year || r.date.startsWith(String(body.year)));
      const rows = sb1383Monthly(recs);
      return { rows, csv: sb1383Csv(rows), demo: body.history.demo };
    }
    case "cfoForecast":
      return cfoForecast(buildAllRecords(body.history, { donor: body.donor, locations: body.locations }), body.history, body.donor, body.locations);
    case "newState":
      return newDispatchState({ serviceDate: body.serviceDate, input: body.input, drivers: body.drivers ?? [] });
    case "cfoProjection":
      return cfoProjection(buildAllRecords(body.history, { donor: body.donor, locations: body.locations }), body.history, body.donor, body.locations);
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
