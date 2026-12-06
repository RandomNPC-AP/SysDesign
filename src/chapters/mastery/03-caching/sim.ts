/**
 * "Stampede Lab" model (spec §2). Pure and deterministic: same params + canvas state → same output.
 *
 * Three parts:
 *   1. Steady state (pre-event): hit ratio, DB load and fill time from a fixed point.
 *   2. A 120 s timeline (1 s steps) that applies the event at t = 10: failed cache nodes restart cold,
 *      and/or a mass expiry. Load only.
 *   3. An analytical steady-state staleness model (cache/DB races, TTL, L1, CDC lag). Not a time series.
 *
 * Invariant: nothing returned contains Infinity or NaN. Fill time is capped at L_CEIL_MS, duplicate fills
 * at DUP_CAP, chart series at 50 × C_db, and every displayed number passes through `finite()`.
 */
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasMetric,
  CanvasNode,
  CanvasSimState,
  EdgeStatus,
  MetricTone,
  NodeHealth,
  NodeStatus,
  SimulationResult,
} from '@/components/lab';
import { mulberry32, zipfRangeMass, zipfTop } from '../zipf.ts';

// ---------------------------------------------------------------------------
// Parameters

export type Protection = 'none' | 'singleflight' | 'lease' | 'swr';
export type Invalidation = 'ttl' | 'update' | 'delete' | 'deleteLease' | 'cdc';

export interface SimParams {
  /** TTL T, seconds */
  ttlS: number;
  /** Jitter as a fraction of TTL, 0–0.5 (uniform ±j/2) */
  jitter: number;
  protection: Protection;
  invalidation: Invalidation;
  zipfS: number;
  /** Fraction of the keyspace (by popularity rank) that fits in cache memory */
  cacheFit: number;
  massExpiry: boolean;
  /** DB capacity, queries/s */
  cDb: number;
  /** DB query time at low load, ms */
  l0Ms: number;
  /** Writes/s */
  writeQps: number;
  /** App hosts H */
  hosts: number;
  l1: boolean;
  /** L1 TTL T1, seconds */
  t1S: number;
  /** Cache nodes N */
  nodes: number;
  /** Cache node capacity, ops/s */
  cCache: number;
  xfetch: boolean;
  beta: number;
  /** SWR stale window S, seconds */
  swrS: number;
  /** Cache write/delete failure rate, 0–0.01 */
  pf: number;
  /** Update reorder window δ, ms */
  deltaMs: number;
  /** CDC lag d, ms */
  cdcLagMs: number;
  cdcPaused: boolean;
}

export const TTL_STEPS = [5, 15, 30, 60, 300, 900, 3_600, 86_400] as const;
export const CDC_LAG_STEPS = [50, 100, 200, 300, 500, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000] as const;

export const DEFAULT_PARAMS: SimParams = {
  ttlS: 300,
  jitter: 0.1,
  protection: 'none',
  invalidation: 'delete',
  zipfS: 0.9,
  cacheFit: 0.5,
  massExpiry: false,
  cDb: 20_000,
  l0Ms: 20,
  writeQps: 1_000,
  hosts: 50,
  l1: false,
  t1S: 1,
  nodes: 4,
  cCache: 150_000,
  xfetch: false,
  beta: 1,
  swrS: 60,
  pf: 0.001,
  deltaMs: 5,
  cdcLagMs: 300,
  cdcPaused: false,
};

export const QPS_CONTROL = { min: 10_000, max: 2_000_000, step: 10_000, initial: 100_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

export const PROTECTION_LABEL: Record<Protection, string> = {
  none: 'None',
  singleflight: 'Per-host single-flight',
  lease: 'Lease (global)',
  swr: 'Lease + SWR',
};

export const INVALIDATION_LABEL: Record<Invalidation, string> = {
  ttl: 'TTL only',
  update: 'Update on write',
  delete: 'Delete on write',
  deleteLease: 'Delete + lease',
  cdc: 'CDC + versioned set',
};

// ---------------------------------------------------------------------------
// Constants (spec §2.5, indicative)

export const K = {
  KEYS: 1_000_000,
  BUCKETS: 40,
  TOP: 64,
  HIT_MS: 1,
  RHO_CAP: 0.98,
  L_CEIL_MS: 2_000,
  DUP_CAP: 10_000,
  T_END: 120,
  T_EVENT: 10,
  LEASE_POLL_MS: 10,
} as const;

// ---------------------------------------------------------------------------
// Helpers

export function finite(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number) => clamp(finite(v), 0, 1);

/** 12.3k / 1.20M / 850 */
export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 10) return v.toFixed(0);
  return v.toFixed(v === 0 ? 0 : 1);
}

export function fmtPct(f: number, digits = 1, allowOver = false): string {
  const v = finite(f) * 100;
  const c = allowOver ? Math.max(0, v) : clamp(v, 0, 100);
  if (c === 0) return '0%';
  if (c < 0.01) return '<0.01%';
  if (c < 1) return `${c.toFixed(2)}%`;
  return `${c.toFixed(c >= 100 ? 0 : digits)}%`;
}

export function fmtSeconds(s: number): string {
  const v = Math.max(0, finite(s));
  if (v < 1) return `${Math.round(v * 1000)} ms`;
  if (v < 60) return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} s`;
  if (v < 3600) return `${Math.round(v / 60)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(v < 36_000 ? 1 : 0).replace(/\.0$/, '')} h`;
  return `${(v / 86_400).toFixed(1).replace(/\.0$/, '')} d`;
}

export function fmtMs(ms: number): string {
  const v = Math.max(0, finite(ms, K.L_CEIL_MS));
  if (v >= K.L_CEIL_MS) return '>2 s (timeout)';
  if (v < 10) return `${v.toFixed(1)} ms`;
  return `${Math.round(v)} ms`;
}

function fmtCount(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${Math.round(v / 1e3)}k`;
  return Math.round(v).toLocaleString();
}

function tone(v: number, ok: number, warn: number): MetricTone {
  return v < ok ? 'ok' : v < warn ? 'warn' : 'bad';
}

export const cacheId = (i: number) => `c${i}`;

// ---------------------------------------------------------------------------
// Popularity buckets (spec §2.5)

interface Bucket {
  lo: number;
  hi: number;
  n: number;
  mass: number;
  /** Fraction of the bucket's ranks that fit in cache memory */
  cached: number;
  /** Per-key client read rate */
  lam: number;
  /** Per-key rate at the cache tier (after L1) */
  lamC: number;
  /** P(key touched by the cache tier in a 1 s step) */
  a: number;
}

function l1Rate(lam: number, p: SimParams): number {
  if (!p.l1) return lam;
  const H = Math.max(1, p.hosts);
  const T1 = Math.max(0.1, p.t1S);
  const lh = lam / H;
  return (H * lh) / (1 + lh * T1);
}

function buildBuckets(p: SimParams, qps: number): Bucket[] {
  const out: Bucket[] = [];
  const fit = p.cacheFit * K.KEYS;
  let lo = 1;
  for (let b = 0; b < K.BUCKETS && lo <= K.KEYS; b++) {
    const hi = Math.min(K.KEYS, Math.max(lo, Math.floor(K.KEYS ** ((b + 1) / K.BUCKETS))));
    const n = hi - lo + 1;
    const mass = zipfRangeMass(lo, hi, p.zipfS, K.KEYS);
    const cached = clamp01((Math.min(hi, fit) - lo + 1) / n);
    const lam = (qps * mass) / n;
    const lamC = l1Rate(lam, p);
    out.push({ lo, hi, n, mass, cached, lam, lamC, a: 1 - Math.exp(-lamC) });
    lo = hi + 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Duplicate fills per miss event (spec §2.5)

interface Dup {
  dup: number;
  /** Extra cache reads from lease losers polling */
  leaseWait: number;
}

export function dupFills(lam: number, Ls: number, p: SimParams): Dup {
  const x = 1 + lam * Ls;
  const H = Math.max(1, p.hosts);
  let dup: number;
  let leaseWait = 0;
  if (p.protection === 'none') dup = Math.min(K.DUP_CAP, x);
  else if (p.protection === 'singleflight') dup = Math.max(1, Math.min(x, H * (1 - Math.exp(-x / H))));
  else {
    dup = 1;
    leaseWait = (x - 1) * Math.min(50, (Ls * 1000) / K.LEASE_POLL_MS);
  }
  if (p.xfetch) {
    const pEarly = 1 - Math.exp(-lam * Ls * p.beta);
    dup = pEarly + (1 - pEarly) * dup;
  }
  return { dup: finite(Math.min(K.DUP_CAP, dup), K.DUP_CAP), leaseWait: finite(leaseWait) };
}

function fillTime(demand: number, p: SimParams): number {
  const rho = demand / Math.max(1, p.cDb);
  return Math.min(K.L_CEIL_MS, p.l0Ms / (1 - Math.min(Math.max(0, rho), K.RHO_CAP))) / 1000;
}

// ---------------------------------------------------------------------------
// One step's DB demand for a given presence vector

interface StepDemand {
  dbDemand: number;
  /** Part of dbDemand that clients wait on (excludes SWR background refresh) */
  blocking: number;
  leaseWait: number;
  L: number;
}

/**
 * Fixed point of DB demand ↔ fill time (≤ 8 damped iterations). `extraRefresh` = non-blocking SWR
 * refreshes added by a mass expiry this step.
 */
function demandAt(
  buckets: Bucket[],
  w: number[],
  p: SimParams,
  qps: number,
  cacheDown: boolean,
  Lstart: number,
  extraRefresh = 0,
): StepDemand {
  const W = p.writeQps;
  const T = Math.max(1, p.ttlS);
  const swr = p.protection === 'swr';
  const evalAt = (L: number) => {
    let blocking = 0;
    let refresh = extraRefresh;
    let leaseWait = 0;
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (cacheDown) {
        blocking += b.n * b.lamC;
        continue;
      }
      blocking += b.n * (1 - b.cached) * b.lamC; // never cached: always a DB read
      const fills = b.n * Math.max(0, b.cached - w[i]) * b.a;
      const d = dupFills(b.lamC, L, p);
      blocking += fills * d.dup;
      leaseWait += fills * d.leaseWait;
      if (swr) refresh += b.n * w[i] * (b.a / (1 + b.a * T));
    }
    const dbDemand = Math.min(qps + W, blocking + refresh + W);
    return { dbDemand, blocking: Math.min(dbDemand, blocking + W), leaseWait };
  };
  let L = Lstart;
  let r = evalAt(L);
  for (let it = 0; it < 8; it++) {
    const Lnew = fillTime(r.dbDemand, p);
    const Ld = 0.5 * L + 0.5 * Lnew;
    const done = Math.abs(Ld - L) < 0.001;
    L = Ld;
    r = evalAt(L);
    if (done) break;
  }
  return { ...r, L: finite(L, K.L_CEIL_MS / 1000) };
}

function hitRatio(buckets: Bucket[], w: number[], cacheDown: boolean): number {
  let h = 0;
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const l1Share = b.lam > 0 ? 1 - b.lamC / b.lam : 0;
    const present = cacheDown ? 0 : w[i];
    h += b.mass * (l1Share + (1 - l1Share) * present);
  }
  return clamp01(h);
}

// ---------------------------------------------------------------------------
// Model

export interface TimelinePoint {
  t: number;
  demand: number;
  served: number;
  errors: number;
  hit: number;
}

export interface CacheRow {
  i: number;
  id: string;
  failed: boolean;
  load: number;
  util: number;
  health: NodeHealth;
}

export interface Model {
  params: SimParams;
  qps: number;
  failedCount: number;
  cacheDown: boolean;
  hasEvent: boolean;
  steadyHit: number;
  steadyDemand: number;
  steadyL: number;
  rhoAtL0: number;
  timeline: TimelinePoint[];
  peakDemand: number;
  peakL: number;
  errorsTotal: number;
  readsTotal: number;
  recoveryS: number | null;
  metastable: boolean;
  endDemand: number;
  endL: number;
  lambda1: number;
  lambda1Cache: number;
  dup1: number;
  dup1Peak: number;
  rows: CacheRow[];
  rowsPre: CacheRow[];
  hottest: CacheRow | null;
  key1Owner: number;
  staleReads: number;
  maxStaleAgeS: number;
  staleRare: boolean;
  staleWritesPct: number;
  p99Ms: number;
  blockingMissFrac: number;
  massKeys: number;
  massWindowS: number;
  leaseWait: number;
  peakLeaseWait: number;
  pEarly1: number;
  events: string[];
}

/** Owner of top key r: hash into all N nodes; a failed owner re-routes to a survivor (consistent-hash-like). */
function ownerOf(r: number, N: number, alive: number[]): number {
  const home = 1 + Math.floor(mulberry32(r)() * N);
  if (alive.includes(home)) return home;
  return alive[Math.floor(mulberry32(r + K.KEYS)() * alive.length)];
}

function cacheRows(
  p: SimParams,
  buckets: Bucket[],
  topCache: number[],
  alive: number[],
  leaseWait: number,
): CacheRow[] {
  const N = p.nodes;
  const loads = new Map<number, number>();
  for (const n of alive) loads.set(n, 0);
  if (alive.length > 0) {
    let total = 0;
    for (const b of buckets) total += b.n * b.lamC;
    const topSum = topCache.reduce((a, v) => a + v, 0);
    const tailEach = (Math.max(0, total - topSum) + leaseWait) / alive.length;
    for (const n of alive) loads.set(n, tailEach);
    topCache.forEach((v, idx) => {
      const o = ownerOf(idx + 1, N, alive);
      loads.set(o, (loads.get(o) ?? 0) + v);
    });
  }
  const rows: CacheRow[] = [];
  for (let i = 1; i <= N; i++) {
    const failed = !alive.includes(i);
    const load = failed ? 0 : finite(loads.get(i) ?? 0);
    const util = load / Math.max(1, p.cCache);
    rows.push({
      i,
      id: cacheId(i),
      failed,
      load,
      util,
      health: failed ? 'down' : util >= 1 ? 'critical' : util >= 0.8 ? 'degraded' : 'healthy',
    });
  }
  return rows;
}

function compute(p: SimParams, s: CanvasSimState): Model {
  const qps = Math.max(0, finite(s.qps));
  const N = Math.max(2, p.nodes);
  const T = Math.max(1, p.ttlS);
  const swr = p.protection === 'swr';
  const presenceT = swr ? T + Math.max(1, p.swrS) : T;
  const failedSet = new Set(s.failedNodeIds);
  const alive: number[] = [];
  for (let i = 1; i <= N; i++) if (!failedSet.has(cacheId(i))) alive.push(i);
  const f = N - alive.length;
  const cacheDown = alive.length === 0;
  const hasEvent = f > 0 || p.massExpiry;
  const events: string[] = [];

  const buckets = buildBuckets(p, qps);
  const top = zipfTop(p.zipfS, K.KEYS, K.TOP);
  const lamTop = top.p.map((pr) => qps * pr);
  const lamTopC = lamTop.map((l) => l1Rate(l, p));

  // ---- steady state (all nodes alive) ----
  const wStar = buckets.map((b) => (b.cached * b.a) / (b.a + 1 / presenceT));
  const steady = demandAt(buckets, wStar, p, qps, false, p.l0Ms / 1000);
  // Demand at the base fill time L0, without the latency feedback (for the metastability test).
  let blockingL0 = 0;
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    blockingL0 += b.n * (1 - b.cached) * b.lamC;
    blockingL0 += b.n * Math.max(0, b.cached - wStar[i]) * b.a * dupFills(b.lamC, p.l0Ms / 1000, p).dup;
    if (swr) blockingL0 += b.n * wStar[i] * (b.a / (1 + b.a * T));
  }
  const rhoAtL0 = Math.min(qps + p.writeQps, blockingL0 + p.writeQps) / Math.max(1, p.cDb);
  const steadyHit = hitRatio(buckets, wStar, false);

  // ---- timeline ----
  const timeline: TimelinePoint[] = [];
  let w = [...wStar];
  let L = steady.L;
  const J = Math.max(1, Math.round(p.jitter * T));
  let w10: number[] = [];
  let peakDemand = 0;
  let peakL = L;
  let peakLeaseWait = 0;
  let errorsTotal = 0;
  let readsTotal = 0;
  let recoveryS: number | null = null;
  let overStreak = 0;
  let metastable = false;
  const triggerEnd = K.T_EVENT + (p.massExpiry ? J : 1);
  let massKeys = 0;
  let hit9 = steadyHit;
  let end: StepDemand = steady;
  const rowsPre = cacheRows(p, buckets, lamTopC, range(1, N), steady.leaseWait);
  let rows = rowsPre;

  for (let t = 0; t <= K.T_END; t++) {
    const down = cacheDown && t >= K.T_EVENT;
    let extraRefresh = 0;
    const inMass = p.massExpiry && t >= K.T_EVENT && t < K.T_EVENT + J;
    if (t === K.T_EVENT) {
      hit9 = timeline[timeline.length - 1]?.hit ?? steadyHit;
      if (f > 0 && !cacheDown) w = w.map((v) => v * (1 - f / N));
      if (cacheDown) w = w.map(() => 0);
      w10 = [...w];
      massKeys = buckets.reduce((a, b, i) => a + b.n * w10[i], 0);
    }
    if (inMass && !down) {
      for (let i = 0; i < buckets.length; i++) {
        const removed = Math.min(w[i], w10[i] / J);
        if (swr) {
          const q = 1 - Math.exp(-buckets[i].lamC * Math.max(1, p.swrS));
          extraRefresh += buckets[i].n * removed * q;
          w[i] -= removed * (1 - q);
        } else {
          w[i] -= removed;
        }
      }
    }
    const d = demandAt(buckets, w, p, qps, down, L, extraRefresh);
    L = d.L;
    const served = Math.min(d.dbDemand, p.cDb);
    const sRatio = served / Math.max(1, d.dbDemand);
    const unserved = d.dbDemand - served;
    const blockShare = d.dbDemand > 0 ? d.blocking / d.dbDemand : 0;
    // Cache-node load changes with the alive set and with lease polling (which grows with fill time).
    rows = t < K.T_EVENT && d.leaseWait === steady.leaseWait ? rowsPre : cacheRows(p, buckets, lamTopC, t < K.T_EVENT ? range(1, N) : alive, d.leaseWait);
    const cacheTimeouts = rows.reduce((a, r) => a + Math.max(0, r.load - p.cCache), 0);
    const errors = unserved * blockShare + cacheTimeouts;
    const hit = hitRatio(buckets, w, down);
    timeline.push({
      t,
      demand: Math.min(d.dbDemand, 50 * p.cDb),
      served,
      errors: Math.min(errors, 50 * p.cDb),
      hit,
    });
    peakDemand = Math.max(peakDemand, d.dbDemand);
    peakL = Math.max(peakL, L);
    peakLeaseWait = Math.max(peakLeaseWait, d.leaseWait);
    errorsTotal += errors;
    readsTotal += qps;
    const rho = d.dbDemand / Math.max(1, p.cDb);
    if (hasEvent && t >= K.T_EVENT && recoveryS === null && hit >= 0.95 * hit9 && rho < 1) {
      recoveryS = t - K.T_EVENT;
    }
    if (t >= triggerEnd) {
      overStreak = rho >= 1 ? overStreak + 1 : 0;
      if (overStreak >= 5 && p.protection === 'none' && rhoAtL0 < 1 && !cacheDown) metastable = true;
    }
    end = d;
    // advance presence
    if (!down) {
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        const expiries = inMass ? 0 : w[i] / presenceT;
        w[i] = clamp01(w[i] - expiries + Math.max(0, b.cached - w[i]) * b.a * sRatio);
      }
    }
  }

  // ---- hot key ----
  const lambda1 = lamTop[0];
  const lambda1Cache = lamTopC[0];
  const dup1 = dupFills(lambda1Cache, steady.L, p).dup;
  const dup1Peak = dupFills(lambda1Cache, peakL, p).dup;
  const pEarly1 = p.xfetch ? 1 - Math.exp(-lambda1Cache * steady.L * p.beta) : 0;
  const key1Owner = alive.length > 0 ? ownerOf(1, N, alive) : 0;
  const aliveRows = rows.filter((r) => !r.failed);
  const hottest = aliveRows.length ? aliveRows.reduce((a, r) => (r.util > a.util ? r : a), aliveRows[0]) : null;

  // ---- staleness (steady, analytical) ----
  const stale = staleness(p, qps, top, steady.L, presenceT);

  // ---- p99 ----
  const blockingMissFrac = clamp01(1 - steadyHit);
  const hotUtil = rowsPre.reduce((a, r) => Math.max(a, r.util), 0);
  const p99Ms =
    blockingMissFrac >= 0.01
      ? Math.min(K.L_CEIL_MS, K.HIT_MS + steady.L * 1000)
      : hotUtil >= 0.8
        ? K.HIT_MS / (1 - Math.min(hotUtil, 0.98))
        : K.HIT_MS;

  const m: Model = {
    params: p,
    qps,
    failedCount: f,
    cacheDown,
    hasEvent,
    steadyHit,
    steadyDemand: steady.dbDemand,
    steadyL: steady.L,
    rhoAtL0,
    timeline,
    peakDemand,
    peakL,
    errorsTotal,
    readsTotal,
    recoveryS,
    metastable,
    endDemand: end.dbDemand,
    endL: end.L,
    lambda1,
    lambda1Cache,
    dup1,
    dup1Peak,
    rows,
    rowsPre,
    hottest,
    key1Owner,
    staleReads: stale.reads,
    maxStaleAgeS: stale.maxAge,
    staleRare: stale.rare,
    staleWritesPct: stale.writesPct,
    p99Ms: finite(p99Ms, K.L_CEIL_MS),
    blockingMissFrac,
    massKeys,
    massWindowS: J,
    leaseWait: steady.leaseWait,
    peakLeaseWait,
    pEarly1,
    events,
  };
  buildEvents(m);
  return m;
}

function range(a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

// ---------------------------------------------------------------------------
// Staleness model (spec §2.5)

function staleness(
  p: SimParams,
  qps: number,
  top: { p: number[]; tailMass: number },
  Ls: number,
  presenceT: number,
): { reads: number; maxAge: number; rare: boolean; writesPct: number } {
  const T = Math.max(1, p.ttlS);
  const W = p.writeQps;
  const d = p.cdcPaused ? null : p.cdcLagMs / 1000;
  interface KeyClass {
    lam: number;
    w: number;
    count: number;
  }
  const classes: KeyClass[] = top.p.map((pr) => ({ lam: qps * pr, w: W * pr, count: 1 }));
  const tailKeys = Math.max(1, Math.round(p.cacheFit * K.KEYS) - K.TOP);
  // Tail keys outside cache memory can't hold a stale value; scale tail mass to the cached part.
  const cachedTailMass = Math.max(0, zipfRangeMass(K.TOP + 1, K.TOP + tailKeys, p.zipfS, K.KEYS));
  if (tailKeys > 0 && cachedTailMass > 0) {
    classes.push({ lam: (qps * cachedTailMass) / tailKeys, w: (W * cachedTailMass) / tailKeys, count: tailKeys });
  }
  let reads = 0;
  let staleWrites = 0;
  for (const c of classes) {
    const lamC = l1Rate(c.lam, p);
    const fillRate = Math.min(c.lam, c.w + lamC / (1 + lamC * T));
    const inflight = Math.min(1, fillRate * Ls);
    const age = Math.min(T / 2, 1 / Math.max(c.w, 1e-9));
    let D: number;
    let pStale: number;
    switch (p.invalidation) {
      case 'ttl':
        D = age;
        pStale = 1;
        break;
      case 'update': {
        const reorder = 1 - Math.exp(-c.w * (p.deltaMs / 1000));
        D = reorder * age + p.pf * age;
        pStale = Math.min(1, reorder + p.pf);
        break;
      }
      case 'delete':
        D = 0.5 * inflight * age + p.pf * age;
        pStale = Math.min(1, 0.5 * inflight + p.pf);
        break;
      case 'deleteLease':
        D = p.pf * age;
        pStale = p.pf;
        break;
      case 'cdc':
        D = d === null ? T / 2 : Math.min(d, T);
        pStale = 1;
        break;
    }
    if (p.l1) D += p.t1S / 2;
    const a = 1 - Math.exp(-lamC);
    const present = a / (a + 1 / presenceT);
    const fk = Math.min(1, c.w * D);
    reads += c.count * c.lam * fk * present;
    staleWrites += c.count * c.w * pStale;
  }
  let maxAge: number;
  if (p.invalidation === 'cdc') maxAge = d === null ? T : Math.min(d, T);
  else maxAge = T;
  if (p.l1) maxAge += p.t1S;
  return {
    reads: Math.min(qps, finite(reads)),
    maxAge,
    rare: p.invalidation === 'deleteLease',
    writesPct: W > 0 ? clamp01(staleWrites / W) : 0,
  };
}

// ---------------------------------------------------------------------------
// Events (spec §2.7)

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const T = p.ttlS;
  const Lms = Math.round(m.steadyL * 1000);

  if (m.cacheDown) {
    ev.push(
      `All cache nodes down: hit ratio ${fmtPct(m.timeline[m.timeline.length - 1].hit)}. DB demand ${fmtRate(m.endDemand)}/s = ${(m.endDemand / p.cDb).toFixed(1)}× capacity. Is your cache load-bearing?`,
    );
  } else if (m.failedCount > 0) {
    for (const r of m.rows.filter((x) => x.failed)) {
      const lost = (m.qps * m.steadyHit) / p.nodes;
      ev.push(
        `cache-${r.i} restarted cold: ${fmtPct(1 / p.nodes, 0)} of hits became misses (${fmtRate(lost)}/s). The DB was sized for ${fmtRate(m.steadyDemand)}/s.`,
      );
    }
  }

  if (p.massExpiry && !m.cacheDown) {
    const refill = m.timeline.slice(K.T_EVENT, K.T_EVENT + Math.min(m.massWindowS, 20)).reduce((a, x) => Math.max(a, x.demand), 0);
    ev.push(
      `Mass expiry: ${fmtCount(m.massKeys)} keys filled together expire within ${fmtSeconds(m.massWindowS)}. Refill demand ${fmtRate(refill)}/s vs DB ${fmtRate(p.cDb)}/s. Add TTL jitter to spread it over the TTL.`,
    );
    if (p.xfetch) {
      ev.push(
        `XFetch refreshed key #1 early with probability ${fmtPct(m.pEarly1)}, but tail keys are rarely read in the early window, so mass expiry still hits the DB.`,
      );
    }
  }

  if (!m.cacheDown && m.dup1 > 2 && (p.protection === 'none' || p.protection === 'singleflight')) {
    ev.push(
      `Herd on key #1: ${fmtRate(m.lambda1Cache)}/s × ${Lms} ms fill = ${fmtCount(m.dup1)} identical DB queries per miss. Single-flight caps it at hosts (${p.hosts}); a lease caps it at 1.`,
    );
    if (p.protection === 'singleflight') {
      ev.push(`Per-host single-flight still sends up to ${p.hosts} fills per key: one per app host.`);
    }
  }

  if (m.metastable) {
    ev.push(
      m.dup1Peak > 2
        ? `Feedback loop: DB latency rose from ${p.l0Ms} to ${Math.round(m.peakL * 1000)} ms, which widened every fill window and raised duplicates to ${fmtCount(m.dup1Peak)}×. The trigger is over but load is still above capacity.`
        : `DB latency rose from ${p.l0Ms} to ${Math.round(m.peakL * 1000)} ms. Duplicates stay at ~1×, but the backlog of cold keys still holds the DB above capacity after the trigger.`,
    );
  } else if (m.steadyDemand >= p.cDb) {
    ev.push(
      `DB is over capacity before any event (${fmtPct(m.steadyDemand / p.cDb, 0, true)}): misses × duplicate fills + writes exceed ${fmtRate(p.cDb)}/s.`,
    );
  }

  const ownerRow = m.rows.find((r) => r.i === m.key1Owner);
  if (ownerRow && ownerRow.util >= 1 && !p.l1 && m.lambda1Cache >= 0.2 * ownerRow.load) {
    ev.push(
      `Key #1 = ${fmtRate(m.lambda1)}/s on cache-${ownerRow.i} (${fmtPct(ownerRow.util, 0, true)}). More shards won't help; one key lives on one shard. Turn on L1: cache tier sees ≤ ${fmtRate(p.hosts / p.t1S)}/s for it.`,
    );
  }

  if (p.l1) {
    ev.push(
      `L1 adds up to ${fmtSeconds(p.t1S)} of staleness on every write, on every host, regardless of invalidation mode.`,
    );
  }

  if ((p.protection === 'lease' || p.protection === 'swr') && m.leaseWait >= 1) {
    ev.push(
      `Lease: only one request per key fills from the DB; the others poll the cache every ${K.LEASE_POLL_MS} ms, adding ${fmtRate(m.leaseWait)}/s cache reads in steady state.`,
    );
  }
  if ((p.protection === 'lease' || p.protection === 'swr') && m.peakLeaseWait > 0.25 * p.cCache) {
    ev.push(
      `While fills took up to ${Math.round(m.peakL * 1000)} ms, lease losers polling every ${K.LEASE_POLL_MS} ms added ${fmtRate(m.peakLeaseWait)}/s cache reads: the herd moved from the DB to the cache tier. Real lease clients back off between polls.`,
    );
  }

  switch (p.invalidation) {
    case 'ttl':
      ev.push(`TTL only: every write leaves the old value cached for up to ${fmtSeconds(T)}; nothing invalidates it.`);
      break;
    case 'delete':
      if (m.staleReads >= 1) {
        ev.push(
          `Set-after-delete race: a reader read the old row before the write and SET it after the DELETE. Stale until TTL (${fmtSeconds(T)}). Races rise with fill time (${Lms} ms).`,
        );
      }
      break;
    case 'update':
      ev.push(
        `Update on write: two writers within ${p.deltaMs} ms can reach the cache out of order. The cache keeps the older value until TTL.`,
      );
      break;
    case 'cdc':
      if (p.cdcPaused) ev.push(`CDC paused: invalidations stop; TTL (${fmtSeconds(T)}) is now the only staleness bound.`);
      else {
        ev.push(
          `CDC: every committed write (bulk jobs and other services included) invalidates within ${fmtSeconds(p.cdcLagMs / 1000)}. Reads inside that lag are stale (${fmtRate(m.staleReads)}/s), but nothing outlives it; versioned SETs reject reordered fills.`,
        );
      }
      break;
    default:
      break;
  }
  if (p.pf > 0 && (p.invalidation === 'update' || p.invalidation === 'delete' || p.invalidation === 'deleteLease')) {
    ev.push(
      `${(p.pf * 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}% of invalidations fail silently; each leaves a stale value for up to ${fmtSeconds(T)}. Only a change-stream invalidator retries from the log.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring

export function cacheY(i: number, N: number): number {
  return 10 + ((i - 1) * 70) / Math.max(1, N - 1);
}

export function nodesFor(N: number): CanvasNode[] {
  const nodes: CanvasNode[] = [
    { id: 'client', label: 'Clients', kind: 'client', x: 6, y: 50, failable: false },
    { id: 'app', label: 'App fleet', kind: 'service', x: 26, y: 50, failable: false },
    { id: 'writer', label: 'Writer', kind: 'service', x: 26, y: 88, failable: false },
    { id: 'db', label: 'Primary DB', kind: 'db', x: 86, y: 50, failable: false },
    { id: 'cdc', label: 'CDC invalidator', kind: 'queue', x: 56, y: 93, failable: false },
  ];
  for (let i = 1; i <= N; i++) {
    nodes.push({ id: cacheId(i), label: `cache-${i}`, kind: 'cache', x: 56, y: cacheY(i, N), failable: true });
  }
  return nodes;
}

export function edgesFor(N: number, inval: Invalidation): CanvasEdge[] {
  const edges: CanvasEdge[] = [
    { id: 'e-client', from: 'client', to: 'app' },
    { id: 'e-db', from: 'app', to: 'db' },
    { id: 'e-write', from: 'writer', to: 'db' },
  ];
  for (let i = 1; i <= N; i++) edges.push({ id: `e-c${i}`, from: 'app', to: cacheId(i) });
  if (inval === 'update' || inval === 'delete' || inval === 'deleteLease') {
    edges.push({ id: 'e-inval', from: 'writer', to: 'c1', async: true });
  }
  if (inval === 'cdc') {
    edges.push({ id: 'e-cdc-in', from: 'db', to: 'cdc', async: true });
    edges.push({ id: 'e-cdc-out', from: 'cdc', to: 'c1', async: true });
  }
  return edges;
}

export function groupsFor(N: number): CanvasGroup[] {
  return [{ id: 'cache-tier', label: 'cache tier', x: 46, y: 2, w: 20, h: cacheY(N, N) + 8 }];
}

function toResult(m: Model): SimulationResult {
  const p = m.params;
  const nodes: Record<string, Partial<NodeStatus>> = {
    client: { health: 'healthy', note: `${fmtRate(m.qps)} reads/s` },
    app: {
      health: 'healthy',
      note: `${p.hosts} hosts · ${PROTECTION_LABEL[p.protection]}${p.l1 ? ` · L1 ${fmtSeconds(p.t1S)}` : ''}`,
    },
    writer: { health: 'healthy', note: `${fmtRate(p.writeQps)} writes/s` },
  };
  const rhoEnd = m.endDemand / Math.max(1, p.cDb);
  nodes.db = {
    health: rhoEnd >= 1 ? 'critical' : rhoEnd >= 0.8 ? 'degraded' : 'healthy',
    utilization: finite(Math.min(rhoEnd, 50)),
    note: `${fmtRate(Math.min(m.endDemand, 50 * p.cDb))}/s of ${fmtRate(p.cDb)}`,
  };
  nodes.cdc =
    p.invalidation === 'cdc'
      ? { health: p.cdcPaused ? 'degraded' : 'healthy', note: p.cdcPaused ? 'paused' : `lag ${fmtSeconds(p.cdcLagMs / 1000)}` }
      : { health: 'healthy', note: 'not in use' };

  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-client': { state: 'active', label: `${fmtRate(m.qps)}/s` },
    'e-db': {
      state: m.endDemand > 0 ? 'active' : 'idle',
      label: `${fmtRate(Math.min(m.endDemand - p.writeQps, 50 * p.cDb))}/s miss${rhoEnd >= 1 ? ' · overloaded' : ''}`,
    },
    'e-write': { state: p.writeQps > 0 ? 'active' : 'idle', label: `${fmtRate(p.writeQps)}/s` },
    'e-inval': { state: 'active', label: p.invalidation === 'update' ? 'SET' : 'DEL' },
    'e-cdc-in': { state: p.cdcPaused ? 'idle' : 'active', label: 'binlog' },
    'e-cdc-out': { state: p.cdcPaused ? 'idle' : 'active', label: p.cdcPaused ? 'paused' : 'DEL v{n}' },
  };
  for (const r of m.rows) {
    if (r.failed) {
      nodes[r.id] = { health: 'down' };
      edges[`e-${r.id}`] = { state: 'severed' };
    } else {
      nodes[r.id] = {
        health: r.health,
        utilization: finite(r.util),
        note: `${fmtPct(r.util, 0, true)} · ${fmtRate(r.load)}/s`,
      };
      edges[`e-${r.id}`] = { state: r.load > 0 ? 'active' : 'idle', label: `${fmtRate(r.load)}/s` };
    }
  }

  const peakUtil = m.peakDemand / Math.max(1, p.cDb);
  const steadyUtil = m.steadyDemand / Math.max(1, p.cDb);
  const errFrac = m.errorsTotal / Math.max(1, m.readsTotal);
  const staleFrac = m.staleReads / Math.max(1, m.qps);
  const hot = m.hottest;

  const metrics: CanvasMetric[] = [
    {
      label: 'Hit ratio (steady)',
      value: fmtPct(m.steadyHit),
      tone: m.steadyHit >= 0.9 ? 'ok' : m.steadyHit >= 0.7 ? 'warn' : 'bad',
      hint: 'Share of all read requests served from cache (including per-host L1) before any failure or mass-expiry event. Hot keys stay warm continuously; tail keys read less than once per TTL usually miss; keys outside the cache memory slice always go to the DB.',
    },
    {
      label: 'DB load (steady)',
      value: `${fmtRate(m.steadyDemand)}/s · ${fmtPct(steadyUtil, 0, true)}`,
      tone: tone(steadyUtil, 0.7, 1),
      hint: 'Baseline queries/s hitting the primary DB before the event: cache misses (multiplied by any duplicate stampede fills per miss) plus write QPS, evaluated once DB latency and herd size stabilize.',
    },
    {
      label: 'Peak DB demand',
      value:
        peakUtil >= 50 ? '≥50× capacity' : `${fmtRate(m.peakDemand)}/s · ${fmtPct(peakUtil, 0, true)}`,
      tone: tone(peakUtil, 0.7, 1),
      hint: `Highest DB query rate reached during the ${K.T_END} s timeline after the t = ${K.T_EVENT} s node reboot or mass-expiry event. Demand above 100% of C_db exceeds database capacity and causes timeouts.`,
    },
    {
      label: 'Errors (timeouts)',
      value: m.errorsTotal < 0.5 ? '0' : fmtCount(m.errorsTotal),
      tone: m.errorsTotal < 0.5 ? 'ok' : errFrac < 0.001 ? 'warn' : 'bad',
      hint: `Total read requests that timed out across the ${K.T_END} s run because either the primary DB exceeded C_db or a hot cache shard exceeded its per-node ops ceiling (${fmtPct(errFrac)} of reads). Clients do not retry here.`,
    },
    {
      label: 'Recovery',
      value: !m.hasEvent ? 'no event' : m.recoveryS === null ? '>110 s (not recovered)' : `${m.recoveryS} s`,
      tone: !m.hasEvent ? 'neutral' : m.recoveryS === null ? 'bad' : tone(m.recoveryS, 10, 60),
      hint: `Seconds after the t = ${K.T_EVENT} s event until the cache warms back to 95% of its pre-event hit ratio and DB demand drops below 100% of C_db. Click a cache node to fail it or toggle mass expiry to trigger an event.`,
    },
    {
      label: 'Herd on hottest key',
      value: `${fmtCount(m.dup1)}×${m.dup1Peak > m.dup1 * 1.05 ? ` (peak ${fmtCount(m.dup1Peak)}×)` : ''}`,
      tone: m.dup1 <= 2 ? 'ok' : m.dup1 <= 50 ? 'warn' : 'bad',
      hint: `How many identical DB queries fire for a single miss on key #1 (1 + λ·L: ${fmtRate(m.lambda1Cache)}/s reaching the cache tier × ${Math.round(m.steadyL * 1000)} ms fill time). Single-flight caps this at app host count; a global lease caps it at 1.`,
    },
    hot
      ? {
          label: 'Hottest cache node',
          value: `${hot.id} · ${fmtPct(hot.util, 0, true)}`,
          tone: tone(hot.util, 0.8, 1),
          hint: 'Utilization of the busiest surviving cache shard. Because one key hashes to one shard, a celebrity key can saturate a single node while other shards stay idle—adding more shards will not split one key.',
        }
      : { label: 'Hottest cache node', value: '— (all down)', tone: 'bad', hint: 'Every cache shard is down, so all read traffic bypasses the cache tier and hits the primary DB directly.' },
    {
      label: 'Stale reads',
      value: `${fmtRate(m.staleReads)}/s · max age ${fmtSeconds(m.maxStaleAgeS)}${m.staleRare ? ' (rare)' : ''}`,
      tone:
        staleFrac < 0.0001
          ? m.maxStaleAgeS <= 1
            ? 'ok'
            : 'warn'
          : m.maxStaleAgeS <= 60
            ? 'warn'
            : 'bad',
      hint: `Steady-state analytical estimate of reads returning a value older than the latest DB commit—caused by TTL windows, set-after-delete races, out-of-order writes, failed deletes, L1 TTL, or CDC lag (not DB replication lag). ${fmtPct(m.staleWritesPct)} of writes leave a stale copy behind.`,
    },
  ];
  return { nodes, edges, metrics, events: m.events };
}

/** Factory memoized on params; caches its last result so canvas + panel share one computation. */
export function makeModel(p: SimParams): (s: CanvasSimState) => Model {
  let lastKey = '';
  let last: Model | null = null;
  return (s) => {
    const key = `${s.qps}|${[...s.failedNodeIds].sort().join(',')}`;
    if (last && key === lastKey) return last;
    last = compute(p, s);
    lastKey = key;
    return last;
  };
}

export function simulateFrom(model: (s: CanvasSimState) => Model): (s: CanvasSimState) => SimulationResult {
  return (s) => toResult(model(s));
}

// ---------------------------------------------------------------------------
// Failure presets (spec §2.8)

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  params: Partial<SimParams>;
  state: CanvasSimState;
}

export const PRESETS: FailurePreset[] = [
  {
    id: 'ttl-cliff',
    label: 'Midnight TTL cliff',
    blurb: 'Every key filled together, TTL 1 h, no jitter: they all expire in the same second.',
    params: { zipfS: 0.9, cacheFit: 0.5, ttlS: 3_600, jitter: 0, protection: 'none', massExpiry: true, cDb: 20_000 },
    state: { qps: 200_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'dogpile',
    label: 'Cache node reboot (dogpile)',
    blurb: 'One of 4 nodes restarts cold; slower fills widen the herd. Try a lease.',
    params: { cDb: 15_000, l0Ms: 30 },
    state: { qps: 100_000, failedNodeIds: ['c2'], partitioned: false },
  },
  {
    id: 'celebrity',
    label: 'Celebrity key on one shard',
    blurb: 'Key #1 saturates its node. Add nodes, then turn on L1.',
    params: { zipfS: 1.1, nodes: 4, cCache: 150_000, l1: false },
    state: { qps: 500_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'stale-price',
    label: 'Stale price after write',
    blurb: 'Delete on write, TTL 1 h: the set-after-delete race. Try Delete + lease, then CDC.',
    params: { zipfS: 1.0, ttlS: 3_600, writeQps: 5_000, l0Ms: 50, invalidation: 'delete', cDb: 20_000 },
    state: { qps: 100_000, failedNodeIds: [], partitioned: false },
  },
];
