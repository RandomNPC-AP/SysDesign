import type {
  CanvasEdge,
  CanvasMetric,
  CanvasNode,
  CanvasSimState,
  EdgeStatus,
  MetricTone,
  NodeHealth,
  NodeStatus,
  SimulationResult,
} from '@/components/lab';

// ===========================================================================
// Fan-out Lab: pure, closed-form model (spec §2). No randomness.

export type Mode = 'push' | 'pull' | 'hybrid';
export type Entry = 'ids' | 'hydrated';

export interface SimParams {
  // primary
  mode: Mode;
  threshold: number; // celebrity threshold T (followers)
  workers: number;
  megaPost: boolean; // the largest account posts now
  // advanced
  users: number;
  activeFrac: number;
  activeOnly: boolean;
  follows: number; // m
  alpha: number;
  fMax: number;
  reads: number; // R
  timelineLen: number; // K
  entry: Entry;
  lane: boolean;
  perWorker: number;
  storeCap: number; // S
  coldPct: number; // percent
  mergeCap: number;
  candidates: number;
}

export const DEFAULT_PARAMS: SimParams = {
  mode: 'hybrid',
  threshold: 1_000_000,
  workers: 64,
  megaPost: false,
  users: 500_000_000,
  activeFrac: 0.4,
  activeOnly: true,
  follows: 200,
  alpha: 1.2,
  fMax: 100_000_000,
  reads: 200_000,
  timelineLen: 800,
  entry: 'ids',
  lane: false,
  perWorker: 10_000,
  storeCap: 20_000_000,
  coldPct: 0.5,
  mergeCap: 200,
  candidates: 500,
};

export const QPS_CONTROL = { min: 500, max: 50_000, step: 500, initial: 5_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

export const T_STEPS = [1_000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000] as const;
export const WORKER_STEPS = [4, 8, 16, 32, 64, 128, 256, 512] as const;
export const USER_STEPS = [10e6, 50e6, 100e6, 250e6, 500e6, 1e9, 2e9] as const;
export const FMAX_STEPS = [1e6, 10e6, 30e6, 100e6, 300e6] as const;
export const READ_STEPS = [10_000, 50_000, 100_000, 200_000, 500_000, 1_000_000] as const;
export const K_STEPS = [100, 200, 400, 800, 1600, 3200] as const;
export const PERWORKER_STEPS = [1_000, 2_000, 5_000, 10_000, 20_000, 50_000] as const;
export const STORE_STEPS = [5e6, 10e6, 20e6, 50e6, 100e6] as const;
export const MERGE_STEPS = [25, 50, 100, 200, 500, 1000] as const;
export const CAND_STEPS = [100, 250, 500, 1000, 2500, 5000] as const;

/** Indicative constants (spec §2.5). */
export const K = {
  PAGE: 20,
  FANOUT_PAGE: 1000,
  REPLICAS: 3,
  ID_ENTRY_B: 64,
  HYDRATED_ENTRY_B: 1064,
  RAM_USD_GB_MO: 10,
  MU_CACHE_MS: 0.5,
  MU_STORE_MS: 2.0,
  P99_ADD: 4.6,
  RHO_CAP: 0.98,
  RANK_US: 20,
  RANK_PAR: 4,
  FEED_OVERHEAD_MS: 2,
  LAG_CEIL_S: 3600,
  READ_CEIL_MS: 5000,
  MEM_CEIL_TB: 100_000,
} as const;

// ---------------------------------------------------------------------------
// Finite helpers and formatting

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** p99 of the max of k iid exponentials (large-k approximation). */
export function fanInP99(k: number, mu: number): number {
  return k <= 0 ? 0 : mu * (Math.log(Math.max(1, k)) + K.P99_ADD);
}

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(0)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return v.toFixed(0);
}

export function fmtCount(n: number): string {
  return Math.round(Math.max(0, finite(n))).toLocaleString('en-US');
}

/** Seconds; anything at the ceiling is '>1 h'. */
export function fmtS(s: number): string {
  const v = Math.max(0, finite(s, K.LAG_CEIL_S));
  if (v >= K.LAG_CEIL_S) return '>1 h';
  if (v < 100) return `${v.toFixed(1)} s`;
  return `${Math.round(v)} s`;
}

export function fmtTB(tb: number): string {
  const v = Math.max(0, finite(tb, K.MEM_CEIL_TB));
  if (v >= K.MEM_CEIL_TB) return '>100 PB';
  if (v >= 1000) return `${Math.round(v).toLocaleString('en-US')} TB`;
  return `${v.toFixed(1)} TB`;
}

export function fmtUsd(x: number): string {
  const v = Math.max(0, finite(x));
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}k`;
  return `$${Math.round(v)}`;
}

export function fmtFollowers(n: number): string {
  if (n >= 1e9) return `${n / 1e9}B`;
  if (n >= 1e6) return `${n / 1e6}M`;
  if (n >= 1e3) return `${n / 1e3}k`;
  return String(n);
}

const pct = (f: number, d = 0) => `${(finite(f) * 100).toFixed(d)}%`;
const pctUtil = (f: number) => `${Math.round(clamp(finite(f, 9.99), 0, 9.99) * 100)}%`;
const tone = (v: number, ok: number, warn: number): MetricTone => (v <= ok ? 'ok' : v <= warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// Follower distribution (spec §2.5 step 1)

export function celebShare(p: SimParams, mode: Mode, T: number): number {
  if (mode === 'push') return 0;
  if (mode === 'pull') return 1;
  const a1 = Math.max(0.05, p.alpha - 1);
  const xm = (p.follows * (p.alpha - 1)) / p.alpha;
  const tailE = (x: number) => Math.pow(xm / x, a1);
  if (T <= xm) return 1;
  if (T > p.fMax) return 0;
  const denom = 1 - tailE(p.fMax);
  return denom <= 0 ? 0 : clamp((tailE(T) - tailE(p.fMax)) / denom, 0, 1);
}

// ---------------------------------------------------------------------------
// Model

export interface Burst {
  B: number;
  normalFifo: number;
  megaFifo: number;
  clears: number;
  normalLane: number;
  megaLane: number;
}

export interface Model {
  params: SimParams;
  qps: number;
  failed: Record<string, boolean>;
  s: number;
  celebAccounts: number;
  cacheFrac: number;
  W: number;
  Wcap: number;
  rhoF: number;
  workersStalled: boolean;
  baseLag: number;
  megaPushed: boolean;
  burst: Burst;
  burstActive: boolean;
  normalLag: number;
  megaDelivered: number;
  megaLabel: string;
  kSrc: number;
  coverage: number;
  cEff: number;
  rebuildK: number;
  hydrate: number;
  L: number;
  rhoS: number;
  saturated: boolean;
  warmMs: number;
  coldMs: number;
  rankMs: number;
  readP99: number;
  unavailable: boolean;
  celebMissing: boolean;
  timelinesCached: number;
  memTB: number;
  memCostMo: number;
  exposure: number;
  hotKeyQps: number;
  events: string[];
}

function burstFor(B: number, Wcap: number, W: number, base: number): Burst {
  const spare = Wcap - W;
  const cl = (x: number) => clamp(finite(x, K.LAG_CEIL_S), 0, K.LAG_CEIL_S);
  if (Wcap <= 0 || B <= 0) {
    const v = B > 0 ? K.LAG_CEIL_S : 0;
    return { B, normalFifo: B > 0 ? K.LAG_CEIL_S : base, megaFifo: v, clears: v, normalLane: base, megaLane: v };
  }
  return {
    B,
    normalFifo: cl(Math.max(base, B / Wcap)),
    megaFifo: cl(B / Wcap),
    clears: spare > 0 ? cl(B / spare) : K.LAG_CEIL_S,
    normalLane: base,
    megaLane: spare > 0 ? cl(B / spare) : K.LAG_CEIL_S,
  };
}

export function compute(p: SimParams, st: CanvasSimState): Model {
  const failed: Record<string, boolean> = {};
  for (const id of st.failedNodeIds) failed[id] = true;
  const postsDown = !!failed.posts;
  const workersDown = !!failed.workers;
  const graphDown = !!failed.graph;
  const timelinesDown = !!failed.timelines;
  const rankerDown = !!failed.ranker;
  const { mode } = p;
  const push = mode === 'push';
  const pull = mode === 'pull';
  const hybrid = mode === 'hybrid';

  const qps = st.qps;
  const m = p.follows;
  const cacheFrac = p.activeOnly ? p.activeFrac : 1;
  const xm = (m * (p.alpha - 1)) / p.alpha;
  const s = celebShare(p, mode, p.threshold);
  const celebAccounts = Math.round(p.users * Math.min(1, Math.pow(xm / p.threshold, p.alpha)));

  // 2. fan-out writes and capacity
  const W = finite(qps * m * (1 - s) * cacheFrac);
  const workersUp = !workersDown && !graphDown;
  const Wcap = workersUp ? p.workers * p.perWorker : 0;
  const workersStalled = Wcap === 0 && W > 0;
  const rhoF = Wcap === 0 ? (W > 0 ? 1 : 0) : W / Wcap;

  // 3. lag
  const svc = K.FANOUT_PAGE / p.perWorker;
  const baseLag = Wcap === 0 && W > 0 ? K.LAG_CEIL_S : rhoF >= 1 ? K.LAG_CEIL_S : Math.min(K.LAG_CEIL_S, (K.P99_ADD * svc) / (1 - rhoF));
  const megaPushed = push || (hybrid && p.fMax < p.threshold);
  // The burst the account *would* cause if pushed (used by the chart and the "(if it posted)" label).
  const Bhyp = p.fMax * cacheFrac;
  const B = megaPushed ? Bhyp : 0;
  const burstHyp = burstFor(Bhyp, Wcap, W, baseLag);
  const burstActive = p.megaPost && B > 0;
  let normalLag = baseLag;
  let megaDelivered = 0;
  if (megaPushed) {
    if (p.megaPost) normalLag = p.lane ? burstHyp.normalLane : burstHyp.normalFifo;
    megaDelivered = p.lane ? burstHyp.megaLane : burstHyp.megaFifo;
  }
  const megaLabel = !megaPushed
    ? '0 s (merged at read)'
    : p.megaPost
      ? fmtS(megaDelivered)
      : `${fmtS(megaDelivered)} (if it posted)`;
  if (pull) normalLag = 0;

  // 4. read path
  const mergeCap = p.mergeCap;
  let kSrc = push ? 0 : pull ? Math.min(m, mergeCap) : Math.min(mergeCap, m * s);
  const celebMissing = hybrid && graphDown;
  if (celebMissing) kSrc = 0;
  const coverage =
    pull && m > mergeCap ? mergeCap / m : hybrid && m * s > mergeCap ? 1 - s + (s * mergeCap) / (m * s) : 1;
  const c = p.coldPct / 100;
  const cEff = pull ? 0 : timelinesDown ? 1 : c;
  const rebuildK = Math.min(m, mergeCap);
  const hydrate = p.entry === 'ids' ? K.PAGE : 0;
  const L = finite(p.reads * (kSrc + hydrate) + p.reads * cEff * rebuildK);
  const rhoS = finite(L / p.storeCap, 99);
  const saturated = rhoS >= K.RHO_CAP;
  const muS = K.MU_STORE_MS / (1 - Math.min(rhoS, K.RHO_CAP));
  const timelineMs = pull ? 0 : fanInP99(1, K.MU_CACHE_MS);
  const warmMs = Math.max(timelineMs, fanInP99(kSrc, muS));
  const coldMs = fanInP99(rebuildK, muS);
  const gatherMs = cEff >= 0.01 ? Math.max(warmMs, coldMs) : warmMs;
  const rankMs = rankerDown ? 0 : (p.candidates * K.RANK_US) / 1000 / K.RANK_PAR;
  const hydrateMs = fanInP99(hydrate, muS);
  const readP99 = clamp(finite(K.FEED_OVERHEAD_MS + gatherMs + rankMs + hydrateMs, K.READ_CEIL_MS), 0, K.READ_CEIL_MS);

  let unavailable = false;
  if (pull) unavailable = postsDown || graphDown;
  else if (push) unavailable = (p.entry === 'ids' && postsDown) || (timelinesDown && (graphDown || postsDown));
  else unavailable = (postsDown && (kSrc > 0 || p.entry === 'ids')) || (timelinesDown && (graphDown || postsDown));

  // 5. memory
  const timelinesCached = pull ? 0 : p.users * cacheFrac;
  const entryB = p.entry === 'ids' ? K.ID_ENTRY_B : K.HYDRATED_ENTRY_B;
  const memTB = Math.min(K.MEM_CEIL_TB, (timelinesCached * p.timelineLen * entryB * K.REPLICAS) / 1e12);
  const memCostMo = memTB * 1000 * K.RAM_USD_GB_MO;

  // 6. delete exposure
  const exposure = p.entry === 'hydrated' && !pull ? normalLag : 0;

  // 7. hot key
  const hotKeyQps = (p.megaPost || hybrid) && !megaPushed ? p.reads * Math.min(1, p.fMax / p.users) : 0;

  // ---- events ----
  const ev: string[] = [];
  const spare = Wcap - W;
  if (megaPushed && p.megaPost && burstActive) {
    if (!p.lane) {
      ev.push(
        `Push: the largest account's post is ${fmtCount(B)} timeline writes. In one FIFO queue every later post waits ${fmtS(burstHyp.megaFifo)} behind it; the backlog clears after ${fmtS(burstHyp.clears)}.`,
      );
    } else {
      ev.push(
        `Separate lane: normal posts stay at ${fmtS(baseLag)}, but the celebrity post only gets spare capacity (${fmtRate(Math.max(0, spare))}/s) and takes ${fmtS(burstHyp.megaLane)} to reach everyone.`,
      );
    }
  }
  if (hybrid) {
    ev.push(
      `Hybrid with T=${fmtFollowers(p.threshold)}: ≈${fmtCount(celebAccounts)} accounts above the threshold hold ${pct(s, 1)} of follower edges. Their posts are merged at read time, so a mega-post adds no fan-out work.`,
    );
  }
  if (workersStalled) {
    ev.push(
      `Fan-out needs ${fmtRate(W)} writes/s but ${workersDown ? 'the workers are down' : graphDown ? 'the social graph is down (no follower lists)' : `${p.workers} workers sustain ${fmtRate(Wcap)}/s`}. The backlog grows by ${fmtRate(W - Wcap)} writes/s; feed freshness is lost until load drops or workers are added.`,
    );
  } else if (Wcap > 0 && W > Wcap) {
    ev.push(
      `Fan-out needs ${fmtRate(W)} writes/s but ${p.workers} workers sustain ${fmtRate(Wcap)}/s. The backlog grows by ${fmtRate(W - Wcap)} writes/s; feed freshness is lost until load drops or workers are added.`,
    );
  }
  if (pull) {
    ev.push(
      `Pull: every read merges ${Math.round(kSrc)} sources. Post-store load is ${fmtRate(L)} item reads/s against ${fmtRate(p.storeCap)} (${pctUtil(rhoS)}), and each read waits for the slowest of ${Math.round(kSrc)} calls.`,
    );
  }
  if ((pull || hybrid) && coverage < 1) {
    ev.push(
      `Merge cap ${mergeCap} < ${m} follows: the feed silently drops ${pct(1 - coverage)} of followed accounts. Capping fan-in bounds latency by giving up completeness.`,
    );
  }
  if (hybrid && !celebMissing && (kSrc > 50 || rhoS >= 0.7)) {
    ev.push(
      `Threshold T=${fmtFollowers(p.threshold)} is low: readers pull ${Math.round(kSrc)} celebrity sources per read, pushing the post store to ${pctUtil(rhoS)} and read p99 to ${unavailable ? 'unavailable' : saturated ? '>1 s' : `${Math.round(readP99)} ms`}. Raise T or cap celebrity follows per reader.`,
    );
  }
  if (p.entry === 'hydrated' && !pull) {
    ev.push(
      `Hydrated entries: ${fmtTB(memTB)} of RAM (${(HYD_X).toFixed(1)}× IDs only). An edit or delete must be fanned out again, so deleted text stays visible for ${fmtS(exposure)}.`,
    );
  }
  if (!p.activeOnly && !pull) {
    ev.push(
      `Caching all ${fmtCount(p.users / 1e6)}M users instead of the ${pct(p.activeFrac)} who are active costs ${fmtTB(memTB * (1 - p.activeFrac))} for timelines nobody reads. Active-only caching rebuilds a returning user's timeline on demand.`,
    );
  }
  if (!pull && !timelinesDown && cEff >= 0.01) {
    ev.push(
      `Cold reads are ${(c * 100).toFixed(1)}% of traffic (≥1%), so read p99 is the rebuild path: a merge of ${rebuildK} followees at ${coldMs.toFixed(0)} ms.`,
    );
  }
  if (timelinesDown && !pull) {
    ev.push(
      `Timeline cache down: every read rebuilds by merging ${rebuildK} followees (${fmtRate(L)} item reads/s). This is the pull cost model at full read rate. Warm-up mechanics (coalescing, leases) are in M03.`,
    );
    ev.push(
      'Fan-out writes to the timeline cache are failing; timelines will be missing posts from this window even after the cache recovers. Replay the queue from its retention point.',
    );
  }
  if (graphDown) {
    ev.push(
      hybrid
        ? 'Social graph down: fan-out has no follower lists and stalls; hybrid feeds render from cached timelines without celebrity posts.'
        : pull
          ? 'Social graph down: pull reads cannot find followees, so feeds are unavailable.'
          : 'Social graph down: fan-out has no follower lists and stalls; cached timelines still serve but stop receiving new posts.',
    );
  }
  if (postsDown) {
    ev.push(
      'Post store down: IDs-only timelines cannot be hydrated, so reads fail. Hydrated push timelines still render, which is the one availability argument for hydration.',
    );
  }
  if (rankerDown) {
    ev.push(
      `Ranker down: falling back to reverse-chronological order. Reads get ${((p.candidates * K.RANK_US) / 1000 / K.RANK_PAR).toFixed(1)} ms faster; relevance drops.`,
    );
  }
  if (hotKeyQps > 0) {
    ev.push(
      `Hot key: ${fmtRate(hotKeyQps)} reads/s hit the largest account's author timeline. Serve it from a per-host L1 cache (M03) or replicate the key (M01).`,
    );
  }

  const burstOut: Burst = burstHyp;
  return {
    params: p,
    qps,
    failed,
    s,
    celebAccounts,
    cacheFrac,
    W,
    Wcap,
    rhoF,
    workersStalled,
    baseLag,
    megaPushed,
    burst: burstOut,
    burstActive,
    normalLag,
    megaDelivered,
    megaLabel,
    kSrc,
    coverage,
    cEff,
    rebuildK,
    hydrate,
    L,
    rhoS,
    saturated,
    warmMs,
    coldMs,
    rankMs,
    readP99,
    unavailable,
    celebMissing,
    timelinesCached,
    memTB,
    memCostMo,
    exposure,
    hotKeyQps,
    events: ev,
  };
}

const HYD_X = K.HYDRATED_ENTRY_B / K.ID_ENTRY_B;

// ---------------------------------------------------------------------------
// Canvas

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  return [
    { id: 'authors', label: 'Authors', kind: 'client', x: 5, y: 15, sublabel: `${fmtRate(m.qps)} posts/s`, failable: false },
    { id: 'post-svc', label: 'Post service', kind: 'service', x: 22, y: 15, sublabel: 'write post, enqueue', failable: false },
    { id: 'posts', label: 'Post store', kind: 'db', x: 60, y: 12, sublabel: 'posts + author timelines', failable: true },
    { id: 'fanout-q', label: 'Fan-out queue', kind: 'queue', x: 22, y: 50, sublabel: p.lane ? '2 lanes' : 'FIFO', failable: false },
    { id: 'workers', label: 'Fan-out workers', kind: 'service', x: 42, y: 50, sublabel: `${p.workers} × ${fmtRate(p.perWorker)}/s`, failable: true },
    { id: 'graph', label: 'Social graph', kind: 'db', x: 42, y: 86, sublabel: 'follower / followee lists', failable: true },
    {
      id: 'timelines',
      label: 'Timeline cache',
      kind: 'cache',
      x: 64,
      y: 50,
      sublabel: p.mode === 'pull' ? 'unused (pull)' : `${p.timelineLen} × ${p.entry === 'ids' ? '64 B' : '1 KB'} · ${fmtTB(m.memTB)}`,
      failable: true,
    },
    { id: 'feed', label: 'Feed service', kind: 'service', x: 82, y: 72, sublabel: 'merge · rank · hydrate', failable: false },
    { id: 'ranker', label: 'Ranker', kind: 'service', x: 64, y: 88, sublabel: `${fmtCount(p.candidates)} candidates`, failable: true },
    { id: 'readers', label: 'Readers', kind: 'client', x: 95, y: 45, sublabel: `${fmtRate(p.reads)} reads/s`, failable: false },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-ap', from: 'authors', to: 'post-svc' },
    { id: 'e-pp', from: 'post-svc', to: 'posts' },
    { id: 'e-pq', from: 'post-svc', to: 'fanout-q', async: true },
    { id: 'e-qw', from: 'fanout-q', to: 'workers', async: true },
    { id: 'e-wg', from: 'workers', to: 'graph' },
    { id: 'e-wt', from: 'workers', to: 'timelines' },
    { id: 'e-rf', from: 'readers', to: 'feed' },
    { id: 'e-ft', from: 'feed', to: 'timelines' },
    { id: 'e-fp', from: 'feed', to: 'posts' },
    { id: 'e-fg', from: 'feed', to: 'graph' },
    { id: 'e-fr', from: 'feed', to: 'ranker' },
  ];
}

const healthOf = (v: number, warn: number, crit: number): NodeHealth => (v >= crit ? 'critical' : v >= warn ? 'degraded' : 'healthy');

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const pull = p.mode === 'pull';
  const push = p.mode === 'push';
  const lagTone = tone(m.normalLag, 5, 60);

  const nodes: Record<string, Partial<NodeStatus>> = {
    authors: { health: 'healthy' },
    'post-svc': { health: 'healthy' },
    readers: { health: m.unavailable ? 'critical' : 'healthy' },
    feed: { health: m.unavailable ? 'critical' : m.saturated || m.celebMissing ? 'degraded' : 'healthy', note: m.unavailable ? 'reads failing' : m.celebMissing ? 'no celebrity posts' : undefined },
    'fanout-q': pull
      ? { health: 'healthy', note: 'unused (pull)' }
      : { health: lagTone === 'ok' ? 'healthy' : lagTone === 'warn' ? 'degraded' : 'critical', note: `lag p99 ${fmtS(m.normalLag)}` },
    workers: {
      health: m.failed.workers ? 'down' : healthOf(m.rhoF, 0.7, 1),
      utilization: pull ? 0 : Math.min(9.99, m.rhoF),
      note: m.workersStalled ? 'stalled' : undefined,
    },
    posts: {
      health: m.failed.posts ? 'down' : healthOf(m.rhoS, 0.7, K.RHO_CAP),
      utilization: Math.min(9.99, m.rhoS),
      note: m.hotKeyQps > 0 ? `hot key ${fmtRate(m.hotKeyQps)}/s` : undefined,
    },
    graph: { health: m.failed.graph ? 'down' : 'healthy' },
    timelines: {
      health: m.failed.timelines ? 'down' : m.memTB >= 200 ? 'critical' : m.memTB >= 50 ? 'degraded' : 'healthy',
      note: pull ? undefined : `${fmtTB(m.memTB)} · ${fmtUsd(m.memCostMo)}/mo`,
    },
    ranker: { health: m.failed.ranker ? 'down' : 'healthy', note: m.failed.ranker ? undefined : undefined },
  };

  const idle = (state: boolean) => (state ? ('idle' as const) : ('active' as const));
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-ap': { state: m.qps > 0 ? 'active' : 'idle', label: `${fmtRate(m.qps)}/s` },
    'e-pp': { state: 'active' },
    'e-pq': { state: idle(pull), label: pull ? undefined : `${fmtRate(m.qps * (1 - m.s))}/s` },
    'e-qw': { state: idle(pull), label: pull ? undefined : `lag ${fmtS(m.normalLag)}` },
    'e-wg': { state: idle(pull), label: pull ? undefined : 'follower lists' },
    'e-wt': { state: idle(pull), label: pull ? undefined : `${fmtRate(m.W)} writes/s` },
    'e-rf': { state: 'active', label: `${fmtRate(p.reads)}/s` },
    'e-ft': { state: idle(pull), label: pull ? undefined : '1 fetch/read' },
    'e-fp': { state: 'active', label: `${fmtRate(m.L)} item reads/s` },
    'e-fg': { state: idle(push), label: push ? undefined : 'followees' },
    'e-fr': { state: 'active', label: `${fmtCount(p.candidates)} cand.` },
  };

  const metrics: CanvasMetric[] = [];
  // Fan-out writes
  metrics.push({
    label: 'Fan-out writes',
    value: pull ? '0/s (no fan-out)' : m.Wcap === 0 ? `${fmtRate(m.W)}/s · workers stalled` : `${fmtRate(m.W)}/s · ${pctUtil(m.rhoF)} of workers`,
    tone: pull ? 'ok' : m.Wcap === 0 && m.W > 0 ? 'bad' : tone(m.rhoF, 0.7 - 1e-9, 0.999999),
    hint: 'Total timeline-cache inserts/s across the worker fleet: posts/s × mean followers × (1 − celebrity edge share) × cached user fraction. Pull mode skips fan-out (0/s).',
  });
  metrics.push({
    label: 'Fan-out lag p99',
    value: pull ? '0 s (no fan-out)' : fmtS(m.normalLag),
    tone: lagTone,
    hint: '99th-percentile wait from when a normal user publishes until the post reaches followers’ cached timelines (your freshness SLO; Twitter targeted ≤ 5 s). Spikes on worker saturation or head-of-line blocking.',
  });
  metrics.push({
    label: 'Largest-account post',
    value: m.megaLabel,
    tone: !m.megaPushed ? 'ok' : tone(m.megaDelivered, 5, 300),
    hint: 'How long one post from the largest account (F_max) takes to reach every cached follower timeline. In Hybrid/Pull mode this is 0 s because celebrity posts are merged at read time.',
  });
  metrics.push({
    label: 'Timeline cache',
    value: pull ? 'unused (pull)' : `${fmtTB(m.memTB)} · ${fmtUsd(m.memCostMo)}/mo`,
    tone: pull ? 'ok' : tone(m.memTB, 49.999, 199.999),
    hint: 'Total timeline-cache RAM across 3 replicas: cached timelines × K entries × entry size (64 B for IDs only vs. 1,064 B hydrated), priced at an indicative $10/GB-month.',
  });
  const fanIn = (() => {
    if (push && !m.failed.timelines) return '1 timeline';
    if (pull) return m.coverage < 1 ? `${p.mergeCap} of ${fmtCount(p.follows)} (${pct(m.coverage)})` : `${Math.round(m.kSrc)} pulled`;
    return `1 + ${Math.round(m.kSrc)} pulled${m.coverage < 1 ? ` (coverage ${pct(m.coverage)})` : ''}`;
  })();
  const fanTotal = m.kSrc + (pull ? 0 : 1);
  metrics.push({
    label: 'Read fan-in',
    value: fanIn,
    tone: m.coverage < 1 ? 'bad' : tone(fanTotal, 20, 100),
    hint: 'Separate timelines fetched and merged per home-feed read (1 cached timeline + pulled celebrity accounts). When followed sources exceed the merge cap, coverage drops and posts are silently omitted.',
  });
  metrics.push({
    label: 'Post store',
    value: `${pctUtil(m.rhoS)}${m.saturated ? ' (saturated)' : ''}`,
    tone: m.rhoS < 0.7 ? 'ok' : m.rhoS < K.RHO_CAP ? 'warn' : 'bad',
    hint: 'Post-store utilisation (item reads/s ÷ capacity S) combining celebrity author-timeline pulls, hydrating the 20 visible post bodies per page, and cold-cache timeline rebuilds.',
  });
  metrics.push({
    label: 'Read p99',
    value: m.unavailable ? 'unavailable' : m.saturated ? '>1 s (saturated)' : m.readP99 >= K.READ_CEIL_MS ? '>5 s' : `${Math.round(m.readP99)} ms`,
    tone: m.unavailable || m.saturated ? 'bad' : tone(m.readP99, 99.999, 299.999),
    hint: 'Conservative 99th-percentile feed read latency: service overhead + slowest parallel timeline fetch (grows with ln k) + candidate ranking + batch-hydrating the 20 returned posts.',
  });
  metrics.push({
    label: 'Deleted-post exposure',
    value: m.exposure === 0 ? '0 s (checked at hydration)' : fmtS(m.exposure),
    tone: m.exposure === 0 ? 'ok' : m.exposure <= 5 ? 'warn' : 'bad',
    hint: 'How long a deleted post stays visible in feeds. Thin ID caches drop deleted posts immediately at hydration (0 s); hydrated caches serve stale text until a delete fan-out completes.',
  });

  return { nodes, edges, metrics, events: m.events };
}

/** Factory memoized on params; caches the last state's model so canvas and panel share one computation. */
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

// ---------------------------------------------------------------------------
// §2.7 charts

export interface FrontierPoint {
  T: number;
  writes: number;
  p99: number;
}
export function thresholdFrontier(p: SimParams, s: CanvasSimState): FrontierPoint[] {
  const out: FrontierPoint[] = [];
  const lo = Math.log(1_000);
  const hi = Math.log(Math.max(2_000, p.fMax));
  for (let i = 0; i < 25; i++) {
    const T = Math.round(Math.exp(lo + ((hi - lo) * i) / 24));
    const m = compute({ ...p, mode: 'hybrid', threshold: T, megaPost: false }, s);
    out.push({
      T,
      writes: finite(m.W),
      p99: m.unavailable || m.saturated ? 1000 : Math.min(1000, finite(m.readP99, 1000)),
    });
  }
  return out;
}

export interface DrainPoint {
  t: number;
  fifo: number;
  lane: number;
}
export function burstDrain(m: Model): { points: DrainPoint[]; neverDrains: boolean; hypothetical: boolean } {
  const { B, clears } = m.burst;
  const spare = m.Wcap - m.W;
  const neverDrains = spare <= 0;
  const H = clamp(1.2 * clears, 60, K.LAG_CEIL_S);
  const points: DrainPoint[] = [];
  for (let i = 0; i < 60; i++) {
    const t = (H * i) / 59;
    const raw = neverDrains
      ? Math.min(K.LAG_CEIL_S, (B + (m.W - m.Wcap) * t) / Math.max(1, m.Wcap))
      : Math.max(0, B - spare * t) / Math.max(1, m.Wcap);
    points.push({
      t: Math.round(t * 10) / 10,
      fifo: clamp(finite(Math.max(m.baseLag, raw), K.LAG_CEIL_S), 0, K.LAG_CEIL_S),
      lane: clamp(finite(m.baseLag, K.LAG_CEIL_S), 0, K.LAG_CEIL_S),
    });
  }
  return { points, neverDrains, hypothetical: !m.burstActive };
}

// ---------------------------------------------------------------------------
// §2.9 Failure presets

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  params: Partial<SimParams>;
  state: CanvasSimState;
}

export const PRESETS: FailurePreset[] = [
  {
    id: 'gaga',
    label: '“Lady Gaga tweets (2012)”',
    blurb: 'Push, 100M-follower post: normal lag 62.5 s. Turn on the lane (≈1.2 s), then try Hybrid.',
    params: { mode: 'push', megaPost: true, fMax: 100_000_000, lane: false, workers: 64 },
    state: { qps: 5_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'pull-everything',
    label: '“Just query at read time”',
    blurb: 'Pull at 200k reads/s: store 220%, p99 >1 s. Drop the merge cap to 50 (coverage 25%), then go Hybrid.',
    params: { mode: 'pull', follows: 200, reads: 200_000, mergeCap: 200 },
    state: { qps: 5_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'cold-region',
    label: '“Cold region failover”',
    blurb: 'Hybrid, timeline cache empty: every read rebuilds ≈47M item reads/s. The rebuild bill, not stampede mechanics.',
    params: {},
    state: { qps: 5_000, failedNodeIds: ['timelines'], partitioned: false },
  },
  {
    id: 'hydrate-everything',
    label: '“Hydrate everything”',
    blurb: 'Full posts for every user: ≈1,277 TB, ≈$12.8M/mo, delete exposure ≈39 s. Switch to IDs only + active-only.',
    params: { mode: 'push', entry: 'hydrated', activeOnly: false, megaPost: true, workers: 256 },
    state: { qps: 5_000, failedNodeIds: [], partitioned: false },
  },
];
