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

// ===========================================================================
// Edge & Origin Lab: Che approximation + TTL bound, closed form (spec §2). No randomness.

export type View = 'delivery' | 'durability';
export type Routing = 'geodns' | 'anycast';
export type Purge = 'none' | 'one' | 'tag' | 'all';
export type PurgeType = 'hard' | 'soft';
export type CacheKey = 'normalised' | 'signature';
export type OriginType = 's3One' | 's3Hashed' | 'fleet';
export type Hosting = 'same' | 'other';
export type Scheme = 'rep3' | 'rs63' | 'rs104x3' | 'rs104x1';
export type Region = 'na' | 'eu' | 'ap';

export interface SimParams {
  // delivery primary
  edgePct: number;
  shield: boolean;
  routing: Routing;
  purge: Purge;
  // catalog & cache
  M: number;
  alpha: number;
  P: number;
  ttlS: number;
  shieldPct: number;
  objKB: number;
  cacheKey: CacheKey;
  // purge & fill
  purgeType: PurgeType;
  collapsing: boolean;
  staleOnError: boolean;
  // origin
  originType: OriginType;
  hosting: Hosting;
  // routing
  dnsTtl: number;
  edgeCap: number;
  // durability
  storedPB: number;
  scheme: Scheme;
  diskTB: number;
  repairGBs: number;
  azPermanent: boolean;
}

export const DEFAULT_PARAMS: SimParams = {
  edgePct: 5,
  shield: true,
  routing: 'anycast',
  purge: 'none',
  M: 2_000_000,
  alpha: 1.0,
  P: 10,
  ttlS: 86_400,
  shieldPct: 50,
  objKB: 200,
  cacheKey: 'normalised',
  purgeType: 'hard',
  collapsing: true,
  staleOnError: false,
  originType: 's3Hashed',
  hosting: 'same',
  dnsTtl: 300,
  edgeCap: 120_000,
  storedPB: 10,
  scheme: 'rs63',
  diskTB: 20,
  repairGBs: 10,
  azPermanent: false,
};

export const QPS_CONTROL = { min: 1_000, max: 1_000_000, step: 1_000, initial: 100_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 100_000, failedNodeIds: [], partitioned: false };

export const EDGE_STEPS = [0.5, 1, 5, 20, 100] as const;
export const M_STEPS = [200_000, 2_000_000, 20_000_000] as const;
export const ALPHA_STEPS = [0.7, 0.8, 0.9, 1.0, 1.1] as const;
export const P_STEPS = [1, 10, 40] as const;
export const TTL_STEPS = [300, 3_600, 86_400, 604_800] as const;
export const TTL_LABEL: Record<number, string> = { 300: '5 min', 3_600: '1 h', 86_400: '24 h', 604_800: '7 d' };
export const SHIELD_STEPS = [10, 50, 100] as const;
export const OBJ_STEPS = [20, 200, 2_000] as const;
export const DNS_STEPS = [30, 60, 300, 3_600] as const;
export const CAP_STEPS = [60_000, 120_000, 250_000] as const;
export const PB_STEPS = [1, 10, 50, 100] as const;
export const DISK_STEPS = [8, 20, 30] as const;
export const REPAIR_STEPS = [1, 5, 10, 50] as const;

export const K = {
  SHARE: { na: 0.45, eu: 0.35, ap: 0.2 } as Record<Region, number>,
  NEIGHBOUR: { na: 'eu', eu: 'na', ap: 'na' } as Record<Region, Region>,
  B: 160,
  FETCH_L_S: 0.15,
  RTT_CLIENT_EDGE: 15,
  EDGE_SERVE_MS: 5,
  RTT_EDGE_SHIELD: { na: 15, eu: 80, ap: 150 } as Record<Region, number>,
  RTT_SHIELD_ORIG: 2,
  ORIGIN_MS: 40,
  REROUTE_MS: { na: 80, eu: 80, ap: 150 } as Record<Region, number>,
  ANYCAST_SUBOPT: 0.2,
  ANYCAST_PENALTY_MS: 25,
  GEODNS_MISMAP: 0.1,
  GEODNS_PENALTY_MS: 60,
  HC_DETECT_S: 30,
  BGP_CONV_S: 20,
  STALE_RESOLVER: 0.02,
  STALE_HOLD_S: 3600,
  ORIGIN_CAP: { s3One: 11_000, s3Hashed: 88_000, fleet: 60_000 } as Record<OriginType, number>,
  REVALIDATE_W: 0.2,
  CDN_PER_GB: 0.02,
  ORIGIN_XFER_GB: { same: 0, other: 0.09 } as Record<Hosting, number>,
  ORIGIN_GET_1K: 0.0004,
  SHIELD_PER_10K: 0.009,
  AVG_TO_PEAK: 0.5,
  SEC_PER_MONTH: 2_592_000,
  WAIT_CAP_MS: 5000,
  TIME_CAP_S: 604_800,
  RAW_TB_MONTH: 4,
  INTER_AZ_PER_GB: 0.02,
} as const;

export const REGIONS: Region[] = ['na', 'eu', 'ap'];
const RNAME: Record<Region, string> = { na: 'NA', eu: 'EU', ap: 'AP' };

// ---------------------------------------------------------------------------
// Helpers

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e12) return '>1T';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 100) return v.toFixed(0);
  if (v >= 10) return v.toFixed(1);
  if (v === 0) return '0';
  return v.toFixed(2);
}
export function fmtPct(f: number): string {
  const v = Math.max(0, finite(f)) * 100;
  if (v === 0) return '0%';
  if (v < 1) return `${v.toFixed(2)}%`;
  if (v < 10) return `${v.toFixed(1)}%`;
  if (v >= 10_000) return '>10,000%';
  return `${v.toFixed(0)}%`;
}
export function fmtDur(s: number): string {
  const v = Math.max(0, finite(s));
  if (v >= K.TIME_CAP_S) return '>7 d';
  if (v < 1) return `${(v * 1000).toFixed(0)} ms`;
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} s`;
  if (v < 3600) return `${(v / 60).toFixed(v < 600 ? 1 : 0)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}
export function fmtMs(ms: number): string {
  const v = Math.max(0, finite(ms));
  if (v >= K.WAIT_CAP_MS) return '>5 s (saturated)';
  return v < 10 ? `${v.toFixed(1)} ms` : `${v.toFixed(0)} ms`;
}
export function fmtMoney(d: number): string {
  const v = Math.max(0, finite(d));
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${v.toFixed(0)}`;
}

const hiTone = (v: number, ok: number, warn: number): MetricTone => (v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
const loTone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// Step 1: popularity bins

export interface Bins {
  n: number[];
  p: number[];
}

function harmonic(n: number, a: number): number {
  if (n <= 0) return 0;
  const head = Math.min(n, 1000);
  let s = 0;
  for (let i = 1; i <= head; i++) s += Math.pow(i, -a);
  if (n > 1000) {
    s += a === 1 ? Math.log(n / 1000) : (Math.pow(n, 1 - a) - Math.pow(1000, 1 - a)) / (1 - a);
  }
  return s;
}

const binCache = new Map<string, Bins>();
export function makeBins(M: number, alpha: number): Bins {
  const key = `${M}|${alpha}`;
  const hit = binCache.get(key);
  if (hit) return hit;
  const ends: number[] = [];
  let prev = 0;
  for (let j = 1; j <= K.B; j++) {
    let e = Math.round(Math.pow(M, j / K.B));
    if (e <= prev) e = prev + 1;
    if (e >= M) break;
    ends.push(e);
    prev = e;
  }
  ends.push(M);
  const total = harmonic(M, alpha);
  const n: number[] = [];
  const p: number[] = [];
  let a = 0;
  for (const b of ends) {
    const cnt = b - a;
    n.push(cnt);
    p.push((harmonic(b, alpha) - harmonic(a, alpha)) / total / cnt);
    a = b;
  }
  const out = { n, p };
  binCache.set(key, out);
  return out;
}

/** Characteristic time tau: sum n_b (1 - exp(-x_b tau)) = S. */
export function solveTau(n: number[], x: ArrayLike<number>, S: number, M: number): number {
  if (S >= M) return 1e12;
  let lo = 1e-6;
  let hi = 1e9;
  for (let it = 0; it < 80; it++) {
    const mid = Math.sqrt(lo * hi);
    let f = 0;
    for (let b = 0; b < n.length; b++) f += n[b] * (1 - Math.exp(-Math.min(x[b] * mid, 50)));
    if (f < S) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

// ---------------------------------------------------------------------------
// Durability (step D)

export interface SchemeInfo {
  k: number;
  m: number;
  overhead: number;
  label: string;
  cases: { prob: number; frags: [number, number, number] }[];
}

export const SCHEMES: Record<Scheme, SchemeInfo> = {
  rep3: { k: 1, m: 2, overhead: 3, label: '3× replication (1 copy per AZ)', cases: [{ prob: 1, frags: [1, 1, 1] }] },
  rs63: { k: 6, m: 3, overhead: 9 / 6, label: 'RS(6,3), 3 fragments per AZ', cases: [{ prob: 1, frags: [3, 3, 3] }] },
  rs104x3: {
    k: 10,
    m: 4,
    overhead: 1.4,
    label: 'RS(10,4) striped over 3 AZs (5/5/4)',
    cases: [
      { prob: 1 / 3, frags: [4, 5, 5] },
      { prob: 1 / 3, frags: [5, 4, 5] },
      { prob: 1 / 3, frags: [5, 5, 4] },
    ],
  },
  rs104x1: { k: 10, m: 4, overhead: 1.4, label: 'RS(10,4) in one AZ', cases: [{ prob: 1, frags: [14, 0, 0] }] },
};

function choose(n: number, x: number): number {
  if (x < 0 || x > n) return 0;
  let r = 1;
  for (let i = 1; i <= x; i++) r = (r * (n - x + i)) / i;
  return r;
}

export interface Durability {
  scheme: Scheme;
  info: SchemeInfo;
  failedAZ: number;
  raw: number;
  avail: number;
  spare: number | null;
  degraded: number;
  diskRepairTB: number;
  diskRepairS: number;
  permanent: boolean;
  dataLost: boolean;
  reads: number;
  writes: number;
  rebuildS: number;
  crossAZ: number;
  storage$: number;
}

export function durability(p: SimParams, failedAZs: boolean[]): Durability {
  const info = SCHEMES[p.scheme];
  const { k, m } = info;
  const raw = p.storedPB * info.overhead;
  const nFailed = failedAZs.filter(Boolean).length;
  let avail = 0;
  let spare: number | null = null;
  let degNum = 0;
  let eLost = 0;
  for (const c of info.cases) {
    let lost = 0;
    for (let a = 0; a < 3; a++) if (failedAZs[a]) lost += c.frags[a];
    eLost += c.prob * lost;
    if (lost <= m) {
      avail += c.prob;
      const sp = m - lost;
      spare = spare === null ? sp : Math.min(spare, sp);
      if (lost > 0 && p.scheme !== 'rep3') degNum += c.prob * (1 - choose(m, lost) / choose(k + m, lost));
    }
  }
  const degraded = avail > 1e-9 ? degNum / avail : 0;
  const diskRepairTB = p.scheme === 'rep3' ? p.diskTB : k * p.diskTB;
  const diskRepairS = Math.min((diskRepairTB * 1000) / Math.max(p.repairGBs, 1e-9), K.TIME_CAP_S);
  const dataLost = p.azPermanent && nFailed > 0 && avail < 1 - 1e-9;
  const reads = p.storedPB;
  const writes = (raw * eLost) / (k + m);
  const rebuildS = Math.min((Math.max(reads, writes) * 1e6) / Math.max(p.repairGBs, 1e-9), K.TIME_CAP_S);
  const crossAZ = (reads + writes) * 1e6 * K.INTER_AZ_PER_GB;
  return {
    scheme: p.scheme, info, failedAZ: nFailed, raw, avail, spare, degraded, diskRepairTB, diskRepairS,
    permanent: p.azPermanent && nFailed > 0, dataLost, reads, writes, rebuildS, crossAZ,
    storage$: raw * 1000 * K.RAW_TB_MONTH,
  };
}

// ---------------------------------------------------------------------------
// Model

interface RegionEval {
  lambda: number;
  x: Float64Array;
  h: Float64Array;
  res: Float64Array;
  H: number;
  tau: number;
  ttlBoundShare: number;
}

export interface RegionOut {
  region: Region;
  alive: boolean;
  lambda: number;
  rerouted: number;
  H: number;
  load: number;
  shed: number;
  ttfb: number;
  rerouteMs: number;
  missRate: number;
}

export interface Model {
  params: SimParams;
  qps: number;
  bins: Bins;
  failed: Record<Region, boolean>;
  shieldFailed: boolean;
  originFailed: boolean;
  shieldOn: boolean;
  regions: Record<Region, RegionOut>;
  Hall: number;
  edgeMiss: number;
  Hs: number;
  originRps: number;
  originWithShield: number;
  offload: number;
  cap: number;
  rhoO: number;
  originLatMs: number;
  originErr: number;
  avail: number;
  userErr: number;
  staleRescue: number;
  euGray: boolean;
  euErr: number;
  shedFrac: number;
  noEdge: boolean;
  // purge
  w: number;
  originPeak: number;
  purgeAllPeak: number;
  fetches60: number;
  overloadS: number;
  t90: number;
  userMissShare: number;
  herdTop: number;
  // routing
  windowMean: number;
  windowMax: number;
  failedReq: number;
  failedRegions: Region[];
  // ttfb & cost
  worstTtfb: number;
  worstRegion: Region | null;
  cdn$: number;
  origin$: number;
  shield$: number;
  total$: number;
  dur: Durability;
  ttlBound: boolean;
  events: string[];
}

function regionEval(bins: Bins, lambda: number, p: SimParams): RegionEval {
  const nb = bins.n.length;
  const x = new Float64Array(nb);
  const h = new Float64Array(nb);
  const res = new Float64Array(nb);
  const perPoP = lambda / Math.max(p.P, 1);
  for (let b = 0; b < nb; b++) x[b] = perPoP * bins.p[b];
  const S = (p.M * p.edgePct) / 100;
  const sig = p.cacheKey === 'signature';
  const tau = sig ? 0 : solveTau(bins.n, x, S, p.M);
  let num = 0;
  let ttlShare = 0;
  for (let b = 0; b < nb; b++) {
    if (sig) continue;
    const r = 1 - Math.exp(-Math.min(x[b] * tau, 50));
    const t = (x[b] * p.ttlS) / (1 + x[b] * p.ttlS);
    res[b] = r;
    h[b] = Math.min(r, t);
    num += bins.n[b] * x[b] * h[b];
    if (t < r) ttlShare += bins.n[b] * x[b];
  }
  const H = perPoP > 1e-12 ? num / perPoP : 0;
  return { lambda, x, h, res, H: clamp(H, 0, 1), tau, ttlBoundShare: perPoP > 1e-12 ? ttlShare / perPoP : 0 };
}

function percentile(cls: { w: number; lat: number }[], q: number): number {
  const s = [...cls].filter((c) => c.w > 1e-12).sort((a, b) => a.lat - b.lat);
  let cum = 0;
  const tot = s.reduce((a, c) => a + c.w, 0);
  if (tot <= 0) return 0;
  for (const c of s) {
    cum += c.w / tot;
    if (cum >= q) return c.lat;
  }
  return s[s.length - 1].lat;
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const qps = Math.max(0, s.qps);
  const bins = makeBins(p.M, p.alpha);
  const nb = bins.n.length;
  const failed: Record<Region, boolean> = {
    na: s.failedNodeIds.includes('edge-na'),
    eu: s.failedNodeIds.includes('edge-eu'),
    ap: s.failedNodeIds.includes('edge-ap'),
  };
  const shieldFailed = s.failedNodeIds.includes('shield');
  const originFailed = s.failedNodeIds.includes('origin');
  const shieldOn = p.shield && !shieldFailed;
  const failedAZs = [s.failedNodeIds.includes('az-a'), s.failedNodeIds.includes('az-b'), s.failedNodeIds.includes('az-c')];
  const dur = durability(p, failedAZs);
  const avail = originFailed ? 0 : dur.avail;

  // Step 6 (steady): where does each region's traffic land after failover
  const lambdaR: Record<Region, number> = { na: 0, eu: 0, ap: 0 };
  const rerouted: Record<Region, number> = { na: 0, eu: 0, ap: 0 };
  const target: Record<Region, Region | null> = { na: null, eu: null, ap: null };
  for (const r of REGIONS) {
    if (!failed[r]) {
      lambdaR[r] += qps * K.SHARE[r];
      target[r] = r;
      continue;
    }
    let t: Region | null = failed[K.NEIGHBOUR[r]] ? null : K.NEIGHBOUR[r];
    if (!t) t = REGIONS.find((x) => !failed[x]) ?? null;
    target[r] = t;
    if (t) {
      lambdaR[t] += qps * K.SHARE[r];
      rerouted[t] += qps * K.SHARE[r];
    }
  }
  const noEdge = REGIONS.every((r) => failed[r]);
  const euGray = s.partitioned && !failed.eu;

  // Step 2
  const ev: Partial<Record<Region, RegionEval>> = {};
  for (const r of REGIONS) if (!failed[r]) ev[r] = regionEval(bins, lambdaR[r], p);

  // Step 3
  const Lam = new Float64Array(nb);
  let edgeMiss = 0;
  let missNum = 0;
  let missDen = 0;
  const missRate: Record<Region, number> = { na: 0, eu: 0, ap: 0 };
  for (const r of REGIONS) {
    const e = ev[r];
    if (!e) continue;
    let mr = 0;
    for (let b = 0; b < nb; b++) {
      const miss = p.P * e.x[b] * (1 - e.h[b]);
      mr += bins.n[b] * miss;
      missDen += bins.n[b] * p.P * e.x[b] * (1 - e.h[b]);
      missNum += bins.n[b] * p.P * e.x[b] * Math.max(e.res[b] - e.h[b], 0);
      if (!(r === 'eu' && euGray)) Lam[b] += miss;
    }
    missRate[r] = mr;
  }
  for (let b = 0; b < nb; b++) edgeMiss += bins.n[b] * Lam[b];
  const staleRescue = missDen > 1e-12 ? clamp(missNum / missDen, 0, 1) : 0;

  const hs = new Float64Array(nb);
  let tauS = 0;
  if (shieldOn && p.cacheKey !== 'signature') {
    tauS = solveTau(bins.n, Lam, (p.M * p.shieldPct) / 100, p.M);
    for (let b = 0; b < nb; b++) {
      hs[b] = Math.min(1 - Math.exp(-Math.min(Lam[b] * tauS, 50)), (Lam[b] * p.ttlS) / (1 + Lam[b] * p.ttlS));
    }
  }
  let originRps = 0;
  let originWithShield = 0;
  // origin with shield (used by the "shield off" event text)
  {
    const tmp = new Float64Array(nb);
    const tau2 = p.cacheKey === 'signature' ? 0 : solveTau(bins.n, Lam, (p.M * p.shieldPct) / 100, p.M);
    for (let b = 0; b < nb; b++) {
      const h2 =
        p.cacheKey === 'signature'
          ? 0
          : Math.min(1 - Math.exp(-Math.min(Lam[b] * tau2, 50)), (Lam[b] * p.ttlS) / (1 + Lam[b] * p.ttlS));
      tmp[b] = bins.n[b] * Lam[b] * (1 - h2);
      originWithShield += tmp[b];
    }
  }
  for (let b = 0; b < nb; b++) originRps += bins.n[b] * Lam[b] * (shieldOn ? 1 - hs[b] : 1);
  const Hs = edgeMiss > 1e-9 ? clamp(1 - originRps / edgeMiss, 0, 1) : 0;
  const offload = qps > 0 ? clamp(1 - originRps / Math.max(qps, 1e-9), -10, 1) : 0;

  // Step 4
  const cap = K.ORIGIN_CAP[p.originType];
  const rhoO = originRps / cap;
  const originLatMs = rhoO < 1 ? Math.min(K.ORIGIN_MS / Math.max(1 - rhoO, 1e-9), K.WAIT_CAP_MS) : K.WAIT_CAP_MS;
  const originErr = clamp((rhoO > 1 ? 1 - 1 / rhoO : 0) + (1 - avail) * (rhoO > 1 ? 1 / rhoO : 1), 0, 1);
  const originShare = qps > 0 ? originRps / qps : 0;
  let userErr = originErr * originShare * (p.staleOnError ? 1 - staleRescue : 1);

  // Step 6: shed, failover windows, gray failure
  let shedFrac = 0;
  const regions = {} as Record<Region, RegionOut>;
  for (const r of REGIONS) {
    const L = lambdaR[r];
    const shed = rerouted[r] > 0 && L > p.edgeCap ? 1 - p.edgeCap / L : 0;
    shedFrac += (shed * L) / Math.max(qps, 1e-9);
    regions[r] = {
      region: r, alive: !failed[r], lambda: L, rerouted: rerouted[r], H: ev[r]?.H ?? 0, load: L / p.edgeCap, shed, ttfb: 0,
      rerouteMs: 0, missRate: missRate[r],
    };
  }
  const failedRegions = REGIONS.filter((r) => failed[r]);
  let windowMean = 0;
  let windowMax = 0;
  let failedReq = 0;
  for (const r of failedRegions) {
    const lf = qps * K.SHARE[r];
    if (p.routing === 'geodns') {
      windowMean = Math.max(windowMean, K.HC_DETECT_S + p.dnsTtl / 2);
      windowMax = Math.max(windowMax, K.HC_DETECT_S + p.dnsTtl);
      failedReq += lf * (K.HC_DETECT_S + p.dnsTtl / 2) + K.STALE_RESOLVER * lf * K.STALE_HOLD_S;
    } else {
      windowMean = Math.max(windowMean, K.BGP_CONV_S);
      windowMax = Math.max(windowMax, K.BGP_CONV_S);
      failedReq += 0.5 * lf * K.BGP_CONV_S;
    }
  }
  let euErr = 0;
  if (euGray && ev.eu) {
    const ee = ev.eu;
    let num = 0;
    let den = 0;
    for (let b = 0; b < nb; b++) {
      num += bins.n[b] * ee.x[b] * Math.max(ee.res[b] - ee.h[b], 0);
      den += bins.n[b] * ee.x[b] * (1 - ee.h[b]);
    }
    const rescue = den > 1e-12 ? clamp(num / den, 0, 1) : 0;
    euErr = (1 - ee.H) * (p.staleOnError ? 1 - rescue : 1);
  }
  userErr = clamp(userErr + shedFrac + (noEdge ? 1 : 0), 0, 1);

  // Step 7: TTFB p95 per region
  const subShare = p.routing === 'anycast' ? K.ANYCAST_SUBOPT : K.GEODNS_MISMAP;
  const subPen = p.routing === 'anycast' ? K.ANYCAST_PENALTY_MS : K.GEODNS_PENALTY_MS;
  let worstTtfb = 0;
  let worstRegion: Region | null = null;
  for (const r of REGIONS) {
    const t = target[r];
    if (!t) continue;
    const H = regions[t].H;
    const lat1 = K.RTT_CLIENT_EDGE + K.EDGE_SERVE_MS;
    const lat2 = lat1 + K.RTT_EDGE_SHIELD[t];
    const lat3 = shieldOn ? lat2 + K.RTT_SHIELD_ORIG + originLatMs : lat1 + K.RTT_EDGE_SHIELD[t] + 2 + originLatMs;
    const w1 = H;
    const w2 = shieldOn ? (1 - H) * Hs : 0;
    const w3 = 1 - w1 - w2;
    const extra = t !== r ? K.REROUTE_MS[r] : 0;
    const cls: { w: number; lat: number }[] = [];
    for (const [w, lat] of [[w1, lat1], [w2, lat2], [w3, lat3]] as [number, number][]) {
      cls.push({ w: w * (1 - subShare), lat: lat + extra }, { w: w * subShare, lat: lat + extra + subPen });
    }
    const t95 = Math.min(percentile(cls, 0.95), K.WAIT_CAP_MS);
    regions[r].ttfb = t95;
    regions[r].rerouteMs = extra;
    if (t95 > worstTtfb) {
      worstTtfb = t95;
      worstRegion = r;
    }
  }

  // Step 5: purge
  const w = p.purgeType === 'soft' ? K.REVALIDATE_W : 1;
  const herd = (rate: number) => (p.collapsing ? 1 : 1 + rate * K.FETCH_L_S);
  const fb = (b: number) => (p.purge === 'one' ? (b === 0 ? 1 : 0) : p.purge === 'tag' ? 0.01 : p.purge === 'all' ? 1 : 0);
  const Q = (b: number) => qps * bins.p[b];
  const E = (t: number, deriv: boolean): number => {
    let sum = 0;
    if (shieldOn) {
      for (let b = 0; b < nb; b++) {
        const f = fb(b);
        if (f === 0 || hs[b] === 0) continue;
        const q = Q(b);
        const g = deriv ? q * Math.exp(-Math.min(q * t, 50)) : 1 - Math.exp(-Math.min(q * t, 50));
        sum += bins.n[b] * f * hs[b] * g * herd(q);
      }
    } else {
      for (const r of REGIONS) {
        const e = ev[r];
        if (!e) continue;
        for (let b = 0; b < nb; b++) {
          const f = fb(b);
          if (f === 0 || e.h[b] === 0) continue;
          const xr = e.x[b];
          const g = deriv ? xr * Math.exp(-Math.min(xr * t, 50)) : 1 - Math.exp(-Math.min(xr * t, 50));
          sum += p.P * bins.n[b] * f * e.h[b] * g * herd(xr);
        }
      }
    }
    return sum;
  };
  const purging = p.purge !== 'none';
  const originPeak = originRps + (purging ? w * E(1, false) : 0);
  const fetches60 = purging ? E(60, false) : 0;
  let overloadS = 0;
  if (purging && originPeak > cap) {
    if (originRps > cap) overloadS = K.TIME_CAP_S;
    else {
      let lo = 0;
      let hi: number = K.TIME_CAP_S;
      for (let it = 0; it < 80; it++) {
        const mid = (lo + hi) / 2;
        if (originRps + w * E(mid, true) > cap) lo = mid;
        else hi = mid;
      }
      overloadS = hi;
    }
  }
  let t90 = 0;
  let userMissShare = 0;
  const eNa = ev.na ?? ev.eu ?? ev.ap;
  if (purging && p.purgeType === 'hard' && eNa) {
    let total = 0;
    for (let b = 0; b < nb; b++) total += bins.n[b] * fb(b) * eNa.x[b] * eNa.h[b];
    if (total > 1e-12) {
      const at = (t: number) => {
        let s2 = 0;
        for (let b = 0; b < nb; b++) s2 += bins.n[b] * fb(b) * eNa.x[b] * eNa.h[b] * (1 - Math.exp(-Math.min(eNa.x[b] * t, 50)));
        return s2;
      };
      let lo = 0;
      let hi: number = K.TIME_CAP_S;
      for (let it = 0; it < 70; it++) {
        const mid = (lo + hi) / 2;
        if (at(mid) >= 0.9 * total) hi = mid;
        else lo = mid;
      }
      t90 = hi;
    }
    let num = 0;
    let den = 0;
    for (let b = 0; b < nb; b++) {
      num += bins.n[b] * eNa.x[b] * fb(b) * eNa.h[b];
      den += bins.n[b] * eNa.x[b];
    }
    userMissShare = den > 1e-12 ? num / den : 0;
  }
  // "purge all" peak for the tag-purge comparison event
  let purgeAllPeak = originPeak;
  if (p.purge === 'tag' || p.purge === 'one') {
    let sum = 0;
    if (shieldOn) {
      for (let b = 0; b < nb; b++) {
        const q = Q(b);
        sum += bins.n[b] * hs[b] * (1 - Math.exp(-Math.min(q, 50))) * herd(q);
      }
    } else {
      for (const r of REGIONS) {
        const e = ev[r];
        if (!e) continue;
        for (let b = 0; b < nb; b++) sum += p.P * bins.n[b] * e.h[b] * (1 - Math.exp(-Math.min(e.x[b], 50))) * herd(e.x[b]);
      }
    }
    purgeAllPeak = originRps + w * sum;
  }
  const herdTop = herd(shieldOn ? Q(0) : (ev.na?.x[0] ?? 0) * p.P);

  // Step 8: cost
  const avg = qps * K.AVG_TO_PEAK;
  const GB = (r: number) => ((r * p.objKB) / 1e6) * K.SEC_PER_MONTH;
  const cdn$ = GB(avg) * K.CDN_PER_GB;
  const origin$ =
    GB(avg * originShare) * K.ORIGIN_XFER_GB[p.hosting] + ((avg * originShare * K.SEC_PER_MONTH) / 1000) * K.ORIGIN_GET_1K;
  const shield$ = shieldOn && qps > 0 ? ((avg * (edgeMiss / Math.max(qps, 1e-9)) * K.SEC_PER_MONTH) / 10_000) * K.SHIELD_PER_10K : 0;

  const Hall = qps > 0 ? REGIONS.reduce((a, r) => a + regions[r].H * lambdaR[r], 0) / Math.max(qps, 1e-9) : 0;
  const ttlBound = !!ev.na && ev.na.ttlBoundShare > 0.3 && ev.na.H < 0.85;

  const m: Model = {
    params: p, qps, bins, failed, shieldFailed, originFailed, shieldOn, regions, Hall, edgeMiss, Hs, originRps, originWithShield,
    offload, cap, rhoO, originLatMs, originErr, avail, userErr, staleRescue, euGray, euErr, shedFrac, noEdge, w, originPeak,
    purgeAllPeak, fetches60, overloadS, t90, userMissShare, herdTop, windowMean, windowMax, failedReq, failedRegions, worstTtfb,
    worstRegion, cdn$, origin$, shield$, total$: cdn$ + origin$ + shield$, dur, ttlBound, events: [],
  };
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const nPoPs = 3 * p.P;
  const purging = p.purge !== 'none';
  if (m.noEdge) {
    ev.push('All edge regions are dark: every request fails.');
  }
  if (!m.noEdge) {
    if (!m.shieldOn && p.shield === false) {
      ev.push(
        `Each of ${nPoPs} PoPs misses on its own: ${fmtRate(m.edgeMiss)}/s edge misses all go to origin. A shield would merge them; with one, origin would see ≈ ${fmtRate(m.originWithShield)}/s.`,
      );
    } else if (m.shieldOn) {
      ev.push(
        `The shield merges misses from ${nPoPs} PoPs: origin share = (1 − ${(m.Hall * 100).toFixed(0)}%) × (1 − ${(m.Hs * 100).toFixed(0)}%) = ${(Math.max(1 - m.offload, 0) * 100).toFixed(1)}%.`,
      );
    }
    if (m.shieldFailed && p.shield) ev.push('Origin shield is down: edges fall back to fetching from origin directly.');
  }
  if (p.cacheKey === 'signature') {
    ev.push(
      `Every request carries a unique signature in the URL, so every request is a new cache key: hit ratio 0%, ${fmtRate(m.qps)}/s reach origin. Sign a path policy (signed cookies or a policy covering the path) and exclude query parameters from the cache key.`,
    );
  }
  if (m.ttlBound && p.cacheKey !== 'signature') {
    ev.push(
      `At low per-PoP request rates, a ${p.ttlS >= 86_400 ? `${p.ttlS / 86_400} d` : p.ttlS >= 3600 ? `${p.ttlS / 3600} h` : `${p.ttlS / 60} min`} TTL expires most long-tail objects before their next request; capacity is not the limit here. Longer TTL plus versioned names raises hit ratio without staleness.`,
    );
  }
  if (p.purge === 'all' && p.purgeType === 'hard') {
    ev.push(
      `/* emptied every PoP${m.shieldOn ? ' and the shield' : ''}. Origin peak ${fmtRate(m.originPeak)}/s in the first second (${fmtPct(m.originPeak / m.cap)} of capacity), ${fmtRate(m.fetches60)} fetches in 60 s${m.overloadS > 0 ? `, over capacity for ${fmtDur(m.overloadS)}: S3 answers 503 Slow Down / the fleet sheds` : ''}. Version static assets by content hash so deploys never purge them.`,
    );
  }
  if (purging && !p.collapsing) {
    ev.push(
      `Request collapsing is off, so each hot object sends 1 + λ·L concurrent fetches upstream before the first fill returns (×${m.herdTop.toFixed(1)} for the top object).`,
    );
  }
  if (purging && p.purgeType === 'soft') {
    ev.push(
      `Soft purge marks objects stale: users keep getting cached copies while each tier revalidates once. Origin sees ${fmtRate(m.fetches60)} conditional GETs (mostly 304) at ~${K.REVALIDATE_W * 100}% of a full fetch each.`,
    );
  }
  if (p.purge === 'tag' || p.purge === 'one') {
    ev.push(
      `Purging ${p.purge === 'tag' ? 'one tag touched 1% of objects' : 'one URL touched one object'}; origin peak ${fmtRate(m.originPeak)}/s versus ${fmtRate(m.purgeAllPeak)}/s for /*.`,
    );
  }
  if (m.rhoO > 1) {
    ev.push(
      `${fmtRate(m.originRps)}/s against ${fmtRate(m.cap)}/s: ${fmtPct(m.originErr)} of origin fetches fail. ${p.originType === 's3One' ? 'All keys share one prefix; S3 scales partitioned prefixes gradually and returns 503 Slow Down meanwhile. Spread keys across hashed prefixes.' : 'Add a shield, raise TTLs or add origin capacity.'}`,
    );
  }
  for (const r of m.failedRegions) {
    const nb = REGIONS.find((x) => x !== r && !m.failed[x]) ?? null;
    const neighbour = m.failed[K.NEIGHBOUR[r]] ? nb : K.NEIGHBOUR[r];
    if (p.routing === 'geodns') {
      ev.push(
        `Edge ${RNAME[r]} is dark. Resolvers keep returning it until health checks fire (${K.HC_DETECT_S} s) and cached answers expire (TTL ${p.dnsTtl} s, mean ${fmtDur(m.windowMean)}, worst ${fmtDur(m.windowMax)}); ~${K.STALE_RESOLVER * 100}% of clients hold the answer longer. ≈ ${fmtRate(m.failedReq)} requests fail before users move to ${neighbour ? RNAME[neighbour] : 'no region'} (+${K.REROUTE_MS[r]} ms).`,
      );
    } else {
      ev.push(
        `Edge ${RNAME[r]} withdrew its routes; BGP moves ${RNAME[r]} users to ${neighbour ? RNAME[neighbour] : 'no region'} in ≈ ${K.BGP_CONV_S} s. In-flight TCP connections reset. Users now pay +${K.REROUTE_MS[r]} ms.`,
      );
    }
  }
  for (const r of REGIONS) {
    const o = m.regions[r];
    if (o.shed > 0) {
      ev.push(
        `${RNAME[r]} now serves ${fmtRate(o.lambda)}/s against ${fmtRate(p.edgeCap)}/s: ${fmtPct(o.shed)} of requests are shed. Edge capacity is planned for losing a region, not just for peak. (Model assumes one shared popularity distribution, so rerouted users do not lower the neighbour’s hit ratio.)`,
      );
    }
  }
  if (m.euGray) {
    ev.push(
      `Edge EU is up and still announced, but cannot reach the shield or origin: hits succeed, every miss fails (${fmtPct(m.euErr)} of EU requests). ${p.routing === 'anycast' ? 'Anycast keeps routing EU users to it because BGP routes are still announced.' : 'GeoDNS health checks against the PoP pass, so DNS keeps sending users.'} ${p.staleOnError ? 'Serve-stale-on-error rescues expired-but-resident objects.' : 'Turn on serve-stale-on-error; check upstream reachability in health checks.'}`,
    );
  }
  if (!m.noEdge && m.failedRegions.length === 0) {
    ev.push(
      p.routing === 'anycast'
        ? `Anycast: ~20% of clients reach a non-nearest PoP (+${K.ANYCAST_PENALTY_MS} ms) because BGP picks AS paths, not latency.`
        : `GeoDNS: the answer is chosen for the resolver, not the user; ~${K.GEODNS_MISMAP * 100}% are mapped far away.`,
    );
  }
  // durability
  const d = m.dur;
  if (d.failedAZ > 0) {
    if (p.scheme === 'rs104x3') {
      ev.push(
        `This stripe layout puts 5 of 14 fragments in two of the three AZs. Losing one of them loses 5 > m = 4 fragments: ${((1 - d.avail) * 100).toFixed(0)}% of objects are unreadable until the AZ returns. Keep fragments per AZ ≤ m (e.g. RS(6,3) as 3/3/3, or RS(9,6)-style wider parity).`,
      );
    } else if (p.scheme === 'rs63' && d.avail > 0) {
      ev.push(
        `AZ lost 3 fragments per stripe = m: everything is readable, but ${fmtPct(d.degraded)} of reads reconstruct from parity across AZs, and one more failure in another AZ makes data unreadable.`,
      );
    } else if (p.scheme === 'rep3') {
      ev.push(`Copies remain in the other AZs; reads switch AZ. Tolerance left: ${d.spare ?? 0} copy.`);
    }
  }
  if (p.scheme === 'rs104x1' && d.failedAZ > 0 && d.avail < 1) {
    ev.push(
      `All 14 fragments are in one AZ: an AZ outage makes everything unreadable${p.azPermanent ? ' and its permanent loss destroys the data' : ''}. One-zone storage classes make this trade explicitly.`,
    );
  }
  ev.push(
    `Rebuilding one ${p.diskTB} TB disk reads ${p.scheme === 'rep3' ? '' : 'k × '}${p.diskTB} = ${d.diskRepairTB} TB at ${p.repairGBs} GB/s: ${fmtDur(d.diskRepairS)} of reduced redundancy for the affected stripes.${p.scheme !== 'rep3' ? ` Replication reads only ${p.diskTB} TB.` : ''}`,
  );
  if (d.permanent && !d.dataLost) {
    ev.push(
      `Re-creating the lost AZ's fragments reads ${fmtRate(d.reads)} PB and writes ${fmtRate(d.writes)} PB across AZs: ${fmtDur(d.rebuildS)} at ${p.repairGBs} GB/s, ≈ ${fmtMoney(d.crossAZ)} in inter-AZ transfer.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS: CanvasGroup[] = [
  { id: 'edge', label: 'Edge (3 regions × P PoPs)', x: 30, y: 4, w: 16, h: 92 },
  { id: 'store', label: 'Object store (one region, 3 AZs)', x: 68, y: 4, w: 31, h: 92 },
];

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const hsub = (r: Region) => `${p.P} PoPs · hit ${(m.regions[r].H * 100).toFixed(0)}%`;
  const azSub = (i: number) => {
    const c = m.dur.info.cases[0].frags[i];
    return m.params.scheme === 'rs104x3' ? `${i === 0 ? '5 or 4' : '5 or 4'} frags/stripe` : `${c} frags/stripe`;
  };
  return [
    { id: 'users-na', label: 'Users NA', kind: 'client', x: 5, y: 18, sublabel: `45% · ${fmtRate(m.qps * 0.45)}/s`, failable: false },
    { id: 'users-eu', label: 'Users EU', kind: 'client', x: 5, y: 50, sublabel: `35% · ${fmtRate(m.qps * 0.35)}/s`, failable: false },
    { id: 'users-ap', label: 'Users AP', kind: 'client', x: 5, y: 82, sublabel: `20% · ${fmtRate(m.qps * 0.2)}/s`, failable: false },
    { id: 'route', label: 'Routing', kind: 'lb', x: 20, y: 50, sublabel: p.routing === 'geodns' ? `GeoDNS (TTL ${p.dnsTtl}s)` : 'Anycast', failable: false },
    { id: 'edge-na', label: 'Edge NA', kind: 'cache', x: 38, y: 18, sublabel: hsub('na'), failable: true },
    { id: 'edge-eu', label: 'Edge EU', kind: 'cache', x: 38, y: 50, sublabel: hsub('eu'), failable: true },
    { id: 'edge-ap', label: 'Edge AP', kind: 'cache', x: 38, y: 82, sublabel: hsub('ap'), failable: true },
    {
      id: 'shield',
      label: 'Origin shield (us-east)',
      kind: 'cache',
      x: 58,
      y: 50,
      sublabel: p.shield ? `hit ${(m.Hs * 100).toFixed(0)}%` : 'off',
      failable: true,
    },
    { id: 'origin', label: 'Object store (metadata + front end)', kind: 'service', x: 76, y: 50, sublabel: `${fmtRate(m.originRps)}/s · ${fmtPct(m.rhoO)}`, failable: true },
    { id: 'az-a', label: 'AZ a', kind: 'storage', x: 93, y: 18, sublabel: azSub(0), failable: true },
    { id: 'az-b', label: 'AZ b', kind: 'storage', x: 93, y: 50, sublabel: azSub(1), failable: true },
    { id: 'az-c', label: 'AZ c', kind: 'storage', x: 93, y: 82, sublabel: azSub(2), failable: true },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-un', from: 'users-na', to: 'route' },
    { id: 'e-ue', from: 'users-eu', to: 'route' },
    { id: 'e-ua', from: 'users-ap', to: 'route' },
    { id: 'e-rn', from: 'route', to: 'edge-na' },
    { id: 'e-re', from: 'route', to: 'edge-eu' },
    { id: 'e-ra', from: 'route', to: 'edge-ap' },
    { id: 'e-ns', from: 'edge-na', to: 'shield' },
    { id: 'e-es', from: 'edge-eu', to: 'shield' },
    { id: 'e-as', from: 'edge-ap', to: 'shield' },
    { id: 'e-no', from: 'edge-na', to: 'origin' },
    { id: 'e-eo', from: 'edge-eu', to: 'origin' },
    { id: 'e-ao', from: 'edge-ap', to: 'origin' },
    { id: 'e-so', from: 'shield', to: 'origin' },
    { id: 'e-oa', from: 'origin', to: 'az-a' },
    { id: 'e-ob', from: 'origin', to: 'az-b' },
    { id: 'e-oc', from: 'origin', to: 'az-c' },
  ];
}

export const PARTITION = { label: 'Cut Edge EU from upstream (gray failure)', severs: ['e-es', 'e-eo'] };

export function toResult(m: Model, view: View): SimulationResult {
  const p = m.params;
  const d = m.dur;
  const edgeH = (r: Region): NodeHealth => {
    const o = m.regions[r];
    if (!o.alive) return 'down';
    return o.load > 1 ? 'critical' : o.load > 0.8 ? 'degraded' : 'healthy';
  };
  const purgeRefill = p.purge !== 'none' && m.originPeak > m.originRps * 1.05;
  const unreadable = 1 - d.avail;
  const originH: NodeHealth =
    m.originFailed || d.avail === 0 && d.failedAZ > 0
      ? 'down'
      : unreadable > 0 || (d.spare !== null && d.spare === 0 && d.failedAZ > 0) || m.rhoO >= 1 || (p.purge !== 'none' && m.originPeak > m.cap)
        ? 'critical'
        : m.rhoO > 0.8
          ? 'degraded'
          : 'healthy';
  const nodes: Record<string, Partial<NodeStatus>> = {
    'users-na': { health: 'healthy' },
    'users-eu': { health: m.euGray && m.euErr > 0 ? 'degraded' : 'healthy' },
    'users-ap': { health: 'healthy' },
    route: { health: m.failedRegions.length > 0 ? 'degraded' : 'healthy' },
    'edge-na': { health: edgeH('na'), utilization: Math.min(m.regions.na.load, 10) },
    'edge-eu': { health: m.euGray && edgeH('eu') === 'healthy' ? 'degraded' : edgeH('eu'), utilization: Math.min(m.regions.eu.load, 10) },
    'edge-ap': { health: edgeH('ap'), utilization: Math.min(m.regions.ap.load, 10) },
    shield: { health: purgeRefill && p.shield ? 'degraded' : 'healthy' },
    origin: { health: originH, utilization: Math.min(m.rhoO, 10) },
    'az-a': { health: 'healthy' },
    'az-b': { health: 'healthy' },
    'az-c': { health: 'healthy' },
  };
  const bypass = !m.shieldOn;
  const missLabel = (r: Region) => `${fmtRate(m.regions[r].missRate)}/s misses`;
  const rLabel = (r: Region) => {
    const o = m.regions[r];
    return `${fmtRate(o.lambda)}/s${o.rerouted > 0 ? ` (rerouted ${fmtRate(o.rerouted)}/s)` : ''}`;
  };
  const edgeFor = (r: Region, ids: [string, string]): Record<string, Partial<EdgeStatus>> => {
    const alive = m.regions[r].alive;
    return {
      [ids[0]]: bypass || !alive ? { state: 'idle' } : { state: 'active', label: missLabel(r) },
      [ids[1]]: !bypass || !alive ? { state: 'idle' } : { state: 'active', label: `→ origin ${missLabel(r)}` },
    };
  };
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-un': { state: 'active', label: `${fmtRate(m.qps * 0.45)}/s` },
    'e-ue': { state: 'active', label: `${fmtRate(m.qps * 0.35)}/s` },
    'e-ua': { state: 'active', label: `${fmtRate(m.qps * 0.2)}/s` },
    'e-rn': m.regions.na.alive ? { state: 'active', label: rLabel('na') } : { state: 'idle' },
    'e-re': m.regions.eu.alive ? { state: 'active', label: rLabel('eu') } : { state: 'idle' },
    'e-ra': m.regions.ap.alive ? { state: 'active', label: rLabel('ap') } : { state: 'idle' },
    ...edgeFor('na', ['e-ns', 'e-no']),
    ...edgeFor('eu', ['e-es', 'e-eo']),
    ...edgeFor('ap', ['e-as', 'e-ao']),
    'e-so': bypass ? { state: 'idle' } : { state: 'active', label: `${fmtRate(m.originRps)}/s${p.purge !== 'none' ? ` (${fmtRate(m.originPeak)}/s at purge)` : ''}` },
    'e-oa': { state: 'active', label: 'fragments' },
    'e-ob': { state: 'active', label: 'fragments' },
    'e-oc': { state: 'active', label: 'fragments' },
  };

  let metrics: CanvasMetric[];
  if (view === 'delivery') {
    const regs = REGIONS.map((r) => `${RNAME[r]} ${(m.regions[r].H * 100).toFixed(0)}`).join(' · ');
    const purging = p.purge !== 'none';
    const purgeValue = !purging
      ? 'none'
      : `peak ${fmtRate(m.originPeak)}/s (${fmtPct(m.originPeak / m.cap)}) · ${fmtRate(m.fetches60)} fetches in 60 s · over capacity ${m.overloadS > 0 ? fmtDur(m.overloadS) : '0 s'} · edge 90% warm after ${m.t90 > 0 ? fmtDur(m.t90) : 'n/a'}`;
    const failValue =
      m.failedRegions.length === 0
        ? 'none'
        : `${fmtDur(m.windowMean)} mean (${fmtDur(m.windowMax)} worst) · ${fmtRate(m.failedReq)} failed requests · +${K.REROUTE_MS[m.failedRegions[0]]} ms after`;
    const all = REGIONS.filter((r) => m.regions[r].ttfb > 0)
      .map((r) => `${RNAME[r]} ${m.regions[r].ttfb.toFixed(0)} ms`)
      .join(' · ');
    metrics = [
      { label: 'Edge hit ratio', value: `${(m.Hall * 100).toFixed(0)}% (${regs})`, tone: hiTone(m.Hall, 0.85, 0.5), hint: 'Share of user requests served directly from the nearest edge PoP. Modeled via the Che LRU approximation under Zipf popularity skew, capped at λT/(1 + λT) when TTL expires long-tail items before reuse.' },
      { label: 'Origin offload', value: `${fmtPct(m.offload)} · ${fmtRate(m.originRps)}/s reach origin`, tone: hiTone(m.offload, 0.95, 0.8), hint: 'Share of total traffic shielded from hitting your origin. Edge and shield misses multiply: origin share = (1 − H_edge) × (1 − H_shield).' },
      { label: 'Origin load', value: `${fmtPct(m.rhoO)} of ${fmtRate(m.cap)}/s${m.originErr > 0 ? ` (${fmtPct(m.originErr)} 503)` : ''}`, tone: loTone(m.rhoO, 0.7, 1), hint: 'Current origin request rate divided by origin ceiling (e.g., S3 11k GET/s per partitioned prefix or app fleet cap). Above 100%, S3 returns 503 Slow Down or the fleet sheds traffic.' },
      {
        label: 'Purge blast radius',
        value: purgeValue,
        tone: !purging ? 'ok' : m.overloadS > 0 ? 'bad' : m.originPeak > 0.7 * m.cap ? 'warn' : 'ok',
        hint: 'Sudden refill storm after invalidation: every purged (cache, object) pair refetches on its next request. Without request collapsing, concurrent misses multiply fetches by 1 + λ·L (M03 herd factor).',
      },
      {
        label: 'TTFB p95',
        value: m.noEdge ? 'n/a (no edge)' : `${fmtMs(m.worstTtfb)} (${m.worstRegion ? RNAME[m.worstRegion] : '–'})`,
        tone: m.noEdge ? 'bad' : loTone(m.worstTtfb, 100, 300),
        hint: all ? `95th-percentile Time to First Byte across hits, shield hits, origin fetches, and reroutes — ${all}` : 'All edge regions are down; no edge can serve requests.',
      },
      { label: 'Edge failover', value: failValue, tone: m.failedRegions.length === 0 ? 'ok' : m.windowMax < 60 ? 'warn' : 'bad', hint: 'Time users keep hitting a dark edge region: GeoDNS waits for health checks + cached resolver TTL (mean TTL/2, worst TTL, plus over-holding resolvers); Anycast shifts traffic in seconds via BGP withdrawal.' },
      {
        label: 'User errors',
        value: `${fmtPct(m.userErr)}${m.euGray ? ` (EU gray failure ${fmtPct(m.euErr)})` : ''}`,
        tone: m.userErr === 0 && m.euErr === 0 ? 'ok' : m.userErr < 0.01 && m.euErr < 0.01 ? 'warn' : 'bad',
        hint: 'Fraction of all user requests failing: origin 5xx weighted by origin share (cut by serve-stale-on-error) + traffic shed by overloaded neighbor edges + EU gray-failure misses.',
      },
      {
        label: 'Cost / month',
        value: `${fmtMoney(m.total$)} (CDN ${fmtMoney(m.cdn$)} · origin ${fmtMoney(m.origin$)} · shield ${fmtMoney(m.shield$)})`,
        tone: 'neutral',
        hint: 'Indicative monthly bill at 50% average-to-peak load: CDN egress ($/GB) + origin-to-CDN transfer ($0 same-cloud, $0.09/GB cross-cloud) + origin GET fees + shield request fees.',
      },
    ];
  } else {
    const unread = d.avail < 1 - 1e-9;
    metrics = [
      { label: 'Raw storage', value: `${fmtRate(d.raw)} PB (×${d.info.overhead.toFixed(2)}) · ${fmtMoney(d.storage$)}/month`, tone: 'neutral', hint: 'Physical disk space needed after redundancy overhead: logical PB × (k + m) / k (3× for replication, 1.5× for RS(6,3), 1.4× for RS(10,4)), priced at an indicative $4 per raw TB-month.' },
      {
        label: 'AZ loss outcome',
        value: d.failedAZ === 0 ? 'all AZs up' : d.dataLost ? 'data lost' : d.avail === 0 ? '0% readable' : `${(d.avail * 100).toFixed(0)}% readable`,
        tone: d.failedAZ === 0 ? 'ok' : d.dataLost || unread ? 'bad' : d.spare === 0 ? 'warn' : 'ok',
        hint: 'Whether objects remain readable during the AZ outage: an erasure-coded stripe stays readable only while lost fragments ≤ m (parity count). If an AZ holds > m fragments, those stripes go unreadable.',
      },
      {
        label: 'Remaining tolerance',
        value: d.failedAZ === 0 ? `${d.info.m} fragment(s) per stripe` : d.spare === null ? 'none (unreadable)' : d.spare === 0 ? '0 (next failure loses access)' : `${d.spare} more fragment(s)`,
        tone: d.failedAZ === 0 ? 'ok' : d.spare === null || d.spare === 0 ? 'bad' : d.spare === 1 ? 'warn' : 'ok',
        hint: 'How many additional fragments a stripe can lose before becoming unreadable (m − lost fragments). At 0, a single extra drive or host failure anywhere causes unavailability.',
      },
      { label: 'Degraded reads', value: `${fmtPct(d.degraded)} of reads reconstruct from parity`, tone: d.degraded === 0 ? 'ok' : 'warn', hint: 'Share of reads that hit a missing data fragment and must pull k surviving fragments across AZs to reconstruct via parity: 1 − C(m, x) / C(k + m, x) for x lost fragments.' },
      { label: 'Disk repair', value: `${d.diskRepairTB} TB read · ${fmtDur(d.diskRepairS)}`, tone: loTone(d.diskRepairS, 3600, 43_200), hint: 'Network read volume and time to rebuild one failed drive: erasure coding reads k × disk size across surviving hosts (vs. 1× for replication), divided by cluster repair bandwidth.' },
      {
        label: 'AZ rebuild (permanent)',
        value: !d.permanent ? 'n/a (temporary)' : d.dataLost ? 'n/a (data lost)' : `${fmtDur(d.rebuildS)} · ${fmtMoney(d.crossAZ)} cross-AZ`,
        tone: !d.permanent ? 'warn' : d.dataLost || d.rebuildS > K.TIME_CAP_S ? 'bad' : 'warn',
        hint: 'Full-zone rebuild cost if the failed AZ never returns: reads equal logical data across surviving AZs and writes reconstruct the lost fragments, billed at inter-AZ transfer rates.',
      },
    ];
  }
  return { nodes, edges, metrics, events: m.events };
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

export interface Waterfall {
  edge: number;
  shield: number;
  origin: number;
  err: number;
}

export function waterfall(m: Model): Waterfall {
  if (m.noEdge || m.qps <= 0) return { edge: 0, shield: 0, origin: 0, err: 1 };
  const edge = m.Hall;
  const shield = m.shieldOn ? (1 - edge) * m.Hs : 0;
  const err = clamp(m.userErr, 0, 1);
  const origin = Math.max(1 - edge - shield, 0);
  const tot = edge + shield + origin;
  const keep = 1 - err;
  return { edge: (edge / tot) * keep, shield: (shield / tot) * keep, origin: (origin / tot) * keep, err };
}

export function purgeWaterfall(m: Model): Waterfall | null {
  if (m.params.purge === 'none' || m.noEdge) return null;
  const miss = m.params.purgeType === 'soft' ? 0 : m.userMissShare;
  const edge = Math.max(m.Hall - miss, 0);
  const rest = 1 - edge;
  const shieldFrac = m.shieldOn ? Math.max(1 - m.originPeak / Math.max(m.qps * Math.max(1 - edge, 1e-9), 1e-9), 0) : 0;
  const shield = clamp(rest * shieldFrac, 0, rest);
  const err = clamp(m.rhoO > 1 || m.originPeak > m.cap ? 1 - m.cap / Math.max(m.originPeak, 1e-9) : 0, 0, 1) * Math.max(rest - shield, 0);
  return { edge, shield, origin: Math.max(rest - shield - err, 0), err };
}

export const CACHE_SWEEP = [0.5, 1, 2, 5, 10, 20, 50, 100] as const;
export interface SweepPoint {
  pct: number;
  withShield: number;
  noShield: number;
}
export function cacheSweep(p: SimParams, s: CanvasSimState): SweepPoint[] {
  return CACHE_SWEEP.map((pct) => {
    const base = { ...p, purge: 'none' as Purge, edgePct: pct };
    const a = compute({ ...base, shield: true }, { ...s, partitioned: false });
    const b = compute({ ...base, shield: false }, { ...s, partitioned: false });
    return { pct, withShield: Math.max(1, finite(a.originRps)), noShield: Math.max(1, finite(b.originRps)) };
  });
}

export interface SchemeBar {
  label: string;
  rawPB: number;
  repairH: number;
}
export function schemeBars(p: SimParams): SchemeBar[] {
  return (Object.keys(SCHEMES) as Scheme[]).map((sc) => {
    const d = durability({ ...p, scheme: sc }, [false, false, false]);
    return {
      label: sc === 'rep3' ? '3×' : sc === 'rs63' ? 'RS(6,3)' : sc === 'rs104x3' ? 'RS(10,4) 3-AZ' : 'RS(10,4) 1-AZ',
      rawPB: Math.max(1, finite(d.raw)),
      repairH: Math.max(1, finite(d.diskRepairS / 3600)),
    };
  });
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
    id: 'purge-all',
    label: 'Purge everything on deploy',
    blurb: '/* hard purge, no shield, no collapsing, 60k/s app origin: origin far over capacity for about a minute. Try shield + collapsing, soft purge, tag purge.',
    incident: 'Deploy pipeline runs /* invalidation; CloudFront bills a wildcard as one path, so nothing discourages it.',
    view: 'delivery',
    params: { shield: false, collapsing: false, purge: 'all', purgeType: 'hard', originType: 'fleet' },
    state: st(200_000),
  },
  {
    id: 'long-tail',
    label: 'Long tail across 120 PoPs, no shield',
    blurb: 'α 0.8, 40 PoPs per region, 1% edge caches, 1 h TTL, cross-cloud origin: offload falls and transfer bills climb. Turn the shield on.',
    incident: 'Origin offload falls as PoPs are added (the reason tiered caching exists).',
    view: 'delivery',
    params: { alpha: 0.8, P: 40, edgePct: 1, ttlS: 3_600, shield: false, hosting: 'other' },
    state: st(100_000),
  },
  {
    id: 'dns-ttl',
    label: 'Edge PoP dark behind a 1-hour DNS TTL',
    blurb: 'GeoDNS, TTL 3,600 s, Edge EU fails: tens of millions of failed requests. Switch to Anycast, or TTL 60.',
    incident: 'GeoDNS failover vs anycast; SRE book Ch 19 resolver indirection.',
    view: 'delivery',
    params: { routing: 'geodns', dnsTtl: 3_600 },
    state: st(100_000, ['edge-eu']),
  },
  {
    id: 'ec-stripe',
    label: 'RS(10,4) striped over three AZs',
    blurb: '14 fragments over 3 AZs is 5/5/4: losing AZ a leaves about two thirds of objects unreadable. Try RS(6,3) or 3×.',
    incident: 'Erasure-coding geometry trap (RFC flaw ec-stripe-az-placement).',
    view: 'durability',
    params: { storedPB: 10, scheme: 'rs104x3' },
    state: st(100_000, ['az-a']),
  },
];
