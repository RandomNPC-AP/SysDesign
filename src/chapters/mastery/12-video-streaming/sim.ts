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
import { clamp, finite, fmtMoney, fmtRate, makeBins, solveTau } from '../11-object-storage-cdn/sim';

export { finite, fmtMoney, fmtRate };

// ===========================================================================
// Upload-to-Play Lab: closed form (spec §2). Cache math is M11's Che helper. No randomness.

export type View = 'ingest' | 'delivery';
export type LadderId = '4' | '5' | '7';
export type Granularity = 'whole' | 'chunked';
export type UploadMode = 'single' | 'resumable';
export type TopRungs = 'every' | 'hot';
export type Outputs = 'writeOnce' | 'inPlace';
export type Abr = 'fixed' | 'throughput' | 'buffer';
export type IspMode = 'off' | 'prefill' | 'pull';
export type DipId = '10' | '30' | '60';
export type Pricing = 'spot' | 'onDemand';

export interface SimParams {
  // ingest primary
  D: number;
  ladder: LadderId;
  granularity: Granularity;
  reclaim: number;
  // delivery primary
  V: number;
  abr: Abr;
  medianMbps: number;
  isp: IspMode;
  alpha: number;
  // upload
  uploadMode: UploadMode;
  partMiB: number;
  uplink: number;
  drops: number;
  // transcoding
  W: number;
  chunkS: number;
  drain: boolean;
  priority: boolean;
  topRungs: TopRungs;
  hotShare: number;
  outputs: Outputs;
  // delivery advanced
  N: number;
  ispPct: number;
  coverage: number;
  cdnPct: number;
  bufferS: number;
  dip: DipId;
  // cost
  egress: number;
  pricing: Pricing;
}

export const DEFAULT_PARAMS: SimParams = {
  D: 5,
  ladder: '5',
  granularity: 'chunked',
  reclaim: 5,
  V: 2_000_000,
  abr: 'throughput',
  medianMbps: 8,
  isp: 'off',
  alpha: 0.9,
  uploadMode: 'resumable',
  partMiB: 8,
  uplink: 10,
  drops: 10,
  W: 10_000,
  chunkS: 30,
  drain: true,
  priority: true,
  topRungs: 'every',
  hotShare: 5,
  outputs: 'writeOnce',
  N: 100_000,
  ispPct: 5,
  coverage: 60,
  cdnPct: 2,
  bufferS: 30,
  dip: '10',
  egress: 0.005,
  pricing: 'spot',
};

export const QPS_CONTROL = { min: 1, max: 3000, step: 1, initial: 300 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 300, failedNodeIds: [], partitioned: false };

export const D_STEPS = [1, 5, 30, 120] as const;
export const RECLAIM_STEPS = [0, 1, 5, 10, 20] as const;
export const V_STEPS = [100_000, 500_000, 2_000_000, 5_000_000, 20_000_000] as const;
export const BW_STEPS = [1, 3, 8, 25] as const;
export const ALPHA_STEPS = [0.6, 0.8, 0.9, 1.0, 1.2] as const;
export const PART_STEPS = [8, 64, 512] as const;
export const UPLINK_STEPS = [2, 10, 50] as const;
export const DROP_STEPS = [0, 2, 10, 30] as const;
export const W_STEPS = [500, 2_000, 5_000, 10_000, 20_000] as const;
export const CHUNK_STEPS = [4, 10, 30, 120] as const;
export const HOT_STEPS = [2, 5, 20] as const;
export const N_STEPS = [10_000, 100_000, 1_000_000] as const;
export const ISPPCT_STEPS = [1, 5, 20] as const;
export const COV_STEPS = [30, 60, 90] as const;
export const CDNPCT_STEPS = [0.5, 2, 10] as const;
export const BUF_STEPS = [10, 30, 60] as const;
export const EGRESS_STEPS = [0.002, 0.005, 0.02, 0.05] as const;
export const DIP: Record<DipId, { s: number; depth: number; label: string }> = {
  '10': { s: 10, depth: 0.4, label: '10 s to 40%' },
  '30': { s: 30, depth: 0.2, label: '30 s to 20%' },
  '60': { s: 60, depth: 0.1, label: '60 s to 10%' },
};

interface Rung {
  name: string;
  b: number;
  c: number;
}
export const LADDER: Rung[] = [
  { name: '240p', b: 0.4, c: 0.1 },
  { name: '360p', b: 0.8, c: 0.2 },
  { name: '480p', b: 1.4, c: 0.35 },
  { name: '720p', b: 2.8, c: 0.6 },
  { name: '1080p', b: 5.0, c: 1.0 },
  { name: '1440p', b: 9.0, c: 1.8 },
  { name: '2160p', b: 16.0, c: 4.0 },
];
const LADDER_N: Record<LadderId, number> = { '4': 4, '5': 5, '7': 7 };
export const FAST_IDX = 1;

export const K = {
  SPEED_FACTOR: 2, // worker-min per source-min per unit c (1 / SPEED 0.5)
  TASK_OVERHEAD_S: 2,
  NOTICE_MIN: 2,
  ON_DEMAND_FLOOR: 0.1,
  PACKAGE_MIN: 0.2,
  SRC_MBPS: 12,
  S3_MAX_PARTS: 10_000,
  WAIT_CAP_MIN: 1440,
  STORAGE_GB_MO: 0.021,
  WORKER_MIN_SPOT: 0.0008,
  SEG_S: 4,
  Z: [-1.645, -1.036, -0.674, -0.385, 0, 0.385, 0.674, 1.036, 1.645],
  SIGMA_BW: 0.9,
  TTFB_MS: { isp: 10, cdnHit: 30, shield: 120, origin: 300 },
  TITLE_MIN: 20,
  ISP_SITES: 1000,
  CDN_POPS: 30,
  OCA_GBPS: 40,
  OCA_MONTH: 800,
  SEC_PER_MONTH: 2_592_000,
  AVG_TO_PEAK: 0.5,
  STALL_CAP_S: 600,
  STARTUP_CAP_S: 30,
} as const;

const ladderOf = (id: LadderId) => LADDER.slice(0, LADDER_N[id]);

function fmtMin(m: number): string {
  const v = Math.max(0, finite(m));
  if (v >= K.WAIT_CAP_MIN) return '>24 h (saturated)';
  if (v < 1) return `${(v * 60).toFixed(0)} s`;
  if (v < 120) return `${v.toFixed(v < 10 ? 1 : 0)} min`;
  return `${(v / 60).toFixed(1)} h`;
}
function fmtPct(f: number, digits = 1): string {
  const v = Math.max(0, finite(f)) * 100;
  if (v === 0) return '0%';
  if (v < 0.1) return '<0.1%';
  return `${v.toFixed(v < 10 ? digits : 0)}%`;
}
const num = (x: number, d = 1) => finite(x).toFixed(d);

const loTone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// Ingest (steps 1-6)

export interface RungTask {
  name: string;
  weight: number;
  n: number;
  T: number;
  L: number;
  E: number;
  restarts: number;
  pRestart: number;
}

export interface Ingest {
  U: number;
  D: number;
  fileGB: number;
  Traw: number;
  Tup: number;
  fail3: number;
  parts: number;
  tp: number;
  partsOverLimit: boolean;
  theta: number;
  tasks: RungTask[];
  nTasks: number;
  work: number;
  spent: number;
  overhead: number;
  rework: number;
  waste: number;
  overheadPct: number;
  reworkPct: number;
  demand: number;
  Weff: number;
  rho: number;
  rhoHi: number;
  WqHi: number;
  WqLo: number;
  backlogGrowth: number;
  ttpFast: number;
  ttpAll: number;
  pVideo: number;
  exposedDay: number;
  TBday: number;
  storage$: number;
  compute$: number;
  taskRate: number;
  restartsPerMin: number;
  fullTBday: number;
  fullCompute$: number;
  top: RungTask;
  fast: RungTask;
}

export function ingest(p: SimParams, U: number, workersFailed: boolean): Ingest {
  const D = p.D;
  const rungs = ladderOf(p.ladder);
  const lazy = p.topRungs === 'hot';
  // Step 1
  const fileGB = (D * 60 * K.SRC_MBPS) / 8 / 1000;
  const Traw = (D * K.SRC_MBPS) / p.uplink;
  const phi = p.drops / 60;
  let Tup: number;
  let fail3 = 0;
  let parts = 1;
  let tp = Traw;
  if (p.uploadMode === 'single') {
    Tup = phi === 0 ? Traw : Math.min((Math.exp(Math.min(phi * Traw, 50)) - 1) / phi, K.WAIT_CAP_MIN);
    fail3 = Math.pow(1 - Math.exp(-Math.min(phi * Traw, 50)), 3);
  } else {
    parts = Math.max(1, Math.ceil((fileGB * 1000) / (p.partMiB * 1.048576)));
    tp = Traw / parts;
    Tup = phi === 0 ? Traw : Math.min((parts * (Math.exp(Math.min(phi * tp, 50)) - 1)) / phi, K.WAIT_CAP_MIN);
  }
  // Step 2
  const theta = p.pricing === 'onDemand' ? 0 : p.reclaim / 100 / 60;
  const o = K.TASK_OVERHEAD_S / 60;
  const tasks: RungTask[] = rungs.map((r) => {
    const weight = lazy && r.b >= 5.0 ? p.hotShare / 100 : 1;
    const n = p.granularity === 'whole' ? 1 : Math.max(1, Math.ceil((D * 60) / p.chunkS));
    const T = (D * K.SPEED_FACTOR * r.c) / n;
    const L = p.drain ? Math.max(0, T + o - K.NOTICE_MIN) : T + o;
    const E = theta === 0 ? T + o : (Math.exp(Math.min(theta * L, 50)) - 1) / theta + (T + o - L);
    const restarts = theta === 0 ? 0 : Math.exp(Math.min(theta * L, 50)) - 1;
    const pRestart = theta === 0 ? 0 : 1 - Math.exp(-Math.min(theta * L, 50));
    return { name: r.name, weight, n, T, L, E, restarts, pRestart };
  });
  const sum = (f: (t: RungTask) => number) => tasks.reduce((a, t) => a + f(t), 0);
  const nTasks = sum((t) => t.weight * t.n);
  const work = sum((t) => t.weight * t.n * t.T);
  const spent = sum((t) => t.weight * t.n * t.E);
  const overhead = sum((t) => t.weight * t.n * o);
  const rework = Math.max(0, spent - work - overhead);
  const waste = spent > 0 ? 1 - work / spent : 0;
  const demand = U * spent;
  const Weff = workersFailed ? p.W * K.ON_DEMAND_FLOOR : p.W;
  const rho = demand / Math.max(Weff, 1e-9);
  // Step 3
  const meanE = spent / Math.max(nTasks, 1e-9);
  const P = Math.pow(Math.min(rho, 1), Math.sqrt(2 * (Weff + 1)) - 1);
  const W0 = (P * meanE) / Math.max(Weff, 1e-9);
  const fast = tasks[FAST_IDX];
  const demandHi = U * fast.n * fast.E;
  const rhoHi = demandHi / Math.max(Weff, 1e-9);
  let WqHi: number;
  let WqLo: number;
  if (p.priority) {
    WqHi = rhoHi < 1 ? Math.min(W0 / Math.max(1 - rhoHi, 1e-9), K.WAIT_CAP_MIN) : K.WAIT_CAP_MIN;
    WqLo = rho < 1 ? Math.min(W0 / (Math.max(1 - rhoHi, 1e-9) * Math.max(1 - rho, 1e-9)), K.WAIT_CAP_MIN) : K.WAIT_CAP_MIN;
  } else {
    WqHi = WqLo = rho < 1 ? Math.min(W0 / Math.max(1 - rho, 1e-9), K.WAIT_CAP_MIN) : K.WAIT_CAP_MIN;
  }
  const backlogGrowth = rho >= 1 ? (demand - Weff) / Math.max(Weff, 1e-9) : 0;
  // Step 4
  const eligible = tasks.filter((t) => t.weight === 1);
  const maxE = Math.max(...eligible.map((t) => t.E));
  const ttpFast = Math.min(Tup + WqHi + fast.E + K.PACKAGE_MIN, K.WAIT_CAP_MIN);
  const ttpAll = Math.min(Tup + WqLo + maxE + K.PACKAGE_MIN, K.WAIT_CAP_MIN);
  // Step 5
  const sumExposure = sum((t) => t.weight * t.n * theta * t.L);
  const pVideo = theta === 0 ? 0 : 1 - Math.exp(-Math.min(sumExposure, 50));
  const exposedDay = p.outputs === 'inPlace' ? U * 1440 * pVideo : 0;
  // Step 6
  const tbFor = (lz: boolean) =>
    U *
    K.AVG_TO_PEAK *
    1440 *
    D *
    rungs.reduce((a, r) => a + (lz && r.b >= 5.0 ? p.hotShare / 100 : 1) * r.b, 0) *
    60 /
    8 /
    1e6;
  const TBday = tbFor(lazy);
  const storage$ = TBday * 1000 * K.STORAGE_GB_MO;
  const mult = p.pricing === 'onDemand' ? 3 : 1;
  const compute$ = U * K.AVG_TO_PEAK * spent * 43_200 * K.WORKER_MIN_SPOT * mult;
  // Lazy-vs-full comparison for the event text
  let fullSpent = spent;
  if (lazy) {
    fullSpent = tasks.reduce((a, t) => a + (t.weight < 1 ? t.n * t.E : t.weight * t.n * t.E), 0);
  }
  const fullCompute$ = U * K.AVG_TO_PEAK * fullSpent * 43_200 * K.WORKER_MIN_SPOT * mult;
  return {
    U, D, fileGB, Traw, Tup, fail3, parts, tp, partsOverLimit: p.uploadMode === 'resumable' && parts > K.S3_MAX_PARTS, theta,
    tasks, nTasks, work, spent, overhead, rework, waste, overheadPct: spent > 0 ? overhead / spent : 0,
    reworkPct: spent > 0 ? rework / spent : 0, demand, Weff, rho, rhoHi, WqHi, WqLo, backlogGrowth, ttpFast, ttpAll, pVideo,
    exposedDay, TBday, storage$, compute$, taskRate: U * nTasks, restartsPerMin: U * sum((t) => t.weight * t.n * t.restarts),
    fullTBday: tbFor(false), fullCompute$, top: tasks[tasks.length - 1], fast,
  };
}

// ---------------------------------------------------------------------------
// Delivery (steps 7-9)

const rungOf = (ladder: number[], x: number) => {
  let best = ladder[0];
  for (const b of ladder) if (b <= x) best = b;
  return best;
};

export interface AbrResult {
  rebuffer: number;
  avgMbps: number;
  startupQ: number[];
  stallQ: number[];
  cannotSustain: number;
  lowStall: number;
}

export function abr(
  ladderB: number[],
  policy: Abr,
  m: number,
  dipS: number,
  dipDepth: number,
  B: number,
  ttfbS: number,
): AbrResult {
  const top = ladderB[ladderB.length - 1];
  let rebufSum = 0;
  let avgSum = 0;
  let cannot = 0;
  const startupQ: number[] = [];
  const stallQ: number[] = [];
  for (const z of K.Z) {
    const thr = Math.max(m * Math.exp(K.SIGMA_BW * z), 1e-6);
    const thrDip = thr * dipDepth;
    let r: number;
    let rDip: number;
    let rStart: number;
    if (policy === 'fixed') {
      r = top;
      rDip = r;
      rStart = r;
    } else if (policy === 'throughput') {
      r = rungOf(ladderB, 0.8 * thr);
      rDip = r;
      rStart = ladderB[Math.min(1, ladderB.length - 1)];
    } else {
      r = rungOf(ladderB, 0.9 * thr);
      rDip = rungOf(ladderB, thrDip);
      rStart = ladderB[0];
    }
    const steady = 60 * Math.max(0, r / thr - 1);
    const dipStall = Math.max(0, dipS * (1 - thrDip / Math.max(rDip, 1e-9)) - B);
    const stall = Math.min(steady + dipStall, K.STALL_CAP_S);
    rebufSum += stall / (60 + stall);
    avgSum += ((60 - dipS) * r + dipS * rDip) / 60;
    if (thr < top) cannot++;
    stallQ.push(stall);
    startupQ.push(Math.min(ttfbS + (K.SEG_S * rStart) / thr, K.STARTUP_CAP_S));
  }
  const sorted = [...startupQ].sort((a, b) => a - b);
  return {
    rebuffer: rebufSum / K.Z.length,
    avgMbps: avgSum / K.Z.length,
    startupQ: sorted,
    stallQ,
    cannotSustain: cannot / K.Z.length,
    lowStall: stallQ.slice(0, 3).reduce((a, b) => a + b, 0) / 3,
  };
}

export interface Delivery {
  ispShare: number;
  ispHit: number;
  cdnShare: number;
  Hcdn: number;
  Hs: number;
  totalGbps: number;
  ispGbps: number;
  cdnGbps: number;
  cdnMissGbps: number;
  originGbps: number;
  fillGbps: number;
  rebuffer: number;
  avgMbps: number;
  startupP90: number;
  stallLow: number;
  cannotSustain: number;
  ttfbMs: number;
  cdn$: number;
  isp$: number;
  storage$: number;
  per1k: number;
  minutes: number;
  cfStream$: number;
  mux$: number;
  appliances: number;
  fillCut: boolean;
  ispFailed: boolean;
  shieldFailed: boolean;
  topMbps: number;
  dipS: number;
  dipDepth: number;
}

export function delivery(p: SimParams, ispFailed: boolean, shieldFailed: boolean, fillCut: boolean): Delivery {
  const ladderB = ladderOf(p.ladder).map((r) => r.b);
  const sumB = ladderB.reduce((a, b) => a + b, 0);
  const bins = makeBins(p.N, p.alpha);
  const nb = bins.n.length;
  const lamTot = p.V / (K.TITLE_MIN * 60);
  const cov = p.coverage / 100;
  const Kisp = (p.N * p.ispPct) / 100;
  const mode: IspMode = ispFailed ? 'off' : p.isp;
  // ISP tier
  const hitIsp = new Float64Array(nb);
  if (mode === 'prefill') {
    let a = 0;
    for (let b = 0; b < nb; b++) {
      hitIsp[b] = clamp((Kisp - a) / bins.n[b], 0, 1);
      a += bins.n[b];
    }
  } else if (mode === 'pull') {
    const x = new Float64Array(nb);
    for (let b = 0; b < nb; b++) x[b] = ((lamTot * cov) / K.ISP_SITES) * bins.p[b];
    const tau = solveTau(bins.n, x, Kisp, p.N);
    for (let b = 0; b < nb; b++) hitIsp[b] = 1 - Math.exp(-Math.min(x[b] * tau, 50));
  }
  let ispHit = 0;
  for (let b = 0; b < nb; b++) ispHit += bins.n[b] * bins.p[b] * hitIsp[b];
  const ispShare = mode === 'off' ? 0 : cov * ispHit;
  const cdnShare = 1 - ispShare;
  // CDN tier (M11 Che on the remaining stream, K.CDN_POPS equivalent PoPs)
  const y = new Float64Array(nb);
  for (let b = 0; b < nb; b++) y[b] = (lamTot / K.CDN_POPS) * bins.p[b] * (1 - cov * hitIsp[b]);
  const Scdn = (p.N * p.cdnPct) / 100;
  const tauC = solveTau(bins.n, y, Scdn, p.N);
  const hitC = new Float64Array(nb);
  let num = 0;
  let den = 0;
  for (let b = 0; b < nb; b++) {
    hitC[b] = 1 - Math.exp(-Math.min(y[b] * tauC, 50));
    num += bins.n[b] * y[b] * hitC[b];
    den += bins.n[b] * y[b];
  }
  const Hcdn = den > 1e-12 ? num / den : 0;
  // Shield (merged CDN miss stream)
  const lam = new Float64Array(nb);
  for (let b = 0; b < nb; b++) lam[b] = K.CDN_POPS * y[b] * (1 - hitC[b]);
  const tauS = solveTau(bins.n, lam, p.N * 0.5, p.N);
  let sn = 0;
  let sd = 0;
  for (let b = 0; b < nb; b++) {
    sn += bins.n[b] * lam[b] * (1 - Math.exp(-Math.min(lam[b] * tauS, 50)));
    sd += bins.n[b] * lam[b];
  }
  const Hs = shieldFailed || sd <= 1e-12 ? 0 : sn / sd;
  // TTFB mix
  const fillPenalty = fillCut && mode === 'pull' ? cov * (1 - ispHit) * K.TTFB_MS.origin : 0;
  const ttfbMs =
    ispShare * K.TTFB_MS.isp +
    cdnShare * (Hcdn * K.TTFB_MS.cdnHit + (1 - Hcdn) * (Hs * K.TTFB_MS.shield + (1 - Hs) * K.TTFB_MS.origin)) +
    fillPenalty;
  // Step 7
  const dip = DIP[p.dip];
  const a = abr(ladderB, p.abr, p.medianMbps, dip.s, dip.depth, p.bufferS, ttfbMs / 1000);
  // Step 8
  const totalGbps = (p.V * a.avgMbps) / 1000;
  const ispGbps = totalGbps * ispShare;
  const cdnGbps = totalGbps * cdnShare;
  const cdnMissGbps = cdnGbps * (1 - Hcdn);
  const originGbps = cdnMissGbps * (1 - Hs);
  const fillGbps = mode === 'pull' ? totalGbps * cov * (1 - ispHit) : 0;
  // Step 9
  const GBmonth = (totalGbps * K.AVG_TO_PEAK * K.SEC_PER_MONTH) / 8;
  const cdn$ = GBmonth * cdnShare * p.egress;
  const appliances = ispShare > 0 ? Math.ceil(ispGbps / K.OCA_GBPS) : 0;
  const isp$ = appliances * K.OCA_MONTH;
  const storage$ = (p.N * K.TITLE_MIN * sumB * 60) / 8 / 1000 * K.STORAGE_GB_MO;
  const minutes = (p.V * K.AVG_TO_PEAK * K.SEC_PER_MONTH) / 60;
  const per1k = (cdn$ + isp$ + storage$) / Math.max(minutes / 1000, 1e-9);
  const cfStream$ = (minutes / 1000) * 1.0 + ((p.N * K.TITLE_MIN) / 1000) * 5.0;
  const mux$ = Math.max(0, minutes - 100_000) * 0.001 + p.N * K.TITLE_MIN * 0.003;
  return {
    ispShare, ispHit, cdnShare, Hcdn, Hs, totalGbps, ispGbps, cdnGbps, cdnMissGbps, originGbps, fillGbps, rebuffer: a.rebuffer,
    avgMbps: a.avgMbps, startupP90: a.startupQ[7], stallLow: a.lowStall, cannotSustain: a.cannotSustain, ttfbMs, cdn$, isp$,
    storage$, per1k, minutes, cfStream$, mux$, appliances, fillCut, ispFailed, shieldFailed, topMbps: ladderB[ladderB.length - 1],
    dipS: dip.s, dipDepth: dip.depth,
  };
}

// ---------------------------------------------------------------------------
// Model

export interface Model {
  params: SimParams;
  ing: Ingest;
  del: Delivery;
  workersFailed: boolean;
  apiFailed: boolean;
  storeDown: boolean;
  events: { ingest: string[]; delivery: string[] };
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const U = Math.max(0, s.qps);
  const workersFailed = s.failedNodeIds.includes('workers');
  const apiFailed = s.failedNodeIds.includes('upload-api');
  const storeDown = s.failedNodeIds.includes('store');
  const ing = ingest(p, U, workersFailed);
  const del = delivery(p, s.failedNodeIds.includes('isp'), s.failedNodeIds.includes('shield'), s.partitioned);
  const m: Model = { params: p, ing, del, workersFailed, apiFailed, storeDown, events: { ingest: [], delivery: [] } };
  buildEvents(m);
  return m;
}

function buildEvents(m: Model) {
  const p = m.params;
  const g = m.ing;
  const d = m.del;
  const e = m.events.ingest;
  const phi = p.drops / 60;
  if (p.uploadMode === 'single' && phi > 0 && g.Tup > 1.2 * g.Traw) {
    e.push(
      `Each attempt must survive ${num(g.Traw)} min without a drop; at ${p.drops}/h that happens with probability ${fmtPct(Math.exp(-Math.min(phi * g.Traw, 50)), 2)}. Expected time ${fmtMin(g.Tup)}; ${fmtPct(g.fail3, 0)} of uploads give up after 3 tries. Resumable parts make each attempt ${num(((g.Traw / Math.max(Math.ceil((g.fileGB * 1000) / (p.partMiB * 1.048576)), 1)) * 60))} s long.`,
    );
  }
  if (g.partsOverLimit) {
    e.push(`${g.parts.toLocaleString()} parts of ${p.partMiB} MiB exceeds S3's ${K.S3_MAX_PARTS.toLocaleString()}-part limit for this file; raise the part size.`);
  }
  if (m.apiFailed) {
    e.push(
      p.uploadMode === 'single'
        ? 'Every in-flight single PUT is lost and restarts from byte 0.'
        : 'Resumable sessions survive; clients query the persisted offset and resume when the API returns.',
    );
  }
  const top = g.top;
  if (p.granularity === 'whole' && g.theta > 0 && top.pRestart > 0.05) {
    e.push(
      `The ${top.name} task runs ${num(top.T, 0)} worker-min; at ${p.reclaim}%/h a reclaim hits it with probability ${fmtPct(top.pRestart, 0)} and it restarts from zero. Expected ${num(top.E, 0)} worker-min (${num(top.E / Math.max(top.T, 1e-9))}×). Chunking into ${p.chunkS} s tasks makes each one shorter than the 2-minute notice.`,
    );
  }
  if (!p.drain && g.theta > 0) {
    e.push('Without draining on the 2-minute notice, even short tasks lose their partial work on every reclaim.');
  }
  if (p.granularity === 'chunked' && g.overheadPct > 0.2) {
    e.push(`${p.chunkS} s chunks spend ${fmtPct(g.overheadPct, 0)} of worker time on scheduling and startup; longer chunks amortise it.`);
  }
  if (g.rho >= 1) {
    e.push(
      p.priority
        ? `The fast-start lane needs only ${fmtPct(g.rhoHi, 0)} of the fleet, so ${LADDER[FAST_IDX].name} is playable in ${fmtMin(g.ttpFast)} while higher rungs wait.`
        : `Demand ${fmtRate(g.demand)} worker-min/min exceeds ${fmtRate(g.Weff)} workers: the shared queue grows ${num(g.backlogGrowth)} min of work per minute and nothing becomes playable until the spike passes or the fleet scales.`,
    );
  }
  if (m.workersFailed) {
    e.push(
      `The spot pool was reclaimed; ${K.ON_DEMAND_FLOOR * 100}% on-demand floor (${fmtRate(g.Weff)} workers) remains. ${p.priority ? 'The fast-start lane keeps new uploads watchable.' : 'Every task now queues behind the backlog.'}`,
    );
  }
  if (p.outputs === 'inPlace' && g.pVideo > 0) {
    e.push(
      `${fmtPct(g.pVideo, 1)} of videos have at least one restarted task. Writing to fixed keys and appending to the playlist as segments finish lets a player fetch segments from two different encodes, or a playlist entry whose segment is being rewritten. Write each attempt to a new key and publish the manifest once, atomically.`,
    );
  }
  if (p.topRungs === 'hot') {
    const lazyPct = g.fullCompute$ > 0 ? 1 - g.compute$ / g.fullCompute$ : 0;
    e.push(
      `Only ${p.hotShare}% of uploads get ≥ 1080p rungs; storage added drops from ${num(g.fullTBday)} to ${num(g.TBday)} TB/day and compute by ${fmtPct(lazyPct, 0)}.`,
    );
  }
  if (p.reclaim > 0 && g.theta > 0 && p.granularity === 'chunked') {
    e.push('Model: a preempted task restarts from zero; drain protects only the final 2 minutes. Real encoders can checkpoint inside a task.');
  }
  const v = m.events.delivery;
  if (p.abr === 'fixed' && d.cannotSustain > 0) {
    v.push(`Viewers below ${num(d.topMbps)} Mbps stall: ${fmtPct(d.cannotSustain, 0)} of sessions cannot sustain the top rung. Rebuffer ratio ${fmtPct(d.rebuffer, 0)}.`);
  }
  if (p.abr === 'throughput' && d.stallLow > 1) {
    v.push(
      `During a ${d.dipS} s dip to ${d.dipDepth * 100}% of throughput, the throughput estimate lags and the player drains its ${p.bufferS} s buffer: ${num(d.stallLow, 0)} s of stalls per minute in the lower quantiles. Buffer-based selection steps down as the buffer drains.`,
    );
  }
  if (p.isp === 'prefill' && !d.ispFailed) {
    v.push(
      `${fmtPct(d.ispShare, 0)} of bytes come from caches inside ISPs, pre-positioned during the off-peak fill window; only the tail reaches the CDN. (Assumes a perfect popularity forecast: an upper bound.)`,
    );
  }
  if (p.isp === 'pull' && !d.ispFailed) {
    v.push(`ISP caches fill on demand: steady hit ratio is LRU's (${fmtPct(d.ispShare, 0)} of bytes), and new titles are fetched at peak.`);
  }
  if (d.fillCut && p.isp !== 'off' && !d.ispFailed) {
    v.push(
      p.isp === 'prefill'
        ? "Tonight's fill fails; today's viewing is unaffected, tomorrow's new titles will miss."
        : 'Pull-through misses cannot fill, so steering sends those requests to the CDN (+latency).',
    );
  }
  if (d.ispFailed) v.push('ISP-embedded caches are down: steering sends all traffic to the CDN.');
  if (d.shieldFailed) {
    v.push(`CDN misses go straight to the object store (see M11 for shield math): origin egress ${num(d.originGbps)} Gbps.`);
  }
  v.push(
    `At ${fmtRate(d.minutes)} minutes/month you pay $${num(d.per1k, 3)} per 1,000 min; managed list price ≈ $1.00 per 1,000 min delivered.`,
  );
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS: CanvasGroup[] = [
  { id: 'ingest', label: 'Ingest & transcoding', x: 1, y: 6, w: 82, h: 32 },
  { id: 'delivery', label: 'Delivery (M11 tiers reused)', x: 1, y: 56, w: 75, h: 42 },
];

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const g = m.ing;
  const d = m.del;
  return [
    { id: 'uploader', label: 'Creators', kind: 'client', x: 5, y: 22, sublabel: `${fmtRate(g.U)}/min · ${p.D} min each`, failable: false },
    {
      id: 'upload-api',
      label: 'Upload API (sessions)',
      kind: 'service',
      x: 19,
      y: 22,
      sublabel: p.uploadMode === 'single' ? 'single PUT' : `resumable ${p.partMiB} MiB parts`,
    },
    { id: 'preproc', label: 'Preprocessor / DAG builder', kind: 'service', x: 33, y: 22, sublabel: `${num(g.nTasks, 0)} tasks/upload`, failable: false },
    {
      id: 'queue',
      label: 'Task queues (hi / lo)',
      kind: 'queue',
      x: 47,
      y: 22,
      sublabel: `wait hi ${fmtMin(g.WqHi)} · lo ${fmtMin(g.WqLo)}`,
      failable: false,
    },
    { id: 'workers', label: 'Spot encode workers', kind: 'service', x: 61, y: 22, sublabel: `${fmtRate(g.Weff)} workers · ${fmtPct(g.rho, 0)}` },
    { id: 'packager', label: 'Packager + manifest', kind: 'service', x: 75, y: 22, sublabel: p.outputs === 'writeOnce' ? 'atomic publish' : 'in-place', failable: false },
    { id: 'store', label: 'Object store (mezzanine + segments)', kind: 'storage', x: 91, y: 50, sublabel: `+${num(g.TBday, 0)} TB/day` },
    {
      id: 'viewers',
      label: 'Viewers',
      kind: 'client',
      x: 5,
      y: 78,
      sublabel: `${fmtRate(p.V)} concurrent · median ${p.medianMbps} Mbps`,
      failable: false,
    },
    { id: 'steering', label: 'Playback steering', kind: 'lb', x: 19, y: 78, sublabel: `ABR: ${ABR_LABEL[p.abr]}`, failable: false },
    { id: 'isp', label: 'ISP-embedded caches', kind: 'cache', x: 40, y: 66, sublabel: p.isp === 'off' ? 'off' : `${fmtPct(d.ispShare, 0)} of bytes` },
    { id: 'cdn', label: 'CDN edge', kind: 'cache', x: 40, y: 90, sublabel: `hit ${fmtPct(d.Hcdn, 0)}`, failable: false },
    { id: 'shield', label: 'Origin shield', kind: 'cache', x: 66, y: 84, sublabel: `hit ${fmtPct(d.Hs, 0)}` },
  ];
}

export const ABR_LABEL: Record<Abr, string> = { fixed: 'fixed top rung', throughput: 'throughput', buffer: 'buffer' };

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-up', from: 'uploader', to: 'upload-api' },
    { id: 'e-pre', from: 'upload-api', to: 'preproc' },
    { id: 'e-enq', from: 'preproc', to: 'queue' },
    { id: 'e-work', from: 'queue', to: 'workers' },
    { id: 'e-retry', from: 'workers', to: 'queue', async: true },
    { id: 'e-pack', from: 'workers', to: 'packager' },
    { id: 'e-pub', from: 'packager', to: 'store' },
    { id: 'e-view', from: 'viewers', to: 'steering' },
    { id: 'e-isp', from: 'steering', to: 'isp' },
    { id: 'e-cdn', from: 'steering', to: 'cdn' },
    { id: 'e-fill', from: 'isp', to: 'shield', async: true },
    { id: 'e-cs', from: 'cdn', to: 'shield' },
    { id: 'e-so', from: 'shield', to: 'store' },
  ];
}

export const PARTITION = { label: 'Cut ISP caches from the fill path', severs: ['e-fill'] };

const gbps = (v: number) => `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} Gbps`;

export function toResult(m: Model, view: View): SimulationResult {
  const p = m.params;
  const g = m.ing;
  const d = m.del;
  const ing = view === 'ingest';
  const health = (h: NodeHealth): Partial<NodeStatus> => ({ health: h });
  const nodes: Record<string, Partial<NodeStatus>> = {
    uploader: health('healthy'),
    'upload-api': health(g.fail3 > 0.1 ? 'critical' : g.Tup > 2 * g.Traw ? 'degraded' : 'healthy'),
    preproc: health('healthy'),
    queue: health(g.rho >= 1 ? 'critical' : g.WqLo > 10 ? 'degraded' : 'healthy'),
    workers: { health: g.rho >= 1 ? 'critical' : g.rho > 0.8 ? 'degraded' : 'healthy', utilization: Math.min(g.rho, 10) },
    packager: health(p.outputs === 'inPlace' && g.exposedDay > 0 ? 'critical' : 'healthy'),
    store: health('healthy'),
    viewers: health('healthy'),
    steering: health(d.rebuffer > 0.05 ? 'critical' : d.rebuffer > 0.01 ? 'degraded' : 'healthy'),
    isp: health(d.fillCut && p.isp === 'pull' ? 'degraded' : 'healthy'),
    cdn: health('healthy'),
    shield: health('healthy'),
  };
  const idle: Partial<EdgeStatus> = { state: 'idle' };
  const on = (label: string): Partial<EdgeStatus> => ({ state: 'active', label });
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-up': ing ? on(`${num(g.U * g.fileGB, 0)} GB/min`) : idle,
    'e-pre': ing ? on(p.granularity === 'chunked' ? 'chunks as they land' : 'after upload completes') : idle,
    'e-enq': ing ? on(`${fmtRate(g.taskRate)}/min tasks`) : idle,
    'e-work': ing ? on(`${fmtRate(g.demand)} worker-min/min`) : idle,
    'e-retry': ing ? (g.restartsPerMin > 0 ? on(`${fmtRate(g.restartsPerMin)}/min restarts`) : idle) : idle,
    'e-pack': ing ? on('segments') : idle,
    'e-pub': ing ? on('manifest publish') : idle,
    'e-view': !ing ? on(gbps(d.totalGbps)) : idle,
    'e-isp': !ing && d.ispShare > 0 ? on(gbps(d.ispGbps)) : idle,
    'e-cdn': !ing ? on(gbps(d.cdnGbps)) : idle,
    'e-fill': !ing && p.isp !== 'off' && !d.ispFailed ? on(p.isp === 'prefill' ? 'off-peak fill' : `pull-through ${gbps(d.fillGbps)}`) : idle,
    'e-cs': !ing ? on(`${gbps(d.cdnMissGbps)} misses`) : idle,
    'e-so': !ing ? on(gbps(d.originGbps)) : idle,
  };

  let metrics: CanvasMetric[];
  if (ing) {
    const upLabel = `${fmtMin(g.Tup)} (${num(g.Tup / Math.max(g.Traw, 1e-9))}× raw) · ${fmtPct(g.fail3, 0)} abandon after 3 tries`;
    const r = g.Tup / Math.max(g.Traw, 1e-9);
    metrics = [
      { label: 'Upload time', value: upLabel, tone: r <= 1.2 && g.fail3 < 0.01 ? 'ok' : r <= 2 && g.fail3 < 0.1 ? 'warn' : 'bad', hint: 'Expected wall-clock upload time under mobile drops (rate φ): single PUT restarts from byte 0 on every drop as (e^(φT) − 1)/φ, while resumable parts retry only the active chunk as parts × (e^(φ·tp) − 1)/φ.' },
      {
        label: 'Fleet utilisation',
        value: g.rho >= 1 ? `saturated: +${num(g.backlogGrowth)} min of work per min` : `${fmtPct(g.rho, 0)} of ${fmtRate(g.Weff)} workers`,
        tone: loTone(g.rho, 0.7, 1),
        hint: 'Fleet load ρ = (uploads/min × worker-min per upload including rework and overhead) ÷ active workers. Above 100%, backlog grows continuously.',
      },
      {
        label: 'Work wasted',
        value: `${fmtPct(g.waste, 0)} (rework ${fmtPct(g.reworkPct, 0)} · overhead ${fmtPct(g.overheadPct, 0)})`,
        tone: loTone(g.waste, 0.05, 0.2),
        hint: 'Share of busy worker-minutes not doing useful encoding: spot reclaim rework from (e^(θL) − 1)/θ over unprotected task length L, plus 2 s per-task startup/scheduling overhead.',
      },
      { label: `First playable (${LADDER[FAST_IDX].name})`, value: fmtMin(g.ttpFast), tone: loTone(g.ttpFast, 2, 30), hint: 'Time until the fast-start 360p rendition is watchable: upload duration + high-priority queue wait (Sakasegawa/Cobham approx) + 360p encode + 0.2 min packaging.' },
      { label: 'All rungs ready', value: fmtMin(g.ttpAll), tone: loTone(g.ttpAll, 30, 360), hint: p.topRungs === 'hot' ? 'Time until all eager baseline rungs (<1080p) finish; ≥1080p rungs wait lazily until views cross the popularity threshold.' : 'Time until the full ladder finishes: upload duration + low-priority queue wait + slowest rung encode + 0.2 min packaging.' },
      {
        label: 'Output exposure',
        value:
          p.outputs === 'writeOnce'
            ? '0 (write-once)'
            : `${fmtRate(g.exposedDay)}/day videos (${fmtPct(g.pVideo, 1)}) with retried tasks writing in place`,
        tone: p.outputs === 'writeOnce' || g.exposedDay === 0 ? 'ok' : 'bad',
        hint: 'Videos per day with at least one retried task while writing in-place to fixed seg_n keys — exposing players or CDN caches to mixed attempts or torn playlists. Zero with write-once keys + atomic manifest swap.',
      },
      { label: 'Storage added', value: `${num(g.TBday, 0)} TB/day · +${fmtMoney(g.storage$)}/month per day`, tone: 'neutral', hint: 'Daily storage added across all encoded rungs (assuming average upload traffic is 50% of the peak slider), plus the recurring monthly object-store bill added each day.' },
      { label: 'Compute / month', value: fmtMoney(g.compute$), tone: 'neutral', hint: `Monthly transcode compute bill at average load (50% of peak slider), priced at indicative $${K.WORKER_MIN_SPOT}/worker-min on spot (×3 on-demand).` },
    ];
  } else {
    metrics = [
      { label: 'Rebuffer ratio', value: fmtPct(d.rebuffer, 1), tone: loTone(d.rebuffer, 0.005, 0.02), hint: 'Average share of viewing time spent stalled (stall ÷ (play + stall)) across 9 lognormal viewer-bandwidth quantiles, including the configured network dip. Above ~2% drives viewer abandonment.' },
      { label: 'Avg bitrate', value: `${num(d.avgMbps)} Mbps`, tone: 'neutral', hint: 'Average video bitrate delivered across all 9 viewer-bandwidth quantiles, weighted across steady playback and the network dip window.' },
      { label: 'Startup p90 (approx)', value: `${num(d.startupP90)} s`, tone: loTone(d.startupP90, 2, 5), hint: 'Approximate 90th-percentile time-to-first-frame (8th of 9 bandwidth quantiles): blended ISP/CDN/origin TTFB plus downloading the first 4 s segment at the ABR policy start rung.' },
      { label: 'Served from ISP caches', value: `${fmtPct(d.ispShare, 0)} · ${gbps(d.ispGbps)}`, tone: 'neutral', hint: p.isp === 'prefill' ? 'Share of bytes served from ISP-embedded appliances pre-loaded off-peak (upper bound assuming a perfect popularity forecast).' : 'Share of bytes served from ISP-embedded appliances filled on demand via LRU (reusing the M11 Che hit-ratio solver).' },
      {
        label: 'Origin egress',
        value: `${gbps(d.originGbps)} (CDN hit ${fmtPct(d.Hcdn, 0)}, shield ${fmtPct(d.Hs, 0)})`,
        tone: loTone(d.originGbps / Math.max(d.totalGbps, 1e-9), 0.01, 0.05),
        hint: 'Traffic reaching object storage after ISP caches, CDN edge PoPs, and Origin Shield: CDN bytes × (1 − CDN hit) × (1 − shield hit), using M11 tiered cache math.',
      },
      { label: 'Cost per 1,000 min', value: `$${num(d.per1k, 3)}`, tone: 'neutral', hint: 'Self-built unit cost per 1,000 viewer-minutes: (monthly CDN egress + ISP appliances + catalog storage) ÷ thousands of minutes watched. Compare against ~$1.00 managed list price.' },
      { label: 'Managed equivalent', value: `Cloudflare Stream ${fmtMoney(d.cfStream$)} · Mux ${fmtMoney(d.mux$)} / month (list)`, tone: 'neutral', hint: 'Estimated monthly bill on managed platforms (list prices, verified Dec 2026): Cloudflare Stream ($1/1,000 min delivered + $5/1,000 min stored) vs. Mux ($0.001/min delivered after 100k free + $0.003/min stored).' },
      { label: 'Delivery / month', value: `${fmtMoney(d.cdn$ + d.isp$)} + storage ${fmtMoney(d.storage$)}`, tone: 'neutral', hint: `Combined monthly CDN egress + ${d.appliances} ISP cache appliance(s) at indicative $${K.OCA_MONTH}/month per ${K.OCA_GBPS} Gbps, alongside monthly catalog storage cost.` },
    ];
  }
  if (m.storeDown) {
    metrics = metrics.map((x) => ({ ...x, value: 'n/a (store down)', tone: 'bad' as MetricTone }));
  }
  return { nodes, edges, metrics, events: ing ? m.events.ingest : m.events.delivery };
}

export function makeModel(p: SimParams): (s: CanvasSimState) => Model {
  let lastKey = '';
  let last: Model | null = null;
  return (s) => {
    const key = `${s.qps}|${[...s.failedNodeIds].sort().join(',')}|${s.partitioned}`;
    if (last && key === lastKey) return last;
    last = compute(p, s);
    lastKey = key;
    return last;
  };
}

// ---------------------------------------------------------------------------
// §2.7 Panel data

export interface WorkerBar {
  useful: number;
  overhead: number;
  rework: number;
  idle: number;
}
export function workerBar(g: Ingest): WorkerBar {
  const busy = Math.min(g.rho, 1);
  const s = Math.max(g.spent, 1e-9);
  return { useful: (busy * g.work) / s, overhead: (busy * g.overhead) / s, rework: (busy * g.rework) / s, idle: 1 - busy };
}

export interface ChunkPoint {
  label: string;
  ready: number;
  waste: number;
}
export function chunkSweep(p: SimParams, s: CanvasSimState): ChunkPoint[] {
  const workersFailed = s.failedNodeIds.includes('workers');
  const mk = (label: string, q: Partial<SimParams>): ChunkPoint => {
    const g = ingest({ ...p, ...q }, Math.max(0, s.qps), workersFailed);
    return { label, ready: finite(g.ttpAll), waste: finite(g.waste * 100) };
  };
  return [
    ...CHUNK_STEPS.map((c) => mk(`${c} s`, { granularity: 'chunked', chunkS: c })),
    mk('whole', { granularity: 'whole' }),
  ];
}
export function currentChunkLabel(p: SimParams): string {
  return p.granularity === 'whole' ? 'whole' : `${p.chunkS} s`;
}

export interface BytesBar {
  isp: number;
  cdn: number;
  origin: number;
}
export function bytesBar(d: Delivery): BytesBar {
  const cdnHit = d.cdnShare * d.Hcdn;
  const origin = Math.max(1 - d.ispShare - cdnHit, 0);
  return { isp: d.ispShare, cdn: cdnHit, origin };
}

export const BW_SWEEP = [1, 2, 3, 5, 8, 12, 25] as const;
export interface BwPoint {
  bw: number;
  fixed: number;
  throughput: number;
  buffer: number;
}
export function bwSweep(p: SimParams, d: Delivery): BwPoint[] {
  const ladderB = ladderOf(p.ladder).map((r) => r.b);
  const dip = DIP[p.dip];
  const f = (policy: Abr, bw: number) =>
    finite(abr(ladderB, policy, bw, dip.s, dip.depth, p.bufferS, d.ttfbMs / 1000).rebuffer * 100);
  return BW_SWEEP.map((bw) => ({ bw, fixed: f('fixed', bw), throughput: f('throughput', bw), buffer: f('buffer', bw) }));
}

// ---------------------------------------------------------------------------
// §2.9 Presets

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  incident: string;
  view: View;
  params: Partial<SimParams>;
  state: CanvasSimState;
}
const st = (qps: number, failed: string[] = []): CanvasSimState => ({ qps, failedNodeIds: failed, partitioned: false });

export const PRESETS: FailurePreset[] = [
  {
    id: 'feature-films',
    label: 'Feature films, whole-file encodes on spot',
    blurb: '2 uploads/min · 120-min sources · 7 rungs · whole file · 10%/h reclaims: the 2160p task wastes most of its time. Try Chunked.',
    incident: '"Transcoding is retryable, so run it all on spot" (RFC flaw whole-file-spot-tasks).',
    view: 'ingest',
    params: { D: 120, ladder: '7', granularity: 'whole', reclaim: 10, drain: true, uplink: 50, uploadMode: 'resumable' },
    state: st(2),
  },
  {
    id: 'viral-spike',
    label: 'Viral spike on one FIFO',
    blurb: '1,500 uploads/min with no fast-start lane: nothing is playable until the backlog clears. Turn Fast-start rung first on.',
    incident: 'Upload burst (breaking news, a Super Bowl ad); SVE used high/low priority queues.',
    view: 'ingest',
    params: { D: 5, ladder: '5', granularity: 'chunked', chunkS: 30, W: 10_000, priority: false },
    state: st(1_500),
  },
  {
    id: 'single-put',
    label: 'Mobile single-PUT upload',
    blurb: '2.7 GB over 10 Mbps with 10 drops/h: ~99% give up. Switch to Resumable parts.',
    incident: 'Phone uploads restarted from byte 0 (RFC flaw single-put-upload).',
    view: 'ingest',
    params: { D: 30, uplink: 10, drops: 10, uploadMode: 'single' },
    state: st(300),
  },
  {
    id: 'top-rung-mobile',
    label: 'Top rung on mobile networks',
    blurb: '7 rungs (top 16 Mbps), median 3 Mbps, ABR pinned to the top rung. Try Throughput, then a 30 s dip with a 10 s buffer.',
    incident: 'Player pinned to the highest rendition "for quality".',
    view: 'delivery',
    params: { ladder: '7', medianMbps: 3, abr: 'fixed' },
    state: st(300),
  },
];
