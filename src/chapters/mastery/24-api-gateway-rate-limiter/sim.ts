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
import { finite, fmtPct, fmtRate } from '../23-overload-control/sim';

export { finite, fmtPct, fmtRate };

// ===========================================================================
// Global Limiter Lab: a 100 ms time-step fluid model of one hot tenant plus aggregate background tenants,
// three regions, one limiter store and a control plane (spec §2.5). Deterministic, no randomness.

export type Algo = 'fixed' | 'log' | 'counter' | 'token';
export type Placement = 'central' | 'regional' | 'local';
export type Pattern = 'steady' | 'burst' | 'spike';
export type FailMode = 'open' | 'closed';
export type Alloc = 'full' | 'third' | 'prop';
export type Change = 'none' | 'raise' | 'bad';
export type Rollout = 'all' | 'staged';
export type CfgCache = 'keep' | 'expire';
export type SplitKey = '60-30-10' | '34-33-33' | '90-5-5';

export interface Params {
  algo: Algo;
  placement: Placement;
  pattern: Pattern;
  failMode: FailMode;
  L: number;
  W: number;
  burstS: number;
  alloc: Alloc;
  S: number;
  backstop: boolean;
  cacheOver: boolean;
  split: SplitKey;
  Bbg: number;
  Cb: number;
  shards: number;
  shardCap: number;
  timeoutMs: number;
  change: Change;
  rollout: Rollout;
  cfgCache: CfgCache;
}

export const DEFAULT_PARAMS: Params = {
  algo: 'fixed',
  placement: 'central',
  pattern: 'steady',
  failMode: 'open',
  L: 1000,
  W: 1,
  burstS: 1,
  alloc: 'full',
  S: 1,
  backstop: false,
  cacheOver: false,
  split: '60-30-10',
  Bbg: 50_000,
  Cb: 65_000,
  shards: 8,
  shardCap: 100_000,
  timeoutMs: 250,
  change: 'none',
  rollout: 'all',
  cfgCache: 'keep',
};

export const QPS_CONTROL = { min: 500, max: 50_000, step: 500, initial: 2000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 2000, failedNodeIds: [], partitioned: false };

export const L_STEPS = [200, 500, 1000, 2000, 5000] as const;
export const W_STEPS = [1, 10, 60] as const;
export const BURST_STEPS = [0.1, 1, 5, 10] as const;
export const S_STEPS = [0.1, 1, 3] as const;
export const BG_STEPS = [10_000, 50_000, 100_000] as const;
export const CB_STEPS = [50_000, 65_000, 100_000, 150_000] as const;
export const SHARD_STEPS = [1, 4, 8, 16] as const;
export const SHARDCAP_STEPS = [50_000, 100_000, 200_000] as const;
export const TIMEOUT_STEPS = [20, 50, 100, 250, 1000] as const;

export const K = {
  DT: 0.1,
  T_SIM: 120,
  STEPS: 1200,
  T_F: 40,
  T_CFG: 60,
  PROP: 2,
  G_R: 10,
  G: 30,
  S0: 0.5,
  U_BG: 0.5,
  STALE_TTL: 10,
  CFG_TTL: 30,
  REBAL: 10,
  RB_THRESH: 0.2,
  RB_BAKE: 10,
  RHO_MAX: 0.95,
  LATE0: 80,
  LATE1: 100,
} as const;

const RTT = [1, 75, 160];
const REGIONS = ['us-east', 'eu-west', 'ap-northeast'] as const;
const SPLITS: Record<SplitKey, number[]> = { '60-30-10': [0.6, 0.3, 0.1], '34-33-33': [0.34, 0.33, 0.33], '90-5-5': [0.9, 0.05, 0.05] };
const OPS: Record<Algo, number> = { fixed: 1, log: 3, counter: 2, token: 2 };
export const ALGO_LABEL: Record<Algo, string> = {
  fixed: 'Fixed window',
  log: 'Sliding log',
  counter: 'Sliding-window counter',
  token: 'Token bucket (GCRA)',
};
const ALGO_STATE: Record<Algo, string> = {
  fixed: '1 counter',
  log: 'up to L·W timestamps',
  counter: '2 counters',
  token: '1 timestamp / 2 numbers',
};
export const PLACEMENT_LABEL: Record<Placement, string> = { central: 'Central store (us-east)', regional: 'Regional stores', local: 'Local + async sync' };

const INF = 1e9;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : ms >= 10 ? `${ms.toFixed(0)} ms` : `${ms.toFixed(1)} ms`);
const fmtX = (x: number) => (x >= 100 ? '>100×' : `${x.toFixed(x >= 10 ? 0 : 1)}×`);

// ---------------------------------------------------------------------------
// One counter scope

class Scope {
  private k = -1;
  private c = 0;
  private prev = 0;
  private cur = 0;
  private tok = 0;
  private inited = false;
  private used = 0;
  private ri = 0;
  private ring: Float64Array;
  private algo: Algo;
  private Wn: number;
  constructor(algo: Algo, Wn: number) {
    this.algo = algo;
    this.Wn = Wn;
    this.ring = new Float64Array(Wn);
  }
  admit(step: number, x: number, Ls: number, W: number, burst: number): number {
    const { Wn } = this;
    const cap = Ls * W;
    let adm = 0;
    if (this.algo === 'fixed') {
      const k = Math.floor(step / Wn);
      if (k !== this.k) {
        this.k = k;
        this.c = 0;
      }
      adm = Math.min(x, Math.max(0, cap - this.c));
      this.c += adm;
    } else if (this.algo === 'counter') {
      const k = Math.floor(step / Wn);
      if (k !== this.k) {
        this.prev = k === this.k + 1 ? this.cur : 0;
        this.cur = 0;
        this.k = k;
      }
      const elapsed = (step - k * Wn) * K.DT;
      const est = this.prev * (1 - elapsed / W) + this.cur;
      adm = Math.min(x, Math.max(0, cap - est));
      this.cur += adm;
    } else if (this.algo === 'log') {
      const i = this.ri % Wn;
      this.used -= this.ring[i];
      adm = Math.min(x, Math.max(0, cap - Math.max(this.used, 0)));
      this.ring[i] = adm;
      this.used += adm;
      this.ri++;
    } else {
      const bcap = Ls * burst;
      if (!this.inited) {
        this.tok = bcap;
        this.inited = true;
      }
      this.tok = Math.min(bcap, this.tok + Ls * K.DT);
      adm = Math.min(x, this.tok);
      this.tok -= adm;
    }
    return adm;
  }
}

// ---------------------------------------------------------------------------
// The run

export interface Run {
  p: Params;
  st: CanvasSimState;
  lam0: number;
  // per-second series
  offered: Float64Array;
  adm: Float64Array;
  ideal: Float64Array;
  limit: Float64Array;
  unch: Float64Array;
  util: Float64Array;
  rho: Float64Array;
  innocent: Float64Array;
  keyOps: Float64Array;
  attR: Float64Array[];
  admR: Float64Array[];
  rejR: Float64Array[];
  bgAdmR: Float64Array[];
  latR: Float64Array[];
  pR: Float64Array[];
  // summaries
  admAvg: number;
  idealAvg: number;
  overPct: number;
  falsePct: number;
  worst: number;
  maxPair: number;
  rhoPeak: number;
  keyOpsPeak: number;
  rhoLate: number;
  keyOpsLate: number;
  timedOutPct: number;
  timedOutBy: number[]; // late fraction by region
  lat: number[]; // late avg ms by region
  utilLate: number;
  utilPeak: number;
  innocentPeak: number;
  uncounted: number;
  uncountedRate: number;
  overPlan: number;
  blast: number;
  rolledBackAt: number | null;
  badAtLate: boolean[];
  cfgMissingLate: boolean;
  cfgVersion: number;
  logged: number;
  lagSec: number | null;
  late: { att: number[]; adm: number[]; rej: number[]; lim: number[]; unch: number; hotAdm: number; hot: number };
  shares: number[];
  staleRegions: string[];
  firstFail: number;
  reachLate: boolean[];
  aliveLate: boolean[];
}

export function run(p: Params, st: CanvasSimState): Run {
  const { DT, STEPS, T_SIM } = K;
  const lam0 = st.qps;
  const Wn = Math.max(1, Math.round(p.W / DT));
  const sN = Math.max(1, Math.round(p.S / DT));
  const nominal = SPLITS[p.split];
  const failed = new Set(st.failedNodeIds);
  const gwFailed = [failed.has('gw-us'), failed.has('gw-eu'), failed.has('gw-ap')];
  const storeFailed = failed.has('store');
  const cpFailed = failed.has('cp');
  const part = st.partitioned;
  const kops = OPS[p.algo];

  const mk = () => new Float64Array(T_SIM);
  const mk3 = () => [mk(), mk(), mk()];
  const R: Run = {
    p,
    st,
    lam0,
    offered: mk(),
    adm: mk(),
    ideal: mk(),
    limit: mk(),
    unch: mk(),
    util: mk(),
    rho: mk(),
    innocent: mk(),
    keyOps: mk(),
    attR: mk3(),
    admR: mk3(),
    rejR: mk3(),
    bgAdmR: mk3(),
    latR: mk3(),
    pR: mk3(),
    admAvg: 0,
    idealAvg: 0,
    overPct: 0,
    falsePct: 0,
    worst: 0,
    maxPair: 0,
    rhoPeak: 0,
    keyOpsPeak: 0,
    rhoLate: 0,
    keyOpsLate: 0,
    timedOutPct: 0,
    timedOutBy: [0, 0, 0],
    lat: [0, 0, 0],
    utilLate: 0,
    utilPeak: 0,
    innocentPeak: 0,
    uncounted: 0,
    uncountedRate: 0,
    overPlan: 0,
    blast: 0,
    rolledBackAt: null,
    badAtLate: [false, false, false],
    cfgMissingLate: false,
    cfgVersion: 1,
    logged: 0,
    lagSec: null,
    late: { att: [0, 0, 0], adm: [0, 0, 0], rej: [0, 0, 0], lim: [0, 0, 0], unch: 0, hotAdm: 0, hot: 0 },
    shares: [...nominal],
    staleRegions: [],
    firstFail: -1,
    reachLate: [true, true, true],
    aliveLate: [true, true, true],
  };

  const mkScopes = (n: number) => Array.from({ length: n }, () => new Scope(p.algo, Wn));
  const scopes = p.placement === 'regional' ? mkScopes(3) : mkScopes(1);
  const ideal = new Scope('log', Wn);
  const cfgMult = p.change === 'bad' ? 0.01 : p.change === 'raise' ? 2 : 1;

  // config timeline in steps
  const T_CFG_S = Math.round(K.T_CFG / DT);
  const PROP_S = Math.round(K.PROP / DT);
  const BAKE_S = Math.round(K.RB_BAKE / DT);
  const arrive = [INF, INF, INF];
  const revertAt = [INF, INF, INF];
  if (p.change !== 'none') {
    const base = T_CFG_S + PROP_S;
    if (p.rollout === 'all') arrive[0] = arrive[1] = arrive[2] = base;
    else {
      arrive[0] = base;
      arrive[1] = base + BAKE_S;
      arrive[2] = base + 2 * BAKE_S;
    }
    if (cpFailed) arrive[0] = arrive[1] = arrive[2] = INF;
    if (part) arrive[1] = arrive[2] = INF;
  }
  let decided = false;
  let rejUs = 0;
  let offUs = 0;

  // regional shares
  const share = [...nominal];
  const accAtt = [0, 0, 0];
  // local sync
  const pLoc = [0, 0, 0];
  const lastHeard = [0, 0, 0];
  const attSync = [0, 0, 0];
  const Lsync = [0, 0, 0];
  const overUntil = [0, 0, 0];

  // ideal bucket accumulators
  const Bn = Math.max(Wn, 10);
  let bucketA = 0;
  let bucketI = 0;
  let overshoot = 0;
  let falseRej = 0;
  let sumIdeal = 0;
  let sumAdm = 0;
  let sumUnch = 0;
  let sumSent = 0;
  let sumTO = 0;
  void sumSent;
  void sumTO;
  let bgLogged = 0;
  let uncountedBg = 0;
  const admRing = new Float64Array(Wn);
  let admWin = 0;
  let worstW = 0;
  let prevAdm = 0;
  let maxPair = 0;
  let lagFound = false;
  const lateN = (K.LATE1 - K.LATE0) * 10;
  const toLate = [0, 0, 0];
  const toLateN = [0, 0, 0];
  const latLate = [0, 0, 0];
  let latLateN = 0;
  let lastPostLim = p.L;
  let sentLate = 0;
  let toSumLate = 0;

  const perSec = {
    rho: 0,
    keyOps: 0,
  };

  for (let t = 0; t < STEPS; t++) {
    const time = t * DT;
    const sec = Math.floor(t / 10);
    const post = time >= K.T_F - 1e-9;
    const late = sec >= K.LATE0 && sec < K.LATE1;

    // Step 0: arrivals
    const alive = gwFailed.map((f) => !(f && post));
    let sumS = 0;
    for (let r = 0; r < 3; r++) if (alive[r]) sumS += nominal[r];
    const s = nominal.map((v, r) => (alive[r] && sumS > 0 ? v / sumS : 0));
    let aTot = 0;
    if (p.pattern === 'burst') {
      const m = t % (2 * Wn);
      if (m === Wn - 1 || m === Wn) aTot = lam0 * p.W;
    } else {
      aTot = lam0 * DT * (p.pattern === 'spike' && time >= 30 - 1e-9 && time < 35 - 1e-9 ? 10 : 1);
    }
    const a = s.map((v) => aTot * v);
    const b = s.map((v) => p.Bbg * DT * v);

    // Step 1: config timeline
    if (!decided && t >= T_CFG_S + PROP_S + BAKE_S) {
      decided = true;
      if (p.rollout === 'staged' && p.change !== 'none' && arrive[0] < INF) {
        if (offUs > 0 && rejUs / offUs > K.RB_THRESH) {
          revertAt[0] = T_CFG_S + PROP_S + BAKE_S + PROP_S;
          arrive[1] = arrive[2] = INF;
          R.rolledBackAt = revertAt[0] * DT;
        }
      }
    }
    const arrived = [0, 1, 2].map((r) => t >= arrive[r] && t < revertAt[r]);
    const Leff = arrived.map((v) => p.L * (v ? cfgMult : 1));
    const bgFrac = arrived.map((v) => Math.min(1, (v ? cfgMult : 1) / K.U_BG));
    const badCfg = arrived.map((v) => v && p.change === 'bad');
    const cfgMissing = [0, 1, 2].map(
      (r) => p.cfgCache === 'expire' && (cpFailed || (part && r !== 0)) && time >= K.T_F + K.CFG_TTL - 1e-9,
    );
    for (let r = 0; r < 3; r++) if (badCfg[r] || cfgMissing[r]) R.blast += DT;
    const Lint = p.L * (p.change === 'raise' && time >= K.T_CFG - 1e-9 ? 2 : 1);

    const admHot = [0, 0, 0];
    const unch = [0, 0, 0];
    const bgAdm = [0, 0, 0];
    const bgRej = [0, 0, 0];
    const latNow = [0, 0, 0];
    const toFrac = [0, 0, 0];
    const reach = [true, true, true];
    const stale = [false, false, false];
    let rhoStep = 0;
    let keyOpsStep = 0;
    let sentTot = 0;
    const storeUp = !(storeFailed && post);
    let limStep = Lint;

    if (p.placement !== 'local') {
      // Step 2
      for (let r = 0; r < 3; r++) reach[r] = p.placement === 'central' ? storeUp && !(part && r !== 0 && post) : storeUp;
      const sent = [0, 0, 0];
      for (let r = 0; r < 3; r++) {
        const over = t < overUntil[p.placement === 'central' ? 0 : r];
        sent[r] = p.cacheOver && over ? Math.min(a[r], K.G_R) : a[r];
      }
      const rho = [0, 0, 0];
      const f = [1, 1, 1];
      if (p.placement === 'central') {
        let hotOps = 0;
        for (let r = 0; r < 3; r++) if (reach[r]) hotOps += (sent[r] * kops) / DT;
        const r0 = (hotOps + (p.Bbg / p.shards) * kops) / p.shardCap;
        rho.fill(r0);
        rhoStep = r0;
        keyOpsStep = hotOps;
      } else {
        for (let r = 0; r < 3; r++) {
          const hotOps = reach[r] ? (sent[r] * kops) / DT : 0;
          rho[r] = (hotOps + ((p.Bbg * nominal[r]) / p.shards) * kops) / p.shardCap;
          keyOpsStep += hotOps;
          rhoStep = Math.max(rhoStep, rho[r]);
        }
      }
      for (let r = 0; r < 3; r++) {
        f[r] = rho[r] <= 1 ? 1 : 1 / Math.max(rho[r], 1e-9);
        const latStore = K.S0 / (1 - Math.min(rho[r], K.RHO_MAX));
        latNow[r] = (p.placement === 'central' ? RTT[r] : 1) + latStore;
        toFrac[r] = !reach[r] || cfgMissing[r] ? 1 : latNow[r] > p.timeoutMs ? 1 : 1 - f[r];
      }
      // Steps 3-5
      const x = [0, 0, 0];
      for (let r = 0; r < 3; r++) {
        x[r] = sent[r] * (1 - toFrac[r]);
        unch[r] = sent[r] * toFrac[r];
        sentTot += sent[r];
        sumSent += sent[r];
        sumTO += unch[r];
        if (late) {
          sentLate += sent[r];
          toSumLate += unch[r];
        }
        if (late) toLate[r] += toFrac[r];
      }
      if (p.placement === 'central') {
        const X = x[0] + x[1] + x[2];
        let wl = 0;
        let wa = 0;
        for (let r = 0; r < 3; r++) {
          wl += a[r] * Leff[r];
          wa += a[r];
        }
        const Ls = wa > 0 ? wl / wa : p.L;
        limStep = Ls;
        const admC = scopes[0].admit(t, X, Math.max(Ls, 1e-9), p.W, p.burstS);
        for (let r = 0; r < 3; r++) admHot[r] = X > 0 ? (admC * x[r]) / X : 0;
        if (X - admC > 1e-9) overUntil[0] = (Math.floor(t / Wn) + 1) * Wn;
      } else {
        const lim = [0, 0, 0];
        for (let r = 0; r < 3; r++) {
          const mult = p.alloc === 'full' ? 1 : p.alloc === 'third' ? 1 / 3 : share[r];
          lim[r] = Math.max(Leff[r] * mult, 1e-9);
          admHot[r] = scopes[r].admit(t, x[r], lim[r], p.W, p.burstS);
          if (x[r] - admHot[r] > 1e-9) overUntil[r] = (Math.floor(t / Wn) + 1) * Wn;
          if (late) R.late.lim[r] += lim[r] / lateN;
        }
        limStep = lim[0] + lim[1] + lim[2];
      }
      if (p.failMode === 'open') for (let r = 0; r < 3; r++) admHot[r] += unch[r];
      // background
      const shardFrac = 1 / p.shards;
      for (let r = 0; r < 3; r++) {
        const otherTO = !reach[r] || cfgMissing[r] || (p.placement === 'central' ? RTT[r] : 1) + K.S0 > p.timeoutMs ? 1 : 0;
        const bgTO = shardFrac * toFrac[r] + (1 - shardFrac) * otherTO;
        const base = b[r] * bgFrac[r];
        if (p.failMode === 'closed') {
          bgAdm[r] = base * (1 - bgTO);
        } else {
          bgAdm[r] = base;
          uncountedBg += base * bgTO;
        }
        bgRej[r] = b[r] - bgAdm[r];
      }
    } else {
      // Step 6: local + async sync
      for (let r = 0; r < 3; r++) reach[r] = storeUp && !(part && r !== 0 && post);
      for (let r = 0; r < 3; r++) {
        attSync[r] += a[r];
        Lsync[r] += a[r] * Leff[r];
      }
      const pEff = [0, 0, 0];
      for (let r = 0; r < 3; r++) {
        if (cfgMissing[r]) {
          pEff[r] = p.failMode === 'open' ? 0 : 1;
          stale[r] = true;
        } else if (!reach[r] && time - lastHeard[r] > K.STALE_TTL) {
          pEff[r] = p.failMode === 'open' ? 0 : 1;
          stale[r] = true;
        } else pEff[r] = pLoc[r];
        let h = a[r] * (1 - pEff[r]);
        if (p.backstop) h = Math.min(h, (2 * Leff[r] * DT * K.G_R) / K.G);
        admHot[r] = h;
        if (stale[r] && p.failMode === 'open') unch[r] = h;
        const base = b[r] * bgFrac[r];
        bgAdm[r] = base;
        bgRej[r] = b[r] - base;
        latNow[r] = 0;
        R.pR[r][sec] += pEff[r] / 10;
      }
      limStep = Lint;
      if ((t + 1) % sN === 0) {
        let lamHat = 0;
        let lw = 0;
        for (let r = 0; r < 3; r++)
          if (reach[r]) {
            lamHat += attSync[r];
            lw += Lsync[r];
          }
        lamHat /= p.S;
        const Lavg = lamHat > 0 ? lw / p.S / lamHat : p.L;
        const pn = lamHat > 0 ? Math.max(0, 1 - Lavg / lamHat) : 0;
        for (let r = 0; r < 3; r++)
          if (reach[r]) {
            pLoc[r] = pn;
            lastHeard[r] = time;
          }
        for (let r = 0; r < 3; r++) {
          attSync[r] = 0;
          Lsync[r] = 0;
        }
        if (!lagFound && time > 30 && pn > 0.5 && p.pattern === 'spike') {
          lagFound = true;
          R.lagSec = time - 30;
        }
      }
      rhoStep = K.G / p.S / p.shardCap;
      keyOpsStep = 0;
    }

    // Regional rebalance (after the step)
    for (let r = 0; r < 3; r++) accAtt[r] += a[r];
    if (p.placement === 'regional' && p.alloc === 'prop' && (t + 1) % Math.round(K.REBAL / DT) === 0) {
      const frozen = !storeUp || (part && post);
      if (!frozen) {
        const tot = accAtt[0] + accAtt[1] + accAtt[2];
        if (tot > 0) {
          const raw = accAtt.map((v) => Math.max(0.01, v / tot));
          const sum = raw[0] + raw[1] + raw[2];
          for (let r = 0; r < 3; r++) share[r] = raw[r] / sum;
        }
      }
      accAtt.fill(0);
    }

    // Step 7: ideal
    const idealAdm = ideal.admit(t, aTot, Math.max(Lint, 1e-9), p.W, 1);
    const admSum = admHot[0] + admHot[1] + admHot[2];
    bucketA += admSum;
    bucketI += idealAdm;
    if ((t + 1) % Bn === 0) {
      overshoot += Math.max(0, bucketA - bucketI);
      falseRej += Math.max(0, bucketI - bucketA);
      bucketA = 0;
      bucketI = 0;
    }
    sumIdeal += idealAdm;
    sumAdm += admSum;
    {
      const i = t % Wn;
      admWin -= admRing[i];
      admRing[i] = admSum;
      admWin += admSum;
      worstW = Math.max(worstW, admWin / Math.max(Lint * p.W, 1e-9));
      maxPair = Math.max(maxPair, prevAdm + admSum);
      prevAdm = admSum;
    }
    lastPostLim = Lint;

    // Step 8: backend
    let unchStep = 0;
    let bgRejStep = 0;
    let bgAdmStep = 0;
    for (let r = 0; r < 3; r++) {
      if (p.failMode === 'open' || p.placement === 'local') unchStep += unch[r];
      bgRejStep += bgRej[r];
      bgAdmStep += bgAdm[r];
    }
    bgLogged += bgAdmStep;
    sumUnch += unchStep;

    // per-second accumulators
    R.offered[sec] += aTot;
    R.adm[sec] += admSum;
    R.ideal[sec] += idealAdm;
    R.limit[sec] = limStep;
    R.unch[sec] += unchStep;
    R.util[sec] += (admSum + bgAdmStep) / p.Cb;
    R.rho[sec] += rhoStep / 10;
    R.innocent[sec] += bgRejStep;
    R.keyOps[sec] += keyOpsStep * DT;
    for (let r = 0; r < 3; r++) {
      R.attR[r][sec] += a[r] + b[r];
      R.admR[r][sec] += admHot[r];
      R.rejR[r][sec] += a[r] - admHot[r];
      R.bgAdmR[r][sec] += bgAdm[r];
      R.latR[r][sec] += latNow[r] / 10;
      if (late) {
        R.late.att[r] += (a[r] + b[r]) / (K.LATE1 - K.LATE0);
        R.late.adm[r] += (admHot[r] + bgAdm[r]) / (K.LATE1 - K.LATE0);
        R.late.rej[r] += (a[r] - admHot[r]) / (K.LATE1 - K.LATE0);
        latLate[r] += latNow[r];
        toLateN[r]++;
        R.late.hot += a[r] / (K.LATE1 - K.LATE0);
        R.late.hotAdm += admHot[r] / (K.LATE1 - K.LATE0);
        R.late.unch += unch[r] / (K.LATE1 - K.LATE0);
        if (badCfg[r]) R.badAtLate[r] = true;
        if (cfgMissing[r]) R.cfgMissingLate = true;
        if (stale[r] && !R.staleRegions.includes(REGIONS[r])) R.staleRegions.push(REGIONS[r]);
      }
    }
    if (late) {
      latLateN++;
      for (let r = 0; r < 3; r++) {
        R.reachLate[r] = reach[r];
        R.aliveLate[r] = alive[r];
      }
    }
    if (!stale.some(Boolean)) void 0;
    if (t >= T_CFG_S + PROP_S && t < T_CFG_S + PROP_S + BAKE_S) {
      offUs += a[0] + b[0];
      rejUs += a[0] - admHot[0] + bgRej[0];
    }
    if (arrived.some(Boolean)) R.cfgVersion = 2;
    void perSec;
  }

  // summaries
  const T = T_SIM;
  R.admAvg = sumAdm / T;
  R.idealAvg = sumIdeal / T;
  R.overPct = overshoot / Math.max(sumIdeal, 1e-9);
  R.falsePct = falseRej / Math.max(sumIdeal, 1e-9);
  R.overPlan = overshoot;
  R.worst = worstW;
  R.maxPair = maxPair;
  R.uncounted = sumUnch + uncountedBg;
  R.uncountedRate = R.uncounted / T;
  R.logged = (sumAdm + bgLogged) / T;
  for (let s2 = 0; s2 < T; s2++) {
    R.rhoPeak = Math.max(R.rhoPeak, R.rho[s2]);
    R.keyOpsPeak = Math.max(R.keyOpsPeak, R.keyOps[s2]);
    R.utilPeak = Math.max(R.utilPeak, R.util[s2]);
    R.innocentPeak = Math.max(R.innocentPeak, R.innocent[s2]);
  }
  let ul = 0;
  for (let s2 = K.LATE0; s2 < K.LATE1; s2++) ul += R.util[s2];
  R.utilLate = ul / (K.LATE1 - K.LATE0);
  R.timedOutPct = sentLate > 0 ? toSumLate / sentLate : 0;
  for (let s2 = K.LATE0; s2 < K.LATE1; s2++) {
    R.rhoLate += R.rho[s2] / (K.LATE1 - K.LATE0);
    R.keyOpsLate += R.keyOps[s2] / (K.LATE1 - K.LATE0);
  }
  for (let r = 0; r < 3; r++) {
    R.lat[r] = latLateN > 0 ? latLate[r] / latLateN : 0;
    R.timedOutBy[r] = toLateN[r] > 0 ? toLate[r] / toLateN[r] : 0;
  }
  R.shares = [...share];
  void lateN;
  void lastPostLim;
  return R;
}

// ---------------------------------------------------------------------------
// Scoreboard (§2.7): rerun with each algorithm

export interface BoardRow {
  id: string;
  label: string;
  worst: number;
  overPct: number;
  falsePct: number;
  ops: string;
  state: string;
  maxPair: number;
}
const boardCache = new WeakMap<Run, BoardRow[]>();
export function scoreboard(r: Run): BoardRow[] {
  const hit = boardCache.get(r);
  if (hit) return hit;
  let rows: BoardRow[];
  if (r.p.placement === 'local') {
    rows = [
      {
        id: 'drop',
        label: `Drop ratio (S = ${r.p.S} s)`,
        worst: r.worst,
        overPct: r.overPct,
        falsePct: r.falsePct,
        ops: `${(K.G / r.p.S).toFixed(0)} msgs/s`,
        state: 'one drop ratio per interval',
        maxPair: r.maxPair,
      },
    ];
  } else {
    rows = (['fixed', 'log', 'counter', 'token'] as Algo[]).map((algo) => {
      const x = algo === r.p.algo ? r : run({ ...r.p, algo }, r.st);
      return {
        id: algo,
        label: ALGO_LABEL[algo],
        worst: x.worst,
        overPct: x.overPct,
        falsePct: x.falsePct,
        ops: String(OPS[algo]),
        state: ALGO_STATE[algo],
        maxPair: x.maxPair,
      };
    });
  }
  boardCache.set(r, rows);
  return rows;
}

// ---------------------------------------------------------------------------
// Events (§2.8)

export function eventsOf(r: Run): string[] {
  const p = r.p;
  const ev: string[] = [];
  const lateAdm = r.late.hotAdm;
  const x = lateAdm / Math.max(p.L, 1e-9);
  if (p.pattern === 'burst' && p.algo === 'fixed' && r.worst > 1.3) {
    const c = scoreboard(r).find((b) => b.id === 'counter');
    ev.push(
      `Fixed window admitted ${fmtRate(r.maxPair)} requests in 0.2 s across the boundary at t = ${p.W} s: ${fmtX(r.worst)} the limit in one ${p.W} s span, because each window starts at zero. A sliding-window counter weighs the previous window and admits ${fmtRate(c?.maxPair ?? 0)}.`,
    );
  }
  if (p.algo === 'fixed' && p.W >= 10 && p.placement !== 'local') {
    ev.push(`Every tenant's fixed window resets on the same boundary: load arrives in a wave every ${p.W} s.`);
  }
  if (p.placement === 'central' && r.lat[2] > 50 && r.reachLate[2]) {
    ev.push(
      `Every ap-northeast request waits ${fmtMs(r.lat[2])} for the us-east limiter before it is routed: the limiter costs more than most backends.`,
    );
  }
  if (p.placement !== 'local') {
    for (let i = 0; i < 3; i++) {
      if (r.timedOutBy[i] > 0.99 && r.reachLate[i] && r.aliveLate[i]) {
        ev.push(
          `${REGIONS[i]} checks take ${fmtMs(r.lat[i])}, over the ${p.timeoutMs} ms limiter timeout: every check there fails, and fail-${p.failMode} decides.`,
        );
      }
    }
  }
  if (p.placement !== 'local' && r.rhoLate > 1) {
    ev.push(
      `The hot tenant's ${fmtRate(r.late.hot / 1)}/s attempts cost ${fmtRate(r.keyOpsLate)} store ops/s on one shard (${r.rhoLate.toFixed(1)}× its capacity): ${fmtPct(r.timedOutPct, 0)} of checks time out. Rejected requests still cost a check; the abuser you are limiting is the limiter's hottest key.`,
    );
    if (p.failMode === 'closed' && r.innocentPeak > 1) {
      ev.push(
        `${fmtRate((p.Bbg / p.shards) * 1)}/s of other tenants' checks share that shard; fail-closed rejected ${fmtRate(r.innocentPeak)}/s of their traffic.`,
      );
    }
  } else if (p.failMode === 'closed' && r.innocentPeak > 1 && !r.badAtLate.some(Boolean) && !r.cfgMissingLate) {
    ev.push(
      `Limiter checks failed for part of the fleet: fail-closed rejected ${fmtRate(r.innocentPeak)}/s of other tenants' traffic. A limiter outage became an API outage.`,
    );
  }
  if (r.late.unch > 1 && p.failMode === 'open') {
    ev.push(
      `Fail-open admitted ${fmtRate(r.late.unch)}/s unchecked: the tenant got ${fmtX(x)} its plan, and the limiter never counted it, so metering and the limiter now disagree by ${fmtRate(r.uncounted)} requests.`,
    );
  }
  if (r.utilLate > 0.8) {
    ev.push(
      `Backend at ${(r.utilLate * 100).toFixed(0)}% of capacity. The limiter protects against one client; protecting the server is M23's job (shedding, adaptive limits).`,
    );
  }
  if (p.placement === 'regional') {
    if (p.alloc === 'full') {
      ev.push(`Each region enforced the full ${fmtRate(p.L)}/s: the tenant got ${fmtRate(lateAdm)}/s across three regions (${fmtX(x)} plan).`);
    } else if (p.alloc === 'third') {
      const unused = Math.max(0, r.late.lim[2] - r.late.adm[2]);
      ev.push(
        `us-east carries ${(SPLITS[p.split][0] * 100).toFixed(0)}% of the tenant's traffic but only a third of its limit: ${fmtRate(r.late.rej[0])}/s falsely rejected there while ap-northeast left ${fmtRate(unused)}/s unused.`,
      );
    } else {
      ev.push(
        `Shares rebalanced to ${(r.shares[0] * 100).toFixed(0)}/${(r.shares[1] * 100).toFixed(0)}/${(r.shares[2] * 100).toFixed(0)}% every ${K.REBAL} s (escrow, as in ddia-06): admitted ${fmtRate(lateAdm)}/s with no cross-region call.`,
      );
    }
    if (p.alloc !== 'full' && r.st.failedNodeIds.some((n) => n.startsWith('gw-'))) {
      const fi = r.aliveLate.findIndex((v) => !v);
      if (fi >= 0)
        ev.push(
          `${REGIONS[fi]} failed at t = ${K.T_F} s; its clients moved to the other regions. Static shares stranded about ${fmtRate(p.L * (p.alloc === 'third' ? 1 / 3 : SPLITS[p.split][fi]))}/s of allowance until the next rebalance.`,
        );
    }
  }
  if (r.st.partitioned && p.placement === 'central') {
    const outFrac = 1 - SPLITS[p.split][0];
    ev.push(
      `eu and ap lost the us-east store at t = ${K.T_F} s: ${(outFrac * 100).toFixed(0)}% of all traffic now runs without a limiter (fail-open: ${fmtPct(Math.max(0, x - 1), 0)} over plan) or is rejected (fail-closed: ${fmtRate(r.innocentPeak)}/s innocent tenants down).`,
    );
  }
  if (p.placement === 'local') {
    if (p.pattern === 'spike' && r.lagSec !== null) {
      ev.push(
        `The spike began at t = 30 s; the drop ratio reached gateways ${r.lagSec.toFixed(1)} s later. ${fmtRate(r.overPlan)} requests were admitted above plan during the lag: overshoot ≈ (spike − limit) × lag.`,
      );
    }
    if (p.backstop) {
      ev.push(`The local backstop capped each region at twice its fair share, limiting what can pass while the drop ratio catches up.`);
    }
    if (r.staleRegions.length > 0) {
      ev.push(
        `${r.staleRegions.join(', ')} ${r.staleRegions.length > 1 ? 'have' : 'has'} not heard from the aggregator for ${K.STALE_TTL} s: ${p.failMode === 'open' ? 'they stopped dropping (fail-open). Their share is no longer enforced.' : 'they reject everything (fail-closed).'}`,
      );
    }
  }
  if (p.change === 'bad') {
    if (p.rollout === 'all' && r.blast > 0) {
      ev.push(
        `A plan limit of ${fmtRate(p.L * 0.01)}/s reached every gateway at t = 62 s: ${fmtPct(Math.min(1, r.innocentPeak / Math.max(p.Bbg, 1)), 0)} of background traffic is rejected in every region. One bad config, three regions, ${r.blast.toFixed(0)} region-seconds.`,
      );
    } else if (r.rolledBackAt !== null) {
      ev.push(
        `The bad limit reached us-east first; rejections there exceeded the ${K.RB_THRESH * 100}% rollback threshold, so it was reverted at t = ${r.rolledBackAt.toFixed(0)} s and never reached eu or ap (${r.blast.toFixed(0)} region-seconds).`,
      );
    }
  }
  if (r.st.failedNodeIds.includes('cp')) {
    if (p.cfgCache === 'keep') {
      ev.push(`The control plane is down; gateways keep serving with config v${r.cfgVersion} (static stability). Only config changes are blocked.`);
    } else {
      ev.push(
        `Gateway config expired at t = ${K.T_F + K.CFG_TTL} s with the control plane down: every request is now a limiter failure (${p.failMode}). A dead control plane took the data plane down.`,
      );
    }
  }
  if (ev.length === 0) {
    ev.push(
      `Admitted ${fmtRate(r.admAvg)}/s on average against a plan of ${fmtRate(p.L)}/s (ideal ${fmtRate(r.idealAvg)}/s). Break something: pick a preset or fail the store, a region or the control plane.`,
    );
  }
  return ev;
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS: CanvasGroup[] = [
  { id: 'r-us', label: 'us-east', x: 16, y: 6, w: 52, h: 28 },
  { id: 'r-eu', label: 'eu-west', x: 16, y: 38, w: 22, h: 24 },
  { id: 'r-ap', label: 'ap-northeast', x: 16, y: 66, w: 22, h: 28 },
];

export function nodesFor(r: Run): CanvasNode[] {
  const p = r.p;
  const lat = (i: number) => (p.placement === 'local' ? '0' : r.reachLate[i] ? fmtMs(r.lat[i]).replace(' ms', '') : 'timeout');
  const storeSub =
    p.placement === 'central'
      ? `central: us-east · shard ρ ${r.rhoLate.toFixed(2)}`
      : p.placement === 'regional'
        ? `3 regional stores · ρ ${r.rhoLate.toFixed(2)}`
        : `aggregator · every ${p.S} s`;
  const g = (i: number, id: string, y: number, label: string): CanvasNode => ({
    id,
    label,
    kind: 'lb',
    x: 27,
    y,
    sublabel: `+${lat(i)} ms limiter · ${fmtRate(r.late.hotAdm * 0 + r.admR[i].slice(K.LATE0, K.LATE1).reduce((a, v) => a + v, 0) / (K.LATE1 - K.LATE0))}/s in`,
  });
  return [
    { id: 'clients', label: 'Clients', kind: 'client', x: 5, y: 50, sublabel: `hot ${fmtRate(r.lam0)}/s · others ${fmtRate(p.Bbg)}/s`, failable: false },
    g(0, 'gw-us', 20, 'Gateways us-east'),
    g(1, 'gw-eu', 50, 'Gateways eu-west'),
    g(2, 'gw-ap', 80, 'Gateways ap-northeast'),
    { id: 'store', label: 'Limiter store', kind: 'cache', x: 55, y: 20, sublabel: storeSub },
    {
      id: 'cp',
      label: 'Control plane',
      kind: 'service',
      x: 55,
      y: 72,
      sublabel: `config v${r.cfgVersion} · ${p.change === 'none' ? 'no change' : r.rolledBackAt !== null ? 'rolled back' : p.rollout === 'staged' ? 'staged' : 'all at once'}`,
    },
    { id: 'backend', label: 'Backends', kind: 'service', x: 82, y: 50, sublabel: `${(r.utilLate * 100).toFixed(0)}% of ${fmtRate(p.Cb)}/s`, failable: false },
    {
      id: 'meter',
      label: 'Usage metering',
      kind: 'queue',
      x: 82,
      y: 82,
      sublabel: `${fmtRate(r.logged)}/s logged · ${fmtRate(r.uncountedRate)}/s unchecked`,
      failable: false,
    },
  ];
}

const EDGE_IDS = {
  c: ['e-c-us', 'e-c-eu', 'e-c-ap'],
  s: ['e-us-s', 'e-eu-s', 'e-ap-s'],
  b: ['e-us-b', 'e-eu-b', 'e-ap-b'],
  cp: ['e-cp-us', 'e-cp-eu', 'e-cp-ap'],
};
const GW = ['gw-us', 'gw-eu', 'gw-ap'];

export function edgesFor(): CanvasEdge[] {
  const out: CanvasEdge[] = [];
  for (let i = 0; i < 3; i++) {
    out.push({ id: EDGE_IDS.c[i], from: 'clients', to: GW[i] });
    out.push({ id: EDGE_IDS.s[i], from: GW[i], to: 'store' });
    out.push({ id: EDGE_IDS.b[i], from: GW[i], to: 'backend' });
    out.push({ id: EDGE_IDS.cp[i], from: 'cp', to: GW[i], async: true });
  }
  out.push({ id: 'e-b-m', from: 'backend', to: 'meter', async: true });
  return out;
}

export const PARTITION_EDGES = ['e-eu-s', 'e-ap-s', 'e-cp-eu', 'e-cp-ap'];

const hiTone = (v: number, ok: number, warn: number): MetricTone => (v <= ok ? 'ok' : v <= warn ? 'warn' : 'bad');

function lateAvg(a: Float64Array): number {
  let s = 0;
  for (let i = K.LATE0; i < K.LATE1; i++) s += a[i];
  return s / (K.LATE1 - K.LATE0);
}

export function toResult(r: Run): SimulationResult {
  const p = r.p;
  const nodes: Record<string, Partial<NodeStatus>> = { clients: { health: 'healthy' } };
  for (let i = 0; i < 3; i++) {
    const innocentLate = lateAvg(r.rejR[i]);
    const bad = r.badAtLate[i] || r.cfgMissingLate || (p.failMode === 'closed' && r.timedOutBy[i] > 0.5 && r.innocentPeak > 1);
    const h: NodeHealth = bad ? 'critical' : r.lat[i] > 50 || r.timedOutBy[i] > 0.05 ? 'degraded' : 'healthy';
    void innocentLate;
    nodes[GW[i]] = { health: h };
  }
  nodes.store = { health: r.rhoLate > 1 ? 'critical' : r.rhoLate >= 0.8 ? 'degraded' : 'healthy', utilization: Math.min(r.rhoLate, 10) };
  nodes.cp = { health: r.badAtLate.some(Boolean) || r.blast > 0 ? 'critical' : 'healthy' };
  nodes.backend = { health: r.utilLate > 1 ? 'critical' : r.utilLate >= 0.8 ? 'degraded' : 'healthy', utilization: Math.min(r.utilLate, 10) };
  nodes.meter = { health: r.uncountedRate > 0.5 ? 'degraded' : 'healthy' };

  const edges: Record<string, Partial<EdgeStatus>> = {};
  for (let i = 0; i < 3; i++) {
    const att = lateAvg(r.attR[i]);
    const adm = lateAvg(r.admR[i]) + lateAvg(r.bgAdmR[i]);
    edges[EDGE_IDS.c[i]] = { state: att > 0.5 ? 'active' : 'idle', label: `${fmtRate(att)}/s` };
    edges[EDGE_IDS.b[i]] = { state: adm > 0.5 ? 'active' : 'idle', label: `${fmtRate(adm)}/s admitted · ${fmtRate(Math.max(0, att - adm))}/s 429` };
    edges[EDGE_IDS.s[i]] =
      p.placement === 'central'
        ? { label: `check +${fmtMs(r.lat[i])}` }
        : p.placement === 'regional'
          ? { state: 'active', label: 'local store' }
          : { label: `report every ${p.S} s` };
    edges[EDGE_IDS.cp[i]] = { label: `config v${r.badAtLate[i] || (p.change !== 'none' && r.cfgVersion === 2 && !r.badAtLate[i]) ? 2 : 1}` };
  }
  edges['e-b-m'] = { state: 'active', label: 'access logs' };

  const worstTone: MetricTone = r.overPct <= 0.05 && r.worst <= 1.2 ? 'ok' : r.overPct <= 0.25 ? 'warn' : 'bad';
  const falseTone: MetricTone = r.falsePct < 0.01 && r.innocentPeak < 1 ? 'ok' : r.falsePct < 0.1 ? 'warn' : 'bad';
  const worstLat = Math.max(...(p.placement === 'local' ? [0] : r.lat));
  const metrics: CanvasMetric[] = [
    {
      label: 'Hot tenant admitted',
      value: `${fmtRate(r.admAvg)}/s vs plan ${fmtRate(p.L)}/s · ideal ${fmtRate(r.idealAvg)}/s`,
      tone: 'neutral',
      hint: 'Average requests/sec let through for the hot tenant across the 120 s run, compared against the configured plan limit L and an ideal zero-lag global sliding log.',
    },
    {
      label: 'Overshoot',
      value: `${fmtPct(r.overPct, 0)} over plan · worst ${p.W} s window ${fmtX(r.worst)} limit`,
      tone: worstTone,
      hint: 'Overshoot = extra requests admitted above an ideal global sliding log over aligned windows. Worst window = highest admitted count in any rolling W-second span divided by L·W (catches 2× fixed-window boundary bursts).',
    },
    {
      label: 'False rejections',
      value: `${fmtPct(r.falsePct, 0)} of allowed hot requests · innocent tenants ${fmtRate(r.innocentPeak)}/s rejected`,
      tone: falseTone,
      hint: 'Requests wrongly returned 429 even though the tenant was under its global plan (e.g. static L÷3 shares under skew, or innocent tenants sharing a failing shard under fail-closed).',
    },
    {
      label: 'Limiter latency added',
      value:
        p.placement === 'local'
          ? 'none (local decision)'
          : `us ${r.reachLate[0] ? fmtMs(r.lat[0]) : 'timeout'} · eu ${r.reachLate[1] ? fmtMs(r.lat[1]) : 'timeout'} · ap ${r.reachLate[2] ? fmtMs(r.lat[2]) : 'timeout'}`,
      tone: hiTone(worstLat, 5, 50),
      hint: 'Extra per-request wait time spent asking the limiter store before routing upstream: cross-region RTT (us-east 1 ms, eu-west 75 ms, ap-northeast 160 ms) plus Redis shard queueing delay. Zero in Local + async sync mode.',
    },
    {
      label: 'Limiter hot shard',
      value: `ρ ${r.rhoLate.toFixed(2)} · ${fmtRate(r.keyOpsLate)}/s ops on 1 key · ${fmtPct(r.timedOutPct, 0)} checks timed out`,
      tone: r.rhoLate < 0.8 ? 'ok' : r.rhoLate <= 1 ? 'warn' : 'bad',
      hint: 'Load ratio ρ (ops/sec ÷ shard capacity) on the single Redis shard holding the hot tenant’s key. Rejected traffic still costs checks unless over-limit decisions are cached at the gateway; ρ > 1 causes timeouts for everyone on that shard.',
    },
    {
      label: 'Backend',
      value: `${(r.utilLate * 100).toFixed(0)}% of ${fmtRate(p.Cb)}/s`,
      tone: r.utilLate < 0.8 ? 'ok' : r.utilLate <= 1 ? 'warn' : 'bad',
      hint: 'Total admitted traffic (hot tenant + background tenants) as a % of backend capacity C_b. Above 100%, M23 load shedding and adaptive concurrency must protect the server (not modelled here).',
    },
    {
      label: 'Metering',
      value: `${fmtRate(r.uncounted)} requests admitted unchecked · ${fmtRate(r.overPlan)} over plan`,
      tone: r.uncounted < 1 ? 'ok' : 'warn',
      hint: 'Requests let through while fail-open was active or the store was unreachable—these never touched a limiter counter, proving why billing must read durable gateway access logs rather than Redis counters.',
    },
    {
      label: 'Config',
      value: `v${r.cfgVersion} · blast radius ${r.blast.toFixed(0)} region-s${r.rolledBackAt !== null ? ' · rolled back at us' : ''}`,
      tone: r.blast > 0 ? 'bad' : 'ok',
      hint: 'Active limit config version and cumulative region-seconds spent serving a bad push or expired config. Staged rollout + auto-rollback and keeping last-known-good config (static stability) shrink blast radius.',
    },
  ];
  return { nodes, edges, metrics, events: eventsOf(r) };
}

export function makeRunner(p: Params): (s: CanvasSimState) => Run {
  let key = '';
  let last: Run | null = null;
  return (s) => {
    const k = `${s.qps}|${[...s.failedNodeIds].sort().join(',')}|${s.partitioned}`;
    if (last && k === key) return last;
    last = run(p, s);
    key = k;
    return last;
  };
}

// ---------------------------------------------------------------------------
// Panel chart data

export interface ChartPoint {
  t: number;
  offered: number;
  adm: number;
  ideal: number;
  limit: number;
  unch: number;
}
export function chartSeries(r: Run): ChartPoint[] {
  const out: ChartPoint[] = [];
  for (let i = 0; i < K.T_SIM; i++) {
    out.push({
      t: i + 1,
      offered: finite(clamp(r.offered[i], 0, 1e7)),
      adm: finite(clamp(r.adm[i], 0, 1e7)),
      ideal: finite(clamp(r.ideal[i], 0, 1e7)),
      limit: finite(r.limit[i]),
      unch: finite(clamp(r.unch[i], 0, 1e7)),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Presets (§2.9)

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  incident: string;
  params: Partial<Params>;
  state: CanvasSimState;
}
const st = (qps: number, partitioned = false, failed: string[] = []): CanvasSimState => ({ qps, failedNodeIds: failed, partitioned });

export const PRESETS: FailurePreset[] = [
  {
    id: 'boundary',
    label: 'Fixed window at the boundary',
    blurb: 'The tenant averages exactly its limit, yet admits 1,000 just before and 1,000 just after each boundary. Switch the algorithm and read the scoreboard.',
    incident: 'Interview trap; Figma: a fixed window allows up to 2× across a boundary.',
    params: { pattern: 'burst', algo: 'fixed', placement: 'central', W: 1, failMode: 'open' },
    state: st(1000),
  },
  {
    id: 'melt',
    label: 'Abusive tenant melts the limiter shard',
    blurb: '50k req/s through a sliding log on one shard: ρ above 1, checks time out. Try fail closed, then cache the over-limit decision.',
    incident: 'Cloudflare / Stripe abuse traffic; GitHub: the limiter is a request-path dependency.',
    params: { algo: 'log', placement: 'central', pattern: 'steady', failMode: 'open', shards: 8, shardCap: 100_000 },
    state: st(50_000),
  },
  {
    id: 'partition',
    label: 'Partition: eu & ap lose the us-east limiter',
    blurb: 'Central store, fail closed, partition at t = 40 s. Compare fail open, Regional + Proportional, and Local + async sync.',
    incident: 'Databricks: the central limiter was a single point of failure; Vitillo Ch 28.',
    params: { algo: 'token', placement: 'central', failMode: 'closed' },
    state: st(2000, true),
  },
  {
    id: 'bad-push',
    label: 'Bad limit pushed to every gateway at once',
    blurb: 'A plan limit of 1% reaches all regions at t = 62 s. Switch the rollout to staged + auto-rollback, then fail the control plane.',
    incident: 'Vitillo Ch 22: the control plane is the riskiest deploy.',
    params: { algo: 'token', placement: 'regional', alloc: 'prop', change: 'bad', rollout: 'all' },
    state: st(2000),
  },
];
