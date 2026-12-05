// Pickup-and-delivery vehicle routing with time windows (PDPTW).
//
// Same problem class courier and freight dispatch engines solve: a mixed fleet
// picks up batches at suppliers and drops them at receivers, subject to
//   - capacity (lbs on board at every point of the route)
//   - time windows at every stop (kitchen hand-off, receiver receiving hours)
//   - pickup before dropoff, on the same vehicle
//   - temperature (cold food needs a reefer, hot food needs hot-holding)
//   - max time in vehicle (food safety) and driver shift end
//   - vehicle restrictions (a receiver's own van only delivers home)
// and minimizes dispatch fees + cost per mile + cost per hour.
//
// Method: regret-2 insertion builds a first plan; then large-neighborhood
// search (ruin & recreate) with simulated-annealing acceptance improves it.
// That's the approach behind open-source engines such as jsprit and VROOM.
// Travel times come from OSRM's road network (see osrm.ts).

import type {
  Job,
  LatLng,
  LineString,
  Matrix,
  PlannedRoute,
  PlannedStop,
  RoutePlan,
  RoutingInput,
  Site,
  UnassignedJob,
} from "./types.ts";
import { DEFAULT_OSRM_URL, buildMatrix, haversineMatrix, routeGeometry, sleep } from "./osrm.ts";
import { fetchTrafficSlices, withTraffic, type TrafficProvider } from "./traffic.ts";

export interface RoutingOptions {
  pickupServiceMinutes?: number; // time on site to load
  dropoffServiceMinutes?: number; // time on site to unload + sign receipt
  /** Extra handling per additional batch at the same address on one visit (one arrival, one handoff). */
  extraBatchServiceMinutes?: number;
  trafficFactor?: number; // OSRM durations are free-flow; pad for SF traffic (unused when `traffic` succeeds)
  returnToStart?: boolean; // closed routes (trucks) vs open routes (couriers)
  unassignedPenalty?: number; // $ cost of leaving a batch unrouted
  iterations?: number;
  timeLimitMs?: number;
  seed?: number; // deterministic plans for demos
  geometry?: boolean; // fetch road-following polylines for the map
  osrmUrl?: string;
  osrmMaxTableSize?: number; // self-hosted OSRM (--max-table-size 2000) can build a citywide matrix in one request
  matrix?: Matrix; // pass a cached matrix to skip the network
  offline?: boolean; // straight-line estimates instead of OSRM (tests, no-network fallback)
  /**
   * Live traffic: travel times from Google Routes or TomTom at several departure times
   * across the shifts, so each leg costs what it takes when the vehicle leaves.
   * Falls back to OSRM × trafficFactor (and sets plan.trafficError) if the provider fails.
   */
  traffic?: TrafficRequest;
}

export interface TrafficRequest {
  provider: TrafficProvider;
  apiKey: string;
  serviceDate: string; // YYYY-MM-DD, SF local; vehicle shifts and windows are times on this date
  stepMin?: number; // spacing between departure samples (default 60; at most 12 samples)
  fetch?: typeof fetch; // injectable for tests
  now?: Date;
}

const DEFAULTS: Required<Omit<RoutingOptions, "matrix" | "offline" | "traffic" | "osrmMaxTableSize">> = {
  pickupServiceMinutes: 10,
  dropoffServiceMinutes: 10,
  extraBatchServiceMinutes: 3,
  trafficFactor: 1.2,
  returnToStart: false,
  unassignedPenalty: 500,
  iterations: 4000,
  timeLimitMs: 3000,
  seed: 42,
  geometry: true,
  osrmUrl: DEFAULT_OSRM_URL,
};
type Opts = typeof DEFAULTS & { matrix?: Matrix; offline?: boolean; traffic?: TrafficRequest; osrmMaxTableSize?: number };

// Route lines: distinct from the pin colors (orange donors, blue receivers, green pantries)
// and from each other, readable on both the light and dark basemaps.
const ROUTE_COLORS = ["#6a4fd1", "#0b8793", "#c23a7a", "#9a6a2c", "#4a5fd8", "#5f8a1c", "#b3452c", "#2f7f6f"];

// ---------- public API ----------

/** Plan routes using live road data (OSRM), with geometry for the map. */
export async function planRoutes(input: RoutingInput, options: RoutingOptions = {}): Promise<RoutePlan> {
  const opts: Opts = { ...DEFAULTS, ...stripUndefined(options) };
  const model = buildModel(input, opts);
  let matrix = options.matrix;
  if (matrix) assertMatrixMatches(matrix, model.coords);
  else if (options.offline) matrix = haversineMatrix(model.coords);
  else matrix = await buildMatrix(model.coords, { baseUrl: opts.osrmUrl, maxTableSize: opts.osrmMaxTableSize });
  let trafficError: string | undefined;
  if (options.traffic && !options.offline && !matrix.traffic && model.V > 0) {
    try {
      matrix = withTraffic(matrix, await fetchTrafficSlices(model.coords, { ...options.traffic, ...trafficSpan(model, options.traffic.stepMin) }));
    } catch (err) {
      trafficError = (err as Error).message;
    }
  }
  const plan = solve(model, matrix, opts);
  if (trafficError) plan.trafficError = trafficError;
  if (opts.geometry && !options.offline) await attachGeometry(plan, opts.osrmUrl);
  return plan;
}

/** Departures to sample: from the earliest shift start to the latest time anything can still be on the road. */
function trafficSpan(model: Model, stepMin = 60) {
  const fromMin = Math.min(...model.shiftStart);
  const toMin = Math.max(fromMin, Math.min(Math.max(...model.shiftEnd), Math.max(...model.nodes.map((n) => n.close).filter(Number.isFinite))));
  // Never more than 12 samples: widen the step instead.
  const step = Math.max(stepMin, Math.ceil((toMin - fromMin) / 11 / 15) * 15);
  return { fromMin, toMin, stepMin: step };
}

/** Synchronous solve against a matrix you already have (tests, cached demos). */
export function solveRoutes(input: RoutingInput, matrix: Matrix, options: RoutingOptions = {}): RoutePlan {
  const opts: Opts = { ...DEFAULTS, ...stripUndefined(options), geometry: false };
  const model = buildModel(input, opts);
  assertMatrixMatches(matrix, model.coords);
  return solve(model, matrix, opts);
}

/** The coordinates (in matrix order) for an input, so callers can build and cache a matrix. */
export function routingCoords(input: RoutingInput): LatLng[] {
  return buildModel(input, DEFAULTS).coords;
}

/** Re-plan after a vehicle drops out (e.g. a volunteer cancels). */
export async function replanWithout(
  input: RoutingInput,
  vehicleId: string,
  options: RoutingOptions = {},
): Promise<RoutePlan> {
  const vehicles = input.vehicles.filter((v) => v.id !== vehicleId);
  // Removing a vehicle changes the coordinate list, so a cached matrix can't be reused as-is.
  const { matrix: _ignored, ...rest } = options;
  return planRoutes({ ...input, vehicles }, rest);
}

export function parseTime(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`Bad time "${s}" (expected HH:MM)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatTime(min: number): string {
  const total = Math.round(min);
  const day = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}${day > 0 ? ` (+${day}d)` : ""}`;
}

// ---------- model ----------

interface ModelNode {
  kind: "start" | "pickup" | "dropoff";
  coord: number;
  open: number;
  close: number;
  service: number;
  job: number; // -1 for starts
  site?: Site;
}

interface Model {
  input: RoutingInput;
  coords: LatLng[];
  nodes: ModelNode[]; // [0..V) vehicle starts, then pickup/dropoff pairs
  V: number;
  J: number;
  shiftStart: number[];
  shiftEnd: number[];
  compat: boolean[][]; // [job][vehicle]
  maxRide: number[];
}

function buildModel(input: RoutingInput, opts: Opts): Model {
  const sites = new Map<string, Site>();
  for (const s of input.sites) {
    if (sites.has(s.id)) throw new Error(`Duplicate site id ${s.id}`);
    sites.set(s.id, s);
  }
  const ids = new Set<string>();
  for (const x of [...input.vehicles, ...input.jobs]) {
    if (ids.has(x.id)) throw new Error(`Duplicate id ${x.id}`);
    ids.add(x.id);
  }

  const coords: LatLng[] = [];
  const coordIdx = new Map<string, number>();
  const addCoord = (p: LatLng) => {
    const key = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    let i = coordIdx.get(key);
    if (i === undefined) {
      i = coords.length;
      coords.push({ lat: p.lat, lng: p.lng });
      coordIdx.set(key, i);
    }
    return i;
  };

  const nodes: ModelNode[] = [];
  const shiftStart: number[] = [];
  const shiftEnd: number[] = [];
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

  const compat = input.jobs.map((job) =>
    input.vehicles.map(
      (v) =>
        job.lbs <= v.capacityLbs &&
        (job.cuFt == null || v.capacityCuFt == null || job.cuFt <= v.capacityCuFt) &&
        (job.temp !== "cold" || v.canCarry.cold) &&
        (job.temp !== "hot" || v.canCarry.hot) &&
        (job.temp === "ambient" || v.tempCapacityLbs?.[job.temp] == null || job.lbs <= v.tempCapacityLbs[job.temp]!) &&
        (!v.allowedDropoffSiteIds || v.allowedDropoffSiteIds.includes(job.dropoffSiteId)) &&
        (!job.vehicleIds || job.vehicleIds.includes(v.id)),
    ),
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
    maxRide: input.jobs.map((j) => j.maxRideMinutes ?? Infinity),
  };
}

function assertMatrixMatches(matrix: Matrix, coords: LatLng[]) {
  const same =
    matrix.coords.length === coords.length &&
    matrix.coords.every((c, i) => Math.abs(c.lat - coords[i].lat) < 1e-6 && Math.abs(c.lng - coords[i].lng) < 1e-6);
  if (!same) throw new Error("Cached matrix doesn't match these locations; rebuild it with routingCoords(input)");
}

// ---------- solver ----------

interface State {
  routes: number[][]; // node sequences per vehicle (excluding start)
  costs: number[];
  unassigned: Set<number>; // job indices
}

interface Insertion {
  delta: number;
  i: number;
  j: number;
}

interface RunDetail {
  stops: { node: number; arrive: number; start: number; depart: number; load: number; sameVisit: boolean }[];
  physical: number;
  t0: number;
  end: number;
  miles: number;
  peak: number;
  cost: number;
}

class Solver {
  readonly m: Model;
  readonly opts: Opts;
  readonly N: number;
  readonly tmin: Float64Array;
  readonly tmiles: Float64Array;
  // Time-dependent travel minutes (live traffic), [slice][from][to] flattened; empty when free-flow.
  private tsl: Float64Array = new Float64Array(0);
  private tK = 0;
  private tStart = 0;
  private tStep = 60;
  private pickStamp: Int32Array;
  private pickDepart: Float64Array;
  private stamp = 0;
  private rngState: number;
  noise = 0;

  constructor(m: Model, matrix: Matrix, opts: Opts) {
    this.m = m;
    this.opts = opts;
    const N = (this.N = m.nodes.length);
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
  tt(a: number, b: number, t: number): number {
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

  rng(): number {
    // mulberry32
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  pickupNode(k: number) {
    return this.m.V + 2 * k;
  }
  jobOf(node: number) {
    return (node - this.m.V) >> 1;
  }

  /** Simulates one vehicle's route; returns its cost or Infinity if any constraint breaks. */
  run(v: number, seq: number[], out?: RunDetail): number {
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
    // Leave as late as possible so the first stop isn't spent waiting.
    const open0 = m.nodes[seq[0]].open;
    let lead = this.tt(v, seq[0], open0);
    lead = this.tt(v, seq[0], open0 - lead); // traffic at the time we'd actually leave
    let t = Math.max(m.shiftStart[v], open0 - lead);
    const t0 = t;
    let miles = 0;
    let load = 0;
    let vol = 0;
    let peak = 0;
    let pos = v;
    for (const node of seq) {
      const nd = m.nodes[node];
      // Consecutive batches at the same address are one visit: one arrival, short extra handling each.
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
        if (this.pickStamp[nd.job] !== stamp) return Infinity; // dropoff before pickup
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
    const cost = veh.fixedCost + miles * veh.costPerMile + ((t - t0) / 60) * veh.costPerHour;
    if (out) Object.assign(out, { t0, end: t, miles, peak, cost, physical });
    return cost;
  }

  bestInsertion(s: State, k: number, r: number): Insertion | null {
    if (!this.m.compat[k][r]) return null;
    const seq = s.routes[r];
    const base = s.costs[r];
    const n = seq.length;
    const p = this.pickupNode(k);
    const d = p + 1;
    let best: Insertion | null = null;
    const tmp = new Array<number>(n + 2);
    for (let i = 0; i <= n; i++) {
      for (let j = i; j <= n; j++) {
        // seq[0..i) p seq[i..j) d seq[j..n)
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

  insert(s: State, k: number, r: number, ins: Insertion) {
    const seq = s.routes[r];
    const p = this.pickupNode(k);
    s.routes[r] = [...seq.slice(0, ins.i), p, ...seq.slice(ins.i, ins.j), p + 1, ...seq.slice(ins.j)];
    s.costs[r] = this.run(r, s.routes[r]);
  }

  /** Regret-2 insertion: place the batch that would lose the most by waiting first. */
  recreate(s: State, pending: number[]) {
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
      if (pick < 0) break; // nothing left fits anywhere
      this.insert(s, pending[pick], pickR, cache[pick][pickR]!);
      alive[pick] = false;
      remaining--;
      for (let i = 0; i < pending.length; i++) {
        if (alive[i]) cache[i][pickR] = this.bestInsertion(s, pending[i], pickR);
      }
    }
    for (let i = 0; i < pending.length; i++) if (alive[i]) s.unassigned.add(pending[i]);
  }

  /** Remove a random or geographically related group of batches. */
  ruin(s: State): number[] {
    const assigned: number[] = [];
    s.routes.forEach((seq) => seq.forEach((n) => (n - this.m.V) % 2 === 0 && assigned.push(this.jobOf(n))));
    const pending = [...s.unassigned];
    s.unassigned.clear();
    if (assigned.length === 0) return pending;

    const maxQ = Math.max(1, Math.min(assigned.length, Math.ceil(this.m.J * 0.35), 10));
    const q = 1 + Math.floor(this.rng() * maxQ);
    let chosen: number[];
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
      const rel = (k: number) => {
        const pk = this.pickupNode(k);
        return this.tmiles[ps * N + pk] + this.tmiles[(ps + 1) * N + pk + 1] + this.rng() * 0.5;
      };
      chosen = assigned
        .map((k) => [k, rel(k)] as const)
        .sort((x, y) => x[1] - y[1])
        .slice(0, q)
        .map((x) => x[0]);
    }

    const removed = new Set(chosen);
    for (let r = 0; r < s.routes.length; r++) {
      const before = s.routes[r];
      const after = before.filter((n) => !removed.has(this.jobOf(n)));
      if (after.length === before.length) continue;
      s.routes[r] = after;
      s.costs[r] = this.run(r, after);
      if (!(s.costs[r] < Infinity)) {
        // Road times can break the triangle inequality; eject the whole route if so.
        after.forEach((n) => (n - this.m.V) % 2 === 0 && removed.add(this.jobOf(n)));
        s.routes[r] = [];
        s.costs[r] = 0;
      }
    }
    return [...removed, ...pending];
  }

  total(s: State): number {
    let t = 0;
    for (const c of s.costs) t += c;
    for (const k of s.unassigned) t += this.opts.unassignedPenalty * (this.m.input.jobs[k].priority ?? 1);
    return t;
  }

  routingCost(s: State): number {
    return s.costs.reduce((a, b) => a + b, 0);
  }

  clone(s: State): State {
    return { routes: s.routes.map((r) => r.slice()), costs: s.costs.slice(), unassigned: new Set(s.unassigned) };
  }

  solve(): { best: State; iterations: number } {
    const s: State = {
      routes: Array.from({ length: this.m.V }, () => []),
      costs: new Array(this.m.V).fill(0),
      unassigned: new Set(),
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
  diagnose(k: number): string {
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
      if (job.temp !== "ambient" && vs.some((v) => v.canCarry[job.temp as "hot" | "cold"])) {
        const tc = vs.filter((v) => v.canCarry[job.temp as "hot" | "cold"]).map((v) => v.tempCapacityLbs?.[job.temp as "hot" | "cold"] ?? Infinity);
        if (job.lbs > Math.max(...tc)) return `Too much ${job.temp} food (${job.lbs} lbs) for any available ${job.temp === "cold" ? "cooler/refrigerated" : "hot-holding"} space`;
      }
      if (job.temp === "hot" && !vs.some((v) => v.canCarry.hot)) return "No vehicle can hot-hold this food";
      const suitable = vs.filter((v) => job.temp === "ambient" || v.canCarry[job.temp]);
      const maxCap = Math.max(0, ...suitable.map((v) => v.capacityLbs));
      if (job.lbs > maxCap) return `Batch (${job.lbs} lbs) exceeds every suitable vehicle's capacity (max ${maxCap} lbs)`;
      if (job.cuFt != null && suitable.every((v) => v.capacityCuFt != null && job.cuFt! > v.capacityCuFt)) {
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
}

function solve(model: Model, matrix: Matrix, opts: Opts): RoutePlan {
  const t0 = now();
  const solver = new Solver(model, matrix, opts);
  const { best, iterations } = solver.solve();
  const ms = Math.round(now() - t0);

  const routes: PlannedRoute[] = [];
  best.routes.forEach((seq, v) => {
    if (seq.length === 0) return;
    const veh = model.input.vehicles[v];
    const detail: RunDetail = { stops: [], physical: 0, t0: 0, end: 0, miles: 0, peak: 0, cost: 0 };
    solver.run(v, seq, detail);
    const stops: PlannedStop[] = detail.stops.map((st, i) => {
      const nd = model.nodes[st.node];
      const job: Job = model.input.jobs[nd.job];
      const site = nd.site!;
      const win = nd.kind === "pickup" ? job.pickupWindow : job.dropoffWindow;
      return {
        seq: i + 1,
        type: nd.kind as "pickup" | "dropoff",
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
        sameVisit: st.sameVisit,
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
      capacityCuFt: veh.capacityCuFt,
    });
  });

  const unassigned: UnassignedJob[] = [...best.unassigned]
    .sort((a, b) => a - b)
    .map((k) => {
      const j = model.input.jobs[k];
      return {
        jobId: j.id,
        batchId: j.batchId,
        description: j.description,
        pickupSiteId: j.pickupSiteId,
        dropoffSiteId: j.dropoffSiteId,
        lbs: j.lbs,
        temp: j.temp,
        reason: solver.diagnose(k),
      };
    });

  const routedJobs = model.input.jobs.filter((_, k) => !best.unassigned.has(k));
  return {
    generatedAt: new Date().toISOString(),
    matrixSource: matrix.source,
    traffic: matrix.traffic
      ? { provider: matrix.traffic.provider, fetchedAt: matrix.traffic.fetchedAt, samples: matrix.traffic.minutes.length, stepMin: matrix.traffic.stepMin }
      : null,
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
      physicalStops: routes.reduce((a, r) => a + r.physicalStops, 0),
    },
    solver: { iterations, ms, seed: opts.seed },
  };
}

async function attachGeometry(plan: RoutePlan, baseUrl: string) {
  for (let i = 0; i < plan.routes.length; i++) {
    const r = plan.routes[i];
    if (i > 0) await sleep(1100); // public OSRM server: max ~1 request/second
    const pts: LatLng[] = [{ lat: r.start.lat, lng: r.start.lng }, ...r.stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
    const { geometry, source } = await routeGeometry(pts, { baseUrl });
    r.geometry = geometry as LineString;
    r.geometrySource = source;
  }
}

function now(): number {
  return globalThis.performance?.now() ?? Date.now();
}
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
