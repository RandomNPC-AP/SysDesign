/**
 * "Shard Ring Lab" model (spec §2). Pure and deterministic: the same params + canvas state always
 * produce the same output. All randomness is mulberry32(seed).
 *
 * Invariant: nothing returned from here contains Infinity or NaN. Utilisation is clamped at RHO_CAP for
 * latency, displayed loads clamp at 10 × C, rebalance time clamps at TIME_CEIL_S, and every number that
 * reaches a label, metric or chart goes through `finite()`.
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
import { mulberry32, zipfTop } from '../zipf.ts';

// ---------------------------------------------------------------------------
// Parameters

export type Scheme = 'mod' | 'range' | 'ch' | 'fixed';
export type Mitigation = 'none' | 'split' | 'salt';
export type KeyPattern = 'random' | 'time';
export type PartitionKey = 'entity' | 'tenant';
export type IndexMode = 'local' | 'global';
export type PartitionCount = '64' | '256' | '1024';

export interface SimParams {
  scheme: Scheme;
  /** N, 2–12 */
  nodeCount: number;
  /** N before the last change; equal to N when nothing changed */
  prevN: number;
  /** Partition-map epoch; increments on each N change */
  epoch: number;
  /** Zipf s, 0–1.5 */
  zipfS: number;
  mitigation: Mitigation;
  /** Virtual nodes per node V (consistent hash) */
  vnodes: number;
  /** Logical partitions P (fixed partitions) */
  partitions: PartitionCount;
  keyPattern: KeyPattern;
  partitionKey: PartitionKey;
  /** 0.01–0.6 (tenant_id mode) */
  whaleShare: number;
  /** 0–1 */
  writeFraction: number;
  /** Salt factor k, 2–32 */
  saltK: number;
  /** Fraction of a salted tenant's reads that fan out to all k sub-keys, 0–0.5 */
  tenantWideShare: number;
  /** Shard capacity C, ops/s */
  capacity: number;
  /** Dataset size D, GB */
  datasetGB: number;
  /** Migration throttle, MB/s per stream */
  throttleMBs: number;
  /** Routing-map propagation delay, s */
  propS: number;
  index: IndexMode;
  boundedLoad: boolean;
  /** Bounded-load factor c, 1.10–2.00 */
  boundedC: number;
}

export const DEFAULT_PARAMS: SimParams = {
  scheme: 'ch',
  nodeCount: 8,
  prevN: 8,
  epoch: 1,
  zipfS: 0.8,
  mitigation: 'none',
  vnodes: 128,
  partitions: '256',
  keyPattern: 'random',
  partitionKey: 'entity',
  whaleShare: 0.3,
  writeFraction: 0.3,
  saltK: 8,
  tenantWideShare: 0.1,
  capacity: 25_000,
  datasetGB: 4_000,
  throttleMBs: 200,
  propS: 5,
  index: 'local',
  boundedLoad: false,
  boundedC: 1.25,
};

export const QPS_CONTROL = { min: 10_000, max: 2_000_000, step: 10_000, initial: 100_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

export const VNODE_STEPS = [1, 2, 4, 8, 16, 32, 64, 128, 256] as const;
export const MIN_N = 2;
export const MAX_N = 12;

// ---------------------------------------------------------------------------
// Constants (spec §2.5, indicative)

export const K = {
  KEYS: 1_000_000,
  TENANTS: 10_000,
  TOP: 64,
  BASE_MS: 2,
  RHO_CAP: 0.98,
  LAT_CEIL_MS: 100, // BASE_MS / (1 − RHO_CAP)
  SAMPLE: 20_000,
  TIME_CEIL_S: 7 * 86_400,
  HOT_TAU: 0.25,
} as const;

export const SCHEME_LABEL: Record<Scheme, string> = {
  mod: 'mod-N',
  range: 'Range',
  ch: 'Consistent hash',
  fixed: 'Fixed partitions',
};

// ---------------------------------------------------------------------------
// Helpers

export function finite(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export { mulberry32 };

/** First output of mulberry32(seed): a deterministic hash of `seed` into [0, 1). */
const h1 = (seed: number) => mulberry32(seed)();

/** 12.3k / 1.20M / 850 */
export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  return v.toFixed(0);
}

/** Load for display, clamped at 10 × C. */
export function fmtLoad(load: number, cap: number): string {
  const v = finite(load);
  if (v >= 10 * cap) return `>${fmtRate(10 * cap)} (>10× capacity)`;
  return fmtRate(v);
}

/** Fraction → percent string, clamped to [0, 100] unless `allowOver`. */
export function fmtPct(f: number, digits = 1, allowOver = false): string {
  const v = finite(f) * 100;
  const c = allowOver ? Math.max(0, v) : clamp(v, 0, 100);
  if (c === 0) return '0%';
  return `${c.toFixed(c >= 100 ? 0 : digits)}%`;
}

export function fmtBytesGB(gb: number): string {
  const v = Math.max(0, finite(gb));
  if (v >= 1000) return `${(v / 1000).toFixed(1)} TB`;
  if (v >= 10) return `${Math.round(v)} GB`;
  return `${v.toFixed(1)} GB`;
}

export function fmtDuration(s: number, capped: boolean): string {
  if (capped) return '>7 d';
  const v = Math.max(0, finite(s));
  if (v < 60) return `${Math.round(v)} s`;
  if (v < 3600) return `${Math.round(v / 60)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}

function tone(v: number, ok: number, warn: number): MetricTone {
  return v < ok ? 'ok' : v < warn ? 'warn' : 'bad';
}

export const shardId = (n: number) => `s${n}`;

// ---------------------------------------------------------------------------
// Zipf popularity (spec §2.5)

export interface Popularity {
  /** p[r − 1] for r = 1..TOP */
  p: number[];
  tailMass: number;
  keys: number;
}

function zipf(s: number, keys: number): Popularity {
  return { ...zipfTop(s, keys, K.TOP), keys };
}

export function popularity(params: Pick<SimParams, 'zipfS' | 'partitionKey' | 'whaleShare'>): Popularity {
  if (params.partitionKey === 'entity') return zipf(params.zipfS, K.KEYS);
  const z = zipf(params.zipfS, K.TENANTS);
  const w = clamp(params.whaleShare, 0, 1);
  const rest = Math.max(1e-9, 1 - z.p[0]);
  const p = [w, ...z.p.slice(1).map((v) => ((1 - w) * v) / rest)];
  return { p, tailMass: Math.max(0, ((1 - w) * z.tailMass) / rest), keys: K.TENANTS };
}

// ---------------------------------------------------------------------------
// Ownership maps (spec §2.5 "Owner function")

export interface Arc {
  start: number;
  end: number;
  owner: number;
}

export interface OwnerMap {
  owner: (u: number) => number;
  /** Ownership share per alive shard number */
  share: Map<number, number>;
  /** Consistent hash only: merged arcs on [0, 1) for the ownership strip */
  arcs?: Arc[];
  /** Consistent hash only: distinct nodes in ring order starting at position u */
  walk?: (u: number) => number[];
  /** Consistent hash only: alive nodes ordered by first token, for spill */
  ringOrder?: number[];
}

const fixedCache = new Map<string, number[]>();

/** Incremental, minimal-movement partition → node assignment for nodes 1..n (spec §2.5). */
export function fixedAssign(P: number, n: number): number[] {
  const key = `${P}:${n}`;
  const hit = fixedCache.get(key);
  if (hit) return hit;
  const a: number[] = new Array<number>(P).fill(1);
  const counts = [0, P];
  for (let m = 2; m <= n; m++) {
    counts[m] = 0;
    for (;;) {
      let max = 1;
      for (let i = 2; i < m; i++) if (counts[i] > counts[max]) max = i;
      if (counts[max] - counts[m] <= 1) break;
      const idx = a.lastIndexOf(max);
      a[idx] = m;
      counts[max]--;
      counts[m]++;
    }
  }
  fixedCache.set(key, a);
  return a;
}

/** `all` = shard numbers 1..N in the map; `alive` = those not failed. alive must be non-empty. */
export function buildMap(scheme: Scheme, N: number, alive: number[], V: number, P: number): OwnerMap {
  const share = new Map<number, number>();
  for (const n of alive) share.set(n, 0);

  if (scheme === 'mod') {
    for (const n of alive) share.set(n, 1 / alive.length);
    return { owner: (u) => alive[Math.floor(u * 2 ** 32) % alive.length], share };
  }

  if (scheme === 'range') {
    const aliveSet = new Set(alive);
    const rangeOwner: number[] = [];
    for (let i = 0; i < N; i++) {
      let o = -1;
      for (let j = i; j < N && o < 0; j++) if (aliveSet.has(j + 1)) o = j + 1;
      for (let j = i - 1; j >= 0 && o < 0; j--) if (aliveSet.has(j + 1)) o = j + 1;
      rangeOwner.push(o);
      share.set(o, (share.get(o) ?? 0) + 1 / N);
    }
    return { owner: (u) => rangeOwner[clamp(Math.floor(u * N), 0, N - 1)], share };
  }

  if (scheme === 'fixed') {
    const base = fixedAssign(P, N);
    const aliveSet = new Set(alive);
    let rr = 0;
    const assign = base.map((n) => (aliveSet.has(n) ? n : alive[rr++ % alive.length]));
    for (const n of assign) share.set(n, (share.get(n) ?? 0) + 1 / P);
    return { owner: (u) => assign[clamp(Math.floor(u * P), 0, P - 1)], share };
  }

  // Consistent hash with V tokens per alive node.
  const tokens: { t: number; n: number }[] = [];
  for (const n of alive) for (let v = 0; v < V; v++) tokens.push({ t: h1(n * 1000 + v), n });
  tokens.sort((x, y) => x.t - y.t || x.n - y.n);
  const T = tokens.length;
  const firstAtOrAfter = (u: number) => {
    let lo = 0;
    let hi = T;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tokens[mid].t < u) lo = mid + 1;
      else hi = mid;
    }
    return lo === T ? 0 : lo;
  };
  const rawArcs: Arc[] = [];
  for (let k = 0; k < T; k++) {
    const prev = k === 0 ? tokens[T - 1].t - 1 : tokens[k - 1].t;
    const width = tokens[k].t - prev;
    share.set(tokens[k].n, (share.get(tokens[k].n) ?? 0) + width);
    if (k === 0) {
      rawArcs.push({ start: 0, end: tokens[0].t, owner: tokens[0].n });
    } else {
      rawArcs.push({ start: tokens[k - 1].t, end: tokens[k].t, owner: tokens[k].n });
    }
  }
  rawArcs.push({ start: tokens[T - 1].t, end: 1, owner: tokens[0].n });
  const arcs: Arc[] = [];
  for (const a of rawArcs) {
    const last = arcs[arcs.length - 1];
    if (last && last.owner === a.owner) last.end = a.end;
    else arcs.push({ ...a });
  }
  const firstToken = new Map<number, number>();
  for (const tk of tokens) if (!firstToken.has(tk.n)) firstToken.set(tk.n, tk.t);
  const ringOrder = [...alive].sort((x, y) => (firstToken.get(x) ?? 0) - (firstToken.get(y) ?? 0));
  return {
    owner: (u) => tokens[firstAtOrAfter(u)].n,
    share,
    arcs,
    ringOrder,
    walk: (u) => {
      const out: number[] = [];
      const seen = new Set<number>();
      const start = firstAtOrAfter(u);
      for (let i = 0; i < T && out.length < alive.length; i++) {
        const n = tokens[(start + i) % T].n;
        if (!seen.has(n)) {
          seen.add(n);
          out.push(n);
        }
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Rebalance (spec §2.5 "Rebalance metrics"); depends on params only

export interface Rebalance {
  from: number;
  to: number;
  hypothetical: boolean;
  movedFrac: number;
  movedGB: number;
  streams: number;
  seconds: number;
  capped: boolean;
  touched: number[];
  closedForm: string;
}

function computeRebalance(p: SimParams): Rebalance {
  const from = p.prevN;
  const hypothetical = p.prevN === p.nodeCount;
  const to = hypothetical ? p.prevN + 1 : p.nodeCount;
  const d = to - from;
  const V = p.vnodes;
  const P = Number(p.partitions);
  let movedFrac: number;
  let touched: number[];

  if (p.scheme === 'range') {
    // Dynamic split/merge: each added node takes the upper half of the hottest range; a removed node's range
    // merges into its neighbour. (The steady-state load model still draws N equal ranges.)
    if (d > 0) {
      movedFrac = Math.min(0.5, d / (2 * from));
      touched = [...Array.from({ length: Math.min(d, from) }, (_, i) => from - i), ...range(from + 1, to)];
    } else {
      movedFrac = Math.min(1, -d / from);
      touched = [...range(to + 1, from), ...Array.from({ length: Math.min(-d, to) }, (_, i) => to - i)];
    }
  } else {
    const a = buildMap(p.scheme, from, range(1, from), V, P);
    const b = buildMap(p.scheme, to, range(1, to), V, P);
    let moved = 0;
    const touchedSet = new Set<number>();
    for (let j = 0; j < K.SAMPLE; j++) {
      const u = h1(900_000 + j);
      const oa = a.owner(u);
      const ob = b.owner(u);
      if (oa !== ob) {
        moved++;
        touchedSet.add(oa);
        touchedSet.add(ob);
      }
    }
    movedFrac = moved / K.SAMPLE;
    touched = [...touchedSet].sort((x, y) => x - y);
  }

  let streams: number;
  if (p.scheme === 'mod') streams = Math.min(from, to);
  else if (p.scheme === 'range') streams = 1;
  else if (p.scheme === 'ch') streams = d > 0 ? d : Math.min(from - 1, V);
  else streams = d > 0 ? d : from - 1;
  streams = Math.max(1, streams);

  const movedGB = movedFrac * p.datasetGB;
  const raw = (movedGB * 1000) / (Math.max(1, p.throttleMBs) * streams);
  const capped = raw >= K.TIME_CEIL_S;
  const closedForm =
    p.scheme === 'mod'
      ? `closed form ≈ 1 − 1/N' = ${fmtPct(1 - 1 / to)} on add`
      : p.scheme === 'ch'
        ? `closed form ≈ 1/N' = ${fmtPct(1 / to)} on add`
        : p.scheme === 'fixed'
          ? `closed form = moved partitions / P ≈ 1/N' = ${fmtPct(1 / to)} on add`
          : 'range split: the new node takes the upper half of the hottest range';
  return {
    from,
    to,
    hypothetical,
    movedFrac: clamp(finite(movedFrac), 0, 1),
    movedGB: finite(movedGB),
    streams,
    seconds: Math.min(K.TIME_CEIL_S, finite(raw, K.TIME_CEIL_S)),
    capped,
    touched,
    closedForm,
  };
}

function range(a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

// ---------------------------------------------------------------------------
// Load model

export interface ShardRow {
  n: number;
  id: string;
  failed: boolean;
  share: number;
  load: number;
  util: number;
  latMs: number;
  health: NodeHealth;
}

export interface SaltedKey {
  rank: number;
  keyLoad: number;
  perSubWrites: number;
  /** Distinct shards holding at least one sub-key */
  shards: number;
  amp: number;
}

export interface Model {
  params: SimParams;
  qps: number;
  N: number;
  alive: number[];
  noCapacity: boolean;
  rows: ShardRow[];
  totalLoad: number;
  maxLoad: number;
  hottest: ShardRow | null;
  imbalance: number;
  throttled: number;
  p99Ms: number;
  p99Saturated: boolean;
  readAmp: number;
  rangeFanout: number;
  localIndexFanout: number;
  pSlowShard: number;
  globalIndexHotLoad: number;
  topShare: number;
  rebalance: Rebalance;
  utilDuringRebalance: number;
  migrationTax: number;
  redirects: number;
  arcs?: Arc[];
  ownershipMin: number;
  ownershipMax: number;
  events: string[];
}

interface Placed {
  loads: Map<number, number>;
  /** Hottest single key (or sub-key) placed on each shard */
  keyMax: Map<number, { rank: number; load: number }>;
  appendShard: number | null;
  appendLoad: number;
  issued: number;
  salted: SaltedKey[];
  unplaceable: number[];
  isolated: { shard: number; rank: number; floor: number }[];
}

function waterfill(amount: number, ids: number[], loads: Map<number, number>) {
  if (amount <= 0 || ids.length === 0) return;
  const sorted = ids.map((id) => loads.get(id) ?? 0).sort((a, b) => a - b);
  let remaining = amount;
  let level = sorted[0];
  for (let i = 0; i < sorted.length; i++) {
    const next = i + 1 < sorted.length ? sorted[i + 1] : Number.POSITIVE_INFINITY;
    const width = i + 1;
    const need = (next - level) * width;
    if (need >= remaining) {
      level += remaining / width;
      remaining = 0;
      break;
    }
    remaining -= need;
    level = next;
  }
  for (const id of ids) if ((loads.get(id) ?? 0) < level) loads.set(id, level);
}

function place(p: SimParams, qps: number, alive: number[], map: OwnerMap, pop: Popularity): Placed {
  const C = p.capacity;
  const wf = clamp(p.writeFraction, 0, 1);
  const reads = qps * (1 - wf);
  const writes = qps * wf;
  const time = p.scheme === 'range' && p.keyPattern === 'time';

  interface Item {
    rank: number;
    load: number;
    u: number;
  }
  const items: Item[] = [];
  const salted: SaltedKey[] = [];
  for (let r = 1; r <= K.TOP; r++) {
    const pr = pop.p[r - 1];
    const u = time ? 1 - r / pop.keys : h1(r);
    const full = qps * pr;
    if (p.mitigation === 'salt' && full > K.HOT_TAU * C) {
      const k = p.saltK;
      const w = time ? 0 : (writes * pr) / k;
      // Point traffic hits one sub-key; fan-out reads gather every sub-key with one multi-get per shard
      // that holds any of them (entity mode: all reads; tenant mode: only tenant-wide queries).
      const fanShare = p.partitionKey === 'entity' ? 1 : p.tenantWideShare;
      const point = w + (reads * pr * (1 - fanShare)) / k;
      const fan = reads * pr * fanShare;
      const groups = new Map<number, { u: number; count: number }>();
      for (let j = 0; j < k; j++) {
        const su = h1(r * 7919 + j);
        const o = map.owner(su);
        const g = groups.get(o);
        if (g) g.count++;
        else groups.set(o, { u: su, count: 1 });
      }
      let issued = 0;
      for (const g of groups.values()) {
        const load = g.count * point + fan;
        items.push({ rank: r, load, u: g.u });
        issued += load;
      }
      salted.push({
        rank: r,
        keyLoad: full,
        perSubWrites: w,
        shards: groups.size,
        amp: issued / Math.max(1e-9, time ? reads * pr : full),
      });
    } else {
      items.push({ rank: r, load: time ? reads * pr : full, u });
    }
  }
  const tailLoad = (time ? reads : qps) * pop.tailMass;

  const loads = new Map<number, number>();
  const keyMax = new Map<number, { rank: number; load: number }>();
  for (const n of alive) loads.set(n, 0);
  const addKey = (n: number, it: Item) => {
    loads.set(n, (loads.get(n) ?? 0) + it.load);
    const cur = keyMax.get(n);
    if (!cur || it.load > cur.load) keyMax.set(n, { rank: it.rank, load: it.load });
  };
  const unplaceable: number[] = [];

  const bounded = p.boundedLoad && p.scheme === 'ch' && map.walk && map.ringOrder;
  if (bounded) {
    const total = items.reduce((s, it) => s + it.load, 0) + tailLoad;
    const cap = (p.boundedC * total) / alive.length;
    for (const it of items) {
      const candidates = map.walk!(it.u);
      const fit = candidates.find((n) => (loads.get(n) ?? 0) + it.load <= cap);
      if (fit === undefined) {
        addKey(candidates[0] ?? map.owner(it.u), it);
        if (!unplaceable.includes(it.rank)) unplaceable.push(it.rank);
      } else addKey(fit, it);
    }
    for (const n of alive) loads.set(n, (loads.get(n) ?? 0) + tailLoad * (map.share.get(n) ?? 0));
    const order = map.ringOrder!;
    for (let step = 0; step < 2 * order.length; step++) {
      const n = order[step % order.length];
      const next = order[(step + 1) % order.length];
      const excess = (loads.get(n) ?? 0) - cap;
      if (excess > 0 && next !== n) {
        loads.set(n, cap);
        loads.set(next, (loads.get(next) ?? 0) + excess);
      }
    }
  } else {
    for (const it of items) addKey(map.owner(it.u), it);
    for (const n of alive) loads.set(n, (loads.get(n) ?? 0) + tailLoad * (map.share.get(n) ?? 0));
  }

  let appendShard: number | null = null;
  let appendLoad = 0;
  if (time) {
    appendShard = map.owner(1 - 1e-12);
    appendLoad = writes;
    loads.set(appendShard, (loads.get(appendShard) ?? 0) + writes);
  }

  const isolated: Placed['isolated'] = [];
  if (p.mitigation === 'split') {
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      const hot = [...alive].sort((a, b) => (loads.get(b) ?? 0) - (loads.get(a) ?? 0));
      for (const n of hot) {
        const load = loads.get(n) ?? 0;
        if (load <= 0.8 * C) continue;
        const km = keyMax.get(n);
        const floor = (km?.load ?? 0) + (n === appendShard ? appendLoad : 0);
        const movable = load - floor;
        if (movable <= 1e-6 * Math.max(1, load)) continue;
        loads.set(n, floor);
        waterfill(movable, alive, loads);
        if (km && !isolated.some((x) => x.shard === n)) isolated.push({ shard: n, rank: km.rank, floor });
        changed = true;
      }
      if (!changed) break;
    }
  }

  let issued = 0;
  for (const v of loads.values()) issued += v;
  return { loads, keyMax, appendShard, appendLoad, issued, salted, unplaceable, isolated };
}

function latency(util: number): number {
  return K.BASE_MS / (1 - Math.min(Math.max(0, util), K.RHO_CAP));
}

function healthOf(util: number): NodeHealth {
  return util >= 1 ? 'critical' : util >= 0.8 ? 'degraded' : 'healthy';
}

/** Builds the model for one canvas state. */
function compute(p: SimParams, s: CanvasSimState, reb: Rebalance, pop: Popularity): Model {
  const N = p.nodeCount;
  const C = Math.max(5_000, p.capacity);
  const qps = Math.max(0, finite(s.qps));
  const failed = new Set(s.failedNodeIds);
  const all = range(1, N);
  const alive = all.filter((n) => !failed.has(shardId(n)));
  const events: string[] = [];
  const topShare = p.partitionKey === 'tenant' ? p.whaleShare : pop.p[0];
  const tax = Math.min(0.5, p.throttleMBs / 2000);

  const base: Model = {
    params: p,
    qps,
    N,
    alive,
    noCapacity: alive.length === 0,
    rows: [],
    totalLoad: 0,
    maxLoad: 0,
    hottest: null,
    imbalance: 1,
    throttled: 0,
    p99Ms: 0,
    p99Saturated: false,
    readAmp: 1,
    rangeFanout: p.scheme === 'range' ? 1 : alive.length,
    localIndexFanout: alive.length,
    pSlowShard: 1 - 0.99 ** alive.length,
    globalIndexHotLoad: qps * p.writeFraction * topShare,
    topShare,
    rebalance: reb,
    utilDuringRebalance: 0,
    migrationTax: tax,
    redirects: 0,
    ownershipMin: 0,
    ownershipMax: 0,
    events,
  };

  if (alive.length === 0) {
    base.rows = all.map((n) => ({
      n,
      id: shardId(n),
      failed: true,
      share: 0,
      load: 0,
      util: 0,
      latMs: 0,
      health: 'down' as NodeHealth,
    }));
    base.throttled = 1;
    events.push('All shards down: no owner for any key.');
    return base;
  }

  const map = buildMap(p.scheme, N, alive, p.vnodes, Number(p.partitions));
  const placed = place(p, qps, alive, map, pop);

  const rows: ShardRow[] = all.map((n) => {
    if (failed.has(shardId(n))) {
      return { n, id: shardId(n), failed: true, share: 0, load: 0, util: 0, latMs: 0, health: 'down' };
    }
    const load = finite(placed.loads.get(n) ?? 0);
    const util = load / C;
    return {
      n,
      id: shardId(n),
      failed: false,
      share: finite(map.share.get(n) ?? 0),
      load,
      util,
      latMs: latency(util),
      health: healthOf(util),
    };
  });
  const aliveRows = rows.filter((r) => !r.failed);
  const total = aliveRows.reduce((a, r) => a + r.load, 0);
  const hottest = aliveRows.reduce((a, r) => (r.load > a.load ? r : a), aliveRows[0]);
  const mean = total / aliveRows.length;
  const over = aliveRows.reduce((a, r) => a + Math.max(0, r.load - C), 0);

  // p99: walk shards from slowest, accumulating traffic share until 1%.
  let p99Ms: number = K.BASE_MS;
  let p99Saturated = false;
  if (total > 0) {
    const bySlow = [...aliveRows].sort((a, b) => b.latMs - a.latMs);
    let cum = 0;
    for (const r of bySlow) {
      cum += r.load / total;
      if (cum >= 0.01) {
        p99Ms = r.latMs;
        p99Saturated = r.util >= 1;
        break;
      }
    }
  }

  const shares = aliveRows.map((r) => r.share);
  base.rows = rows;
  base.totalLoad = total;
  base.maxLoad = hottest.load;
  base.hottest = hottest;
  base.imbalance = total > 0 ? hottest.load / Math.max(1e-9, mean) : 1;
  base.throttled = clamp(over / Math.max(1, total), 0, 1);
  base.p99Ms = Math.min(K.LAT_CEIL_MS, finite(p99Ms, K.LAT_CEIL_MS));
  base.p99Saturated = p99Saturated;
  base.readAmp = qps > 0 ? Math.max(1, placed.issued / qps) : 1;
  base.arcs = map.arcs;
  base.ownershipMin = Math.min(...shares);
  base.ownershipMax = Math.max(...shares);

  const touchedAlive = aliveRows.filter((r) => reb.touched.includes(r.n));
  base.utilDuringRebalance = touchedAlive.reduce((a, r) => Math.max(a, r.load / (C * (1 - tax))), 0);
  base.redirects = reb.hypothetical ? 0 : Math.min(qps, qps * reb.movedFrac);

  // ---- events (spec §2.7) -------------------------------------------------
  if (p.scheme === 'mod' && !reb.hypothetical) {
    events.push(
      `mod-N: changing N from ${reb.from} to ${reb.to} remapped ${fmtPct(reb.movedFrac)} of keys. Only keys with h mod ${reb.from} = h mod ${reb.to} stayed. In a cache tier that is a ${fmtPct(reb.movedFrac, 0)} cold-miss wave hitting the database (stampede mechanics: M03).`,
    );
  }
  if (!reb.hypothetical && p.propS > 0) {
    events.push(
      `Routing map is ${p.propS}s stale: ~${fmtRate(base.redirects)}/s requests will hit the old owner and need a redirect (MOVED/ASK-style).`,
    );
  }

  const time = p.scheme === 'range' && p.keyPattern === 'time';
  if (time && placed.appendShard !== null) {
    events.push(
      `Time-ordered keys: all ${fmtRate(placed.appendLoad)}/s writes target the newest range (${shardId(placed.appendShard)}).`,
    );
    if (p.mitigation === 'split') {
      events.push(
        'Split moved the boundary, but new keys still append to the last range ("line of heat"); splitting cannot fix a monotonic key.',
      );
    }
    if (p.mitigation === 'salt') {
      events.push(
        'Salting spreads hot keys, not the append stream: new keys still sort last. The fix is a hashed or bucketed key prefix (bucket#time), which is the same as leaving range placement.',
      );
    }
  }

  // Celebrity: a single key (or sub-key) larger than one shard.
  for (const r of aliveRows) {
    const km = placed.keyMax.get(r.n);
    if (km && km.load >= C && p.mitigation !== 'split') {
      events.push(
        `${r.id} is at ${fmtPct(r.util, 0, true)}: key #${km.rank} alone is ${fmtRate(km.load)}/s, more than one shard's capacity. More shards will not help; split the key's writes or serve its reads from cache/replicas.`,
      );
    }
  }

  for (const iso of placed.isolated) {
    if (iso.floor >= 0.8 * C) {
      events.push(
        `Split hot partition isolated key #${iso.rank} on ${shardId(iso.shard)}, but a single key cannot be split further (floor = ${fmtRate(iso.floor)}/s).`,
      );
    }
  }

  for (const sk of placed.salted.slice(0, 3)) {
    const readsTouch =
      p.partitionKey === 'entity'
        ? `every read now gathers all ${p.saltK} sub-keys from ${sk.shards} shards`
        : `point reads hit one sub-key, while the ${fmtPct(p.tenantWideShare, 0)} of reads that are tenant-wide queries gather from ${sk.shards} shards`;
    events.push(
      `Salting key #${sk.rank} by ${p.saltK}: writes per sub-key ${fmtRate(sk.perSubWrites)}/s, but ${readsTouch} (read amplification ${sk.amp.toFixed(1)}×).`,
    );
  }
  if (placed.salted.length > 3) events.push(`…and ${placed.salted.length - 3} more keys salted.`);

  if (p.partitionKey === 'tenant') {
    const whaleShard = [...placed.keyMax.entries()].find(([, v]) => v.rank === 1)?.[0];
    if (whaleShard !== undefined && p.mitigation !== 'salt') {
      events.push(
        `Whale tenant = ${fmtPct(p.whaleShare, 0)} of traffic = ${fmtRate(qps * p.whaleShare)}/s on ${shardId(whaleShard)}. Single-tenant transactions are now impossible to keep on one shard if you split it.`,
      );
    }
  }

  if (p.scheme === 'ch' && base.ownershipMax / Math.max(1e-9, base.ownershipMin) > 1.5) {
    events.push(
      `Consistent hash with V=${p.vnodes}: ownership ranges from ${fmtPct(base.ownershipMin)} to ${fmtPct(base.ownershipMax)}. Raise vnodes to smooth it.`,
    );
  }

  // V ≤ 2 cascade: compare against the same scheme with no failures.
  if (p.scheme === 'ch' && p.vnodes <= 2 && failed.size > 0) {
    const fullMap = buildMap('ch', N, all, p.vnodes, Number(p.partitions));
    const before = place(p, qps, all, fullMap, pop).loads;
    for (const f of all.filter((n) => failed.has(shardId(n)))) {
      // The successor that gained most of f's arc.
      let succ = -1;
      let gain = 0;
      for (const r of aliveRows) {
        const g = r.share - (fullMap.share.get(r.n) ?? 0);
        if (g > gain) {
          gain = g;
          succ = r.n;
        }
      }
      const row = aliveRows.find((r) => r.n === succ);
      if (row) {
        const x = row.load / Math.max(1, before.get(succ) ?? 0);
        events.push(
          `${shardId(f)} failed with V=${p.vnodes}: its whole arc moved to ${row.id}, whose load rose ${x.toFixed(1)}×${row.util >= 1 ? ' (cascade risk)' : ` (now ${fmtPct(row.util, 0, true)})`}.`,
        );
      }
      break;
    }
  }

  if (placed.unplaceable.length > 0) {
    events.push(
      `Bounded loads: key #${placed.unplaceable[0]} alone exceeds the cap c × mean, so it stays on its owner.`,
    );
  }
  if (p.boundedLoad && p.scheme === 'ch') {
    events.push(
      "Bounded loads assumes any node can serve any key (stateless or cache tier). A database can't do this without moving the data.",
    );
  }

  if (p.index === 'global') {
    events.push(
      `Global index on a low-cardinality attribute: hottest index partition = ${fmtRate(base.globalIndexHotLoad)}/s writes.`,
    );
  }

  if (base.throttled > 0 && hottest.util >= 1 && !events.some((e) => e.startsWith(hottest.id))) {
    events.push(
      `${hottest.id} is over capacity (${fmtPct(hottest.util, 0, true)}): ${fmtPct(1 - C / hottest.load)} of its requests are throttled while the mean shard is at ${fmtPct(mean / C, 0, true)}.`,
    );
  }

  return base;
}

// ---------------------------------------------------------------------------
// Canvas wiring

export function nodesFor(N: number): CanvasNode[] {
  const nodes: CanvasNode[] = [
    { id: 'client', label: 'Clients', kind: 'client', x: 6, y: 50, failable: false },
    { id: 'router', label: 'Request router', kind: 'lb', x: 28, y: 50, failable: false },
    { id: 'pmap', label: 'Partition map', kind: 'storage', x: 28, y: 12, failable: false },
  ];
  for (let i = 1; i <= N; i++) {
    const col2 = i > 6;
    nodes.push({
      id: shardId(i),
      label: shardId(i),
      kind: 'db',
      x: col2 ? 86 : 62,
      y: 8 + ((col2 ? i - 7 : i - 1) * 16.8),
      failable: true,
    });
  }
  return nodes;
}

export function edgesFor(N: number): CanvasEdge[] {
  const edges: CanvasEdge[] = [
    { id: 'e-client', from: 'client', to: 'router' },
    { id: 'e-pmap', from: 'pmap', to: 'router', async: true },
  ];
  for (let i = 1; i <= N; i++) edges.push({ id: `e-s${i}`, from: 'router', to: shardId(i) });
  return edges;
}

export const GROUPS: CanvasGroup[] = [{ id: 'tier', label: 'storage tier', x: 52, y: 1, w: 46, h: 98 }];

export function schemeSublabel(p: SimParams): string {
  if (p.scheme === 'ch') return `consistent hash · ${p.vnodes} vnodes${p.boundedLoad ? ` · c=${p.boundedC.toFixed(2)}` : ''}`;
  if (p.scheme === 'fixed') return `fixed · P=${p.partitions}`;
  if (p.scheme === 'range') return `range · ${p.keyPattern === 'time' ? 'time-ordered' : 'random ids'}`;
  return 'hash mod N';
}

function toResult(m: Model): SimulationResult {
  const p = m.params;
  const C = p.capacity;
  const nodes: Record<string, Partial<NodeStatus>> = {
    client: { health: 'healthy', note: `${fmtRate(m.qps)} ops/s` },
    router: { health: m.noCapacity ? 'critical' : 'healthy', note: schemeSublabel(p) },
    pmap: { health: 'healthy', note: `epoch ${p.epoch}` },
  };
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-client': { state: m.qps > 0 ? 'active' : 'idle', label: `${fmtRate(m.qps)}/s` },
    'e-pmap': {
      state: 'active',
      label: `map v${p.epoch}${!m.rebalance.hypothetical && p.propS > 0 ? ` · stale ${p.propS}s` : ''}`,
    },
  };
  for (const r of m.rows) {
    if (r.failed) {
      nodes[r.id] = { health: 'down' };
      edges[`e-${r.id}`] = { state: 'severed' };
      continue;
    }
    nodes[r.id] = {
      health: r.health,
      utilization: finite(r.util),
      note: r.util >= 1 ? `throttling ${fmtPct(1 - C / r.load)}` : `${fmtPct(r.share)} · ${fmtLoad(r.load, C)}/s`,
    };
    edges[`e-${r.id}`] = { state: r.load > 0 ? 'active' : 'idle', label: `${fmtLoad(r.load, C)}/s` };
  }

  if (m.noCapacity) {
    return {
      nodes,
      edges,
      events: m.events,
      metrics: [
        { label: 'Max / mean load', value: '—', tone: 'bad' },
        { label: 'Hottest shard', value: '—', tone: 'bad' },
        { label: 'Throttled', value: '100% (no shards alive)', tone: 'bad' },
        { label: 'Client p99', value: '—', tone: 'bad' },
        { label: 'Keys moved (last change)', value: '—', tone: 'neutral' },
        { label: 'Read amplification', value: '—', tone: 'neutral' },
        { label: 'Range-scan fan-out', value: '—', tone: 'neutral' },
      ],
    };
  }

  const reb = m.rebalance;
  const hot = m.hottest!;
  const metrics: CanvasMetric[] = [
    {
      label: 'Max / mean load',
      value: `${m.imbalance.toFixed(2)}×`,
      tone: tone(m.imbalance, 1.25, 2),
      hint: 'Ratio of the busiest shard’s load to the average live shard (1.0× = perfectly balanced; >2× = severe skew).',
    },
    {
      label: 'Hottest shard',
      value: `${hot.id} · ${hot.util >= 10 ? '>1000% (>10× capacity)' : fmtPct(hot.util, 0, true)}`,
      tone: tone(hot.util, 0.8, 1),
      hint: 'Percentage of capacity C used by the single busiest shard. Above 80% degrades latency; above 100% throttles requests.',
    },
    {
      label: 'Throttled',
      value: fmtPct(m.throttled),
      tone: m.throttled <= 0 ? 'ok' : m.throttled < 0.01 ? 'warn' : 'bad',
      hint: 'Share of all cluster requests rejected or queued because one or more shards exceeded 100% of capacity C.',
    },
    {
      label: 'Client p99',
      value: m.p99Saturated ? '>100 ms (saturated)' : `${m.p99Ms < 10 ? m.p99Ms.toFixed(1) : Math.round(m.p99Ms)} ms`,
      tone: m.p99Saturated ? 'bad' : tone(m.p99Ms, 10, 50),
      hint: 'Estimated 99th-percentile latency across all traffic, driven by the slowest shard handling at least 1% of requests.',
    },
    {
      label: reb.hypothetical ? `Keys moved (+1 node)` : 'Keys moved (last change)',
      value: `${reb.hypothetical ? 'would move ' : ''}${fmtPct(reb.movedFrac)} · ${fmtBytesGB(reb.movedGB)} · ${fmtDuration(reb.seconds, reb.capped)}`,
      tone: reb.hypothetical ? 'neutral' : tone(reb.movedFrac, 0.2, 0.5),
      hint: `Share of keys that change owning shard on resize (sampled over ${K.SAMPLE.toLocaleString()} keys); time = moved bytes / (throttle × parallel streams). ${reb.hypothetical ? `N unchanged: previewing ${reb.from} → ${reb.to}.` : `Last resize: ${reb.from} → ${reb.to}.`} ${reb.closedForm}`,
    },
    {
      label: 'Read amplification',
      value: `${m.readAmp < 10 ? m.readAmp.toFixed(2) : m.readAmp.toFixed(1)}×`,
      tone: tone(m.readAmp, 1.2, 2),
      hint: 'Internal shard ops divided by client ops. 1.00× means 1-to-1; higher values show extra fan-out reads caused by hot-key salting.',
    },
    {
      label: 'Range-scan fan-out',
      value: m.rangeFanout === 1 ? '1' : `${m.rangeFanout} shards`,
      tone: m.rangeFanout === 1 ? 'ok' : 'warn',
      hint: 'How many shards an ordered range query (e.g. last hour of events) must hit. Only Key-range keeps this at 1; hashing scatters across all shards.',
    },
  ];
  return { nodes, edges, metrics, events: m.events };
}

/**
 * Factory memoized on params. `model(state)` caches its last result so the canvas's `simulate` and the
 * chapter's panel share one computation per state.
 */
export function makeModel(p: SimParams): (s: CanvasSimState) => Model {
  const reb = computeRebalance(p);
  const pop = popularity(p);
  let lastKey = '';
  let last: Model | null = null;
  return (s) => {
    const key = `${s.qps}|${[...s.failedNodeIds].sort().join(',')}`;
    if (last && key === lastKey) return last;
    last = compute(p, s, reb, pop);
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
    id: 'mod-n-resize',
    label: 'Resize the mod-N cache',
    blurb: 'hash % N, 8 → 9 nodes: most keys move. Then switch to Consistent hash.',
    params: { scheme: 'mod', prevN: 8, nodeCount: 9, epoch: 2, zipfS: 0.8 },
    state: { qps: 100_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'celebrity',
    label: 'Celebrity like-counter',
    blurb: 'One key needs more than a shard at any N. Split stops at the key; Salt trades writes for read fan-out.',
    params: { scheme: 'ch', vnodes: 128, nodeCount: 12, prevN: 12, zipfS: 1.2, writeFraction: 0.8 },
    state: { qps: 160_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'now-partition',
    label: "The 'now' partition",
    blurb: 'Range + time-ordered keys: every write lands on the last range.',
    params: { scheme: 'range', keyPattern: 'time', nodeCount: 8, prevN: 8, zipfS: 0.9, writeFraction: 0.5 },
    state: { qps: 120_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'whale',
    label: 'Whale workspace',
    blurb: 'tenant_id keys, one tenant at 30%: no shard can hold it.',
    params: {
      partitionKey: 'tenant',
      whaleShare: 0.3,
      scheme: 'fixed',
      partitions: '256',
      nodeCount: 8,
      prevN: 8,
    },
    state: { qps: 120_000, failedNodeIds: [], partitioned: false },
  },
];
