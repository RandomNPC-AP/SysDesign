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
// Overload Lab: a 100 ms time-step fluid model of one service, one cache, one dependency (spec §2.5).
// Deterministic, no randomness. Run once per (params, base load) and shared by metrics, edges and charts.

export type Trigger = 'none' | 'slowdown' | 'surge' | 'flush';
export type Admission = 'unbounded' | 'fixed' | 'codel' | 'adaptive';
export type Retries = 'none' | 'three' | 'budget';
export type Algo = 'gradient' | 'aimd';
export type Sampling = 'head' | 'tail';

export interface SimParams {
  trigger: Trigger;
  admission: Admission;
  retries: Retries;
  Td: number; // dependency timeout, s (30 = Off)
  c: number;
  S0ms: number;
  H0: number;
  D0ms: number;
  Cd: number;
  Tc: number; // client timeout, s
  slowMs: number;
  surgeX: number;
  flushTo: number;
  dur: number;
  Lfixed: number;
  algo: Algo;
  Lmin: number;
  deadline: boolean;
  criticality: boolean;
  kappa: number;
  breaker: boolean;
  budgetPct: number;
  slo: number;
  sampling: Sampling;
  cores: number;
}

export const DEFAULT_PARAMS: SimParams = {
  trigger: 'slowdown',
  admission: 'unbounded',
  retries: 'three',
  Td: 30,
  c: 200,
  S0ms: 10,
  H0: 0.8,
  D0ms: 50,
  Cd: 1000,
  Tc: 1,
  slowMs: 2000,
  surgeX: 2,
  flushTo: 0.2,
  dur: 30,
  Lfixed: 1000,
  algo: 'gradient',
  Lmin: 16,
  deadline: false,
  criticality: false,
  kappa: 0.4,
  breaker: false,
  budgetPct: 10,
  slo: 0.999,
  sampling: 'head',
  cores: 40,
};

export const QPS_CONTROL = { min: 200, max: 6000, step: 100, initial: 2000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 2000, failedNodeIds: [], partitioned: false };

export const TD_STEPS = [30, 2, 1, 0.5, 0.25] as const;
export const C_STEPS = [50, 100, 200, 400, 800] as const;
export const S0_STEPS = [5, 10, 20, 40] as const;
export const H0_STEPS = [0, 0.5, 0.8, 0.9, 0.95] as const;
export const D0_STEPS = [10, 25, 50, 100] as const;
export const CD_STEPS = [250, 500, 1000, 2000, 5000] as const;
export const TC_STEPS = [0.5, 1, 2, 5] as const;
export const SLOW_STEPS = [500, 1000, 2000, 5000] as const;
export const SURGE_STEPS = [1.5, 2, 3] as const;
export const FLUSH_STEPS = [0.5, 0.2, 0] as const;
export const DUR_STEPS = [10, 30, 60, 120] as const;
export const LFIXED_STEPS = [100, 200, 500, 1000, 5000] as const;
export const LMIN_STEPS = [4, 16, 32, 64] as const;
export const KAPPA_STEPS = [0.2, 0.4, 0.6, 0.8] as const;
export const BUDGET_STEPS = [5, 10, 20, 50] as const;
export const CORES_STEPS = [20, 40, 80] as const;

export const K = {
  DT: 0.1,
  T_SIM: 240,
  STEPS: 2400,
  T_TRIG: 30,
  AGE_MAX: 60,
  Q_CAP: 1e6,
  AMP_MAX: 20,
  TD_OFF: 30,
  Q_RETRY: 0.75,
  RETRY_SPREAD: 10,
  K_FILL: 20000,
  CODEL_M: 0.1,
  BUF: 0.1,
  GRAD_MIN: 0.5,
  GRAD_MAX: 2.0,
  BRK_WINDOW: 5,
  BRK_RATIO: 0.5,
  BRK_MIN_CALLS: 20,
  BRK_OPEN: 10,
  BRK_PROBE: 0.1,
  RATE_MAX: 1e7,
  SPANS_PER_TRACE: 10,
  DECISION_WAIT_S: 30,
} as const;

export const ADMISSION_LABEL: Record<Admission, string> = {
  unbounded: 'Unbounded FIFO queue',
  fixed: 'Fixed limit L (FIFO, reject over L)',
  codel: 'CoDel + adaptive LIFO',
  adaptive: 'Adaptive limit (gradient)',
};
const ADM_SHORT: Record<Admission, string> = { unbounded: 'unbounded FIFO', fixed: 'fixed limit', codel: 'CoDel + LIFO', adaptive: 'adaptive limit' };
const RETRY_LABEL: Record<Retries, string> = { none: 'none', three: '3 retries', budget: '3 retries, budget' };

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= K.RATE_MAX) return '>10M/s (saturated)';
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 100) return v.toFixed(0);
  if (v >= 10) return v.toFixed(1);
  if (v === 0) return '0';
  return v.toFixed(2);
}
export function fmtPct(f: number, d = 0): string {
  const v = Math.max(0, finite(f)) * 100;
  if (v >= 10_000) return '>10,000%';
  if (v > 0 && v < 0.1) return '<0.1%';
  return `${v.toFixed(v < 10 && d === 0 && v !== 0 ? 1 : d)}%`;
}
export function fmtSec(s: number): string {
  const v = Math.max(0, finite(s));
  if (v >= 60) return '>60 s';
  if (v < 1) return `${(v * 1000).toFixed(0)} ms`;
  return `${v.toFixed(v < 10 ? 1 : 0)} s`;
}
const fmtMs = (ms: number) => (ms >= 10_000 ? `${(ms / 1000).toFixed(0)} s` : `${ms.toFixed(0)} ms`);

// ---------------------------------------------------------------------------
// The run

const NB = 48; // log latency buckets, 10 ms .. 60 s
const LAT_LO = 0.01;
const LAT_HI = 60;
const bucketOf = (lat: number) => {
  if (lat <= LAT_LO) return 0;
  if (lat >= LAT_HI) return NB - 1;
  return 1 + Math.floor((Math.log(lat / LAT_LO) / Math.log(LAT_HI / LAT_LO)) * (NB - 2));
};
const bucketLat = (i: number) => (i === 0 ? LAT_LO : LAT_LO * Math.pow(LAT_HI / LAT_LO, (i - 0.5) / (NB - 2)));

export type BrkState = 'off' | 'closed' | 'open' | 'half-open';
const BRK_CODE: Record<BrkState, number> = { off: 0, closed: 1, open: 2, 'half-open': 3 };

export interface Series {
  offered: Float64Array;
  first: Float64Array;
  retried: Float64Array;
  admitted: Float64Array;
  shed: Float64Array;
  thr: Float64Array;
  good: Float64Array;
  mu: Float64Array;
  q: Float64Array;
  L: Float64Array;
  H: Float64Array;
  Deff: Float64Array;
  hold: Float64Array;
  rhoD: Float64Array;
  calls: Float64Array;
  errs: Float64Array;
  fills: Float64Array;
  wasted: Float64Array;
  drops: Float64Array;
  brk: Float64Array;
  lat: Float64Array; // mean ok latency
}

export interface Run {
  p: SimParams;
  lam0: number;
  s: Series;
  trigEnd: number;
  h0: number;
  attempts: number;
  goodTot: number;
  bad: number;
  sli: number;
  burn: Record<number, number>;
  alert: string;
  budget30d: number;
  cpu: Float64Array;
  cpuPeak: number;
  cpuAlert: boolean;
  recoveredAt: number | null; // seconds after trigEnd
  metastable: boolean;
  wastedPct: number;
  p50: number;
  p99: number;
  qMax: number;
  critSuccess: number;
  nonSuccess: number;
  shedPct: number;
  degradedPct: number;
  goodEnd: number;
  goodMin: number;
  offeredPeak: number;
  ampPeak: number;
  rhoEnd: number;
  failing: number;
  headKept: number;
  tailKept: number;
  spans: number;
  oom: boolean;
  firstBrkOpen: number | null;
  brkErrPct: number;
  snap: number;
  minHcache: number;
  fillsMean: number;
  recoverHsec: number | null;
}

export function run(p: SimParams, lam0: number): Run {
  const { DT, STEPS } = K;
  const S0 = p.S0ms / 1000;
  const D0 = p.D0ms / 1000;
  const Tc = p.Tc;
  const TcSteps = Math.max(1, Math.round(Tc / DT));
  const AMAX = Math.round(K.AGE_MAX / DT);
  const qC = new Float64Array(AMAX + 2);
  const qN = new Float64Array(AMAX + 2);
  const inC = new Float64Array(STEPS + K.RETRY_SPREAD + 3);
  const inN = new Float64Array(STEPS + K.RETRY_SPREAD + 3);
  const hist = new Float64Array(NB);
  const mk = () => new Float64Array(K.T_SIM);
  const s: Series = {
    offered: mk(), first: mk(), retried: mk(), admitted: mk(), shed: mk(), thr: mk(), good: mk(), mu: mk(), q: mk(), L: mk(), H: mk(),
    Deff: mk(), hold: mk(), rhoD: mk(), calls: mk(), errs: mk(), fills: mk(), wasted: mk(), drops: mk(), brk: mk(), lat: mk(),
  };
  const trigEndT = p.trigger === 'none' ? K.T_TRIG : K.T_TRIG + p.dur;

  const unboundedQ = p.admission === 'unbounded' || p.admission === 'codel';
  const Lmax = 4 * p.c;
  let L = p.c;
  let H = p.H0;
  let rhoD = (lam0 * (1 - p.H0)) / p.Cd;
  // reference hold time at t = 0
  const hold0 = (() => {
    const amp = 1 / (1 - Math.min(rhoD, 0.95));
    const Deff = D0 * amp;
    const Perr = Math.exp(-p.Td / Math.max(Deff, 1e-9));
    return S0 + (1 - p.H0) * Deff * (1 - Perr);
  })();
  const minRTT = hold0;

  let brk: BrkState = p.breaker ? 'closed' : 'off';
  let brkOpenSteps = 0;
  const wCalls = new Float64Array(K.BRK_WINDOW);
  const wErrs = new Float64Array(K.BRK_WINDOW);
  let wIdx = 0;
  let probeCalls = 0;
  let probeErrs = 0;
  let sCalls = 0;
  let sErrs = 0;
  let firstBrkOpen: number | null = null;

  let tokens = 0;
  let standing = false;
  let top = 0;
  let oom = false;

  // totals
  let attempts = 0;
  let goodTot = 0;
  let goodC = 0;
  let goodN = 0;
  let firstC = 0;
  let firstN = 0;
  let thrTot = 0;
  let wastedTot = 0;
  let fallbackTot = 0;
  let shedTot = 0;
  let qMax = 0;
  let depErrTot = 0;
  let depCallTot = 0;
  let minH = H;

  // per-second accumulators
  let aOffered = 0, aFirst = 0, aRetry = 0, aAdm = 0, aShed = 0, aThr = 0, aGood = 0, aMu = 0, aCalls = 0, aErrs = 0, aFills = 0, aWasted = 0, aDrops = 0;
  let aLatSum = 0, aLatOk = 0, aHold = 0, aDeff = 0, aRttSum = 0;
  let sampleRTT = minRTT;
  let aTimeouts = 0;

  for (let t = 0; t < STEPS; t++) {
    const time = t * DT;
    const active = time >= K.T_TRIG && time < K.T_TRIG + p.dur && p.trigger !== 'none';
    const lamNow = lam0 * (p.trigger === 'surge' && active ? p.surgeX : 1);
    const Dspike = p.trigger === 'slowdown' && active ? p.slowMs / 1000 : 0;
    if (p.trigger === 'flush' && t === Math.round(K.T_TRIG / DT)) H = Math.min(H, p.flushTo);

    // Step 1
    const amp = 1 / (1 - Math.min(rhoD, 0.95));
    const Deff = D0 * Math.min(amp, K.AMP_MAX) + Dspike;
    const Perr = Math.exp(-p.Td / Math.max(Deff, 1e-9));
    const Ecall = Deff * (1 - Perr);
    const m = 1 - H;
    const callShare = brk === 'open' ? 0 : brk === 'half-open' ? K.BRK_PROBE : 1;
    const h = S0 + m * callShare * Ecall;

    // Step 2
    const Lt = unboundedQ ? Infinity : p.admission === 'fixed' ? p.Lfixed : L;
    const slots = Math.min(p.c, Lt);
    const queueCap = unboundedQ ? K.Q_CAP : Math.max(Lt - p.c, 0);
    const nt = (slots / h) * DT;

    // Step 3
    let Qtot = 0;
    for (let k = 0; k <= top; k++) Qtot += qC[k] + qN[k];
    const firstT = lamNow * DT;
    const fC = firstT * p.kappa;
    const fN = firstT - fC;
    const rC = inC[t];
    const rN = inN[t];
    const aC = fC + rC;
    const aN = fN + rN;
    const aTot = aC + aN;
    const room = Math.max(0, queueCap + nt - Qtot);
    let admC: number;
    let admN: number;
    if (p.criticality) {
      admC = Math.min(aC, room);
      admN = Math.min(aN, Math.max(room - admC, 0));
    } else {
      const adm = Math.min(aTot, room);
      admC = aTot > 0 ? (adm * aC) / aTot : 0;
      admN = adm - admC;
    }
    const rejC = aC - admC;
    const rejN = aN - admN;
    qC[0] += admC;
    qN[0] += admN;
    if (t === 0 || true) top = Math.max(top, 0);
    attempts += aTot;
    firstC += fC;
    firstN += fN;

    // Step 4: pre-work drops
    let expired = 0;
    if (p.deadline && p.admission !== 'codel') {
      for (let k = TcSteps; k <= top; k++) {
        expired += qC[k] + qN[k];
        qC[k] = 0;
        qN[k] = 0;
      }
    }

    // Step 5: serve
    let remaining = nt;
    let depCalls = 0;
    let errsT = 0;
    let fillsT = 0;
    let goodT = 0;
    let wastedT = 0;
    let thrT = 0;
    let fallbackT = 0;
    let failC = rejC;
    let failN = rejN;
    const lifo = p.admission === 'codel' && standing;
    const passes = p.criticality ? [0, 1] : [2];
    for (const pass of passes) {
      for (let i = 0; i <= top; i++) {
        if (remaining <= 1e-12) break;
        const k = lifo ? i : top - i;
        const cC = pass === 1 ? 0 : qC[k];
        const cN = pass === 0 ? 0 : qN[k];
        const avail = cC + cN;
        if (avail <= 1e-12) continue;
        const x = Math.min(avail, remaining);
        remaining -= x;
        const xc = (x * cC) / avail;
        const xn = x - xc;
        qC[k] -= xc;
        qN[k] -= xn;
        const ak = k * DT;
        const lat = ak + DT / 2 + h;
        const dc = x * m * callShare;
        const er = dc * Perr;
        const fb = x * m * (1 - callShare);
        const ok = x - er;
        depCalls += dc;
        errsT += er;
        fallbackT += fb;
        thrT += x;
        if (lat <= Tc) {
          goodT += ok;
          fillsT += dc * (1 - Perr);
          goodC += (ok * xc) / x;
          goodN += (ok * xn) / x;
          if (er > 0) {
            failC += (er * xc) / x;
            failN += (er * xn) / x;
          }
        } else {
          wastedT += ok;
          if (ak < Tc) {
            failC += (ok * xc) / x;
            failN += (ok * xn) / x;
            aTimeouts += ok;
          }
        }
        hist[bucketOf(lat)] += ok;
        aLatSum += ok * lat;
        aRttSum += ok * (ak + h);
        aLatOk += ok;
      }
    }
    let codelDrops = 0;
    if (p.admission === 'codel' && standing) {
      const kmin = Math.max(1, Math.round(K.CODEL_M / DT));
      for (let k = kmin; k <= top; k++) {
        codelDrops += qC[k] + qN[k];
        failC += qC[k];
        failN += qN[k];
        qC[k] = 0;
        qN[k] = 0;
      }
    }

    // Step 6: age the queue
    let timeoutsC = 0;
    let timeoutsN = 0;
    for (let k = Math.min(top, AMAX); k >= 0; k--) {
      qC[k + 1] = qC[k];
      qN[k + 1] = qN[k];
    }
    qC[0] = 0;
    qN[0] = 0;
    top = Math.min(top + 1, AMAX + 1);
    if (TcSteps <= AMAX + 1) {
      timeoutsC = qC[TcSteps];
      timeoutsN = qN[TcSteps];
    }
    let reset = 0;
    if (top >= AMAX) {
      reset = qC[AMAX] + qN[AMAX];
      qC[AMAX] = 0;
      qN[AMAX] = 0;
    }
    let Qnow = 0;
    for (let k = 0; k <= top; k++) Qnow += qC[k] + qN[k];
    if (Qnow > K.Q_CAP) {
      oom = true;
      const f = K.Q_CAP / Qnow;
      for (let k = 0; k <= top; k++) {
        qC[k] *= f;
        qN[k] *= f;
      }
      Qnow = K.Q_CAP;
    }
    while (top > 0 && qC[top] + qN[top] <= 1e-12) top--;
    standing = Qnow > 1e-9;
    failC += timeoutsC;
    failN += timeoutsN;
    qMax = Math.max(qMax, Qnow);

    // Step 7: retries
    let G = 0;
    let Gc = 0;
    let Gn = 0;
    if (p.retries !== 'none') {
      const fail = failC + failN;
      G = K.Q_RETRY * fail;
      if (p.retries === 'budget') {
        tokens = Math.min(tokens + (p.budgetPct / 100) * firstT, (p.budgetPct / 100) * firstT * 100);
        const g2 = Math.min(G, tokens);
        tokens -= g2;
        G = g2;
      }
      const f = fail > 1e-12 ? G / fail : 0;
      Gc = failC * f;
      Gn = failN * f;
      for (let j = 1; j <= K.RETRY_SPREAD; j++) {
        inC[t + j] += Gc / K.RETRY_SPREAD;
        inN[t + j] += Gn / K.RETRY_SPREAD;
      }
    }

    // Step 8 + 9
    rhoD = 0.7 * rhoD + 0.3 * (depCalls / DT / p.Cd);
    H = Math.min(p.H0, H + ((p.H0 - H) * fillsT) / K.K_FILL);
    minH = Math.min(minH, H);

    // totals
    goodTot += goodT;
    thrTot += thrT;
    wastedTot += wastedT;
    fallbackTot += fallbackT;
    depErrTot += errsT;
    depCallTot += depCalls;
    const rejTot = rejC + rejN;
    shedTot += rejTot + codelDrops + expired;

    // accumulators
    aOffered += aTot;
    aFirst += firstT;
    aRetry += rC + rN;
    aAdm += admC + admN;
    aShed += rejTot + codelDrops + expired + reset;
    aThr += thrT;
    aGood += goodT;
    aMu += nt;
    aCalls += depCalls;
    aErrs += errsT;
    aFills += fillsT;
    aWasted += wastedT;
    aDrops += codelDrops + expired + reset;
    aHold += h;
    aDeff += Deff;
    sCalls += depCalls;
    sErrs += errsT;
    if (brk === 'half-open') {
      probeCalls += depCalls;
      probeErrs += errsT;
    }

    // Step 10: every second
    if ((t + 1) % 10 === 0) {
      const sec = (t + 1) / 10 - 1;
      s.offered[sec] = aOffered / 1;
      s.first[sec] = aFirst;
      s.retried[sec] = aRetry;
      s.admitted[sec] = aAdm;
      s.shed[sec] = aShed;
      s.thr[sec] = aThr;
      s.good[sec] = aGood;
      s.mu[sec] = aMu;
      s.q[sec] = Qnow;
      s.L[sec] = unboundedQ ? 0 : p.admission === 'fixed' ? p.Lfixed : L;
      s.H[sec] = H;
      s.Deff[sec] = (aDeff / 10) * 1000;
      s.hold[sec] = aHold / 10;
      s.rhoD[sec] = rhoD;
      s.calls[sec] = aCalls;
      s.errs[sec] = aErrs;
      s.fills[sec] = aFills;
      s.wasted[sec] = aWasted;
      s.drops[sec] = aDrops;
      s.brk[sec] = BRK_CODE[brk];
      s.lat[sec] = aLatOk > 1e-9 ? aLatSum / aLatOk : 0;
      if (aLatOk > 1e-9) sampleRTT = aRttSum / aLatOk;

      if (p.admission === 'adaptive') {
        if (p.algo === 'gradient') {
          const g = clamp((minRTT * (1 + K.BUF)) / Math.max(sampleRTT, 1e-9), K.GRAD_MIN, K.GRAD_MAX);
          L = clamp(g * L + Math.sqrt(L), p.Lmin, Lmax);
        } else {
          L = sampleRTT > 2 * minRTT || aTimeouts + aDrops > 0 ? Math.max(p.Lmin, 0.8 * L) : Math.min(Lmax, L + 5);
        }
      }
      if (p.breaker) {
        wCalls[wIdx % K.BRK_WINDOW] = sCalls;
        wErrs[wIdx % K.BRK_WINDOW] = sErrs;
        wIdx++;
        let wc = 0;
        let we = 0;
        for (let j = 0; j < K.BRK_WINDOW; j++) {
          wc += wCalls[j];
          we += wErrs[j];
        }
        if (brk === 'closed') {
          if (wc >= K.BRK_MIN_CALLS && we / Math.max(wc, 1e-9) >= K.BRK_RATIO) {
            brk = 'open';
            brkOpenSteps = 0;
            if (firstBrkOpen === null) firstBrkOpen = sec + 1;
          }
        } else if (brk === 'open') {
          brkOpenSteps++;
          if (brkOpenSteps >= K.BRK_OPEN) {
            brk = 'half-open';
            probeCalls = 0;
            probeErrs = 0;
          }
        } else if (brk === 'half-open') {
          if (probeCalls > 1e-9) {
            if (probeErrs / probeCalls < K.BRK_RATIO) {
              brk = 'closed';
              wCalls.fill(0);
              wErrs.fill(0);
            } else {
              brk = 'open';
              brkOpenSteps = 0;
            }
          }
        }
      }
      shedTot += 0;
      aOffered = aFirst = aRetry = aAdm = aShed = aThr = aGood = aMu = aCalls = aErrs = aFills = aWasted = aDrops = 0;
      aLatSum = aLatOk = aHold = aDeff = aTimeouts = aRttSum = 0;
      sCalls = sErrs = 0;
    }
  }

  // ---- Step 11 outputs
  const T = K.T_SIM;
  const S0v = S0;
  const bad = Math.max(attempts - goodTot, 0);
  const sli = goodTot / Math.max(attempts, 1);
  const budgetFrac = 1 - p.slo;
  const burn: Record<number, number> = {};
  for (const w of [300, 1800, 3600, 21600, 259200]) {
    burn[w] = bad / Math.max(attempts + lam0 * (w - T), 1e-9) / Math.max(budgetFrac, 1e-9);
  }
  const alert =
    burn[3600] >= 14.4 && burn[300] >= 14.4
      ? 'Page (fast burn: 2% of budget in 1 h)'
      : burn[21600] >= 6 && burn[1800] >= 6
        ? 'Page (5% in 6 h)'
        : burn[259200] >= 1
          ? 'Ticket (10% in 3 d)'
          : 'No alert';
  const budget30d = Math.min(bad / Math.max(lam0 * 2_592_000 * budgetFrac, 1e-9), 10);
  const cpu = new Float64Array(T);
  for (let i = 0; i < T; i++) cpu[i] = (s.thr[i] * S0v) / p.cores;
  // CPU alert: a 60 s window (or the whole trigger window if shorter) with mean CPU >= 80%, evaluated inside the trigger window
  const w0 = p.trigger === 'none' ? 0 : K.T_TRIG;
  const w1 = p.trigger === 'none' ? T : Math.min(T, Math.round(trigEndT));
  const win = Math.max(1, Math.min(60, w1 - w0));
  let cpuPeak = 0;
  for (let i = w0; i < w1; i++) cpuPeak = Math.max(cpuPeak, cpu[i]);
  let cpuAlert = false;
  for (let i = w0; i + win <= w1 && !cpuAlert; i++) {
    let sum = 0;
    for (let j = 0; j < win; j++) sum += cpu[i + j];
    if (sum / win >= 0.8) cpuAlert = true;
  }
  // recovery
  let recoveredAt: number | null = null;
  let run10 = 0;
  for (let i = Math.ceil(trigEndT); i < T; i++) {
    if (s.good[i] >= 0.95 * lam0) {
      run10++;
      if (run10 >= 10) {
        recoveredAt = i - 9 - trigEndT;
        break;
      }
    } else run10 = 0;
  }
  const endMu = mean(s.mu, T - 5, T);
  const endOff = mean(s.offered, T - 5, T);
  const rhoEnd = endOff / Math.max(endMu, 1e-9);
  const metastable = recoveredAt === null && rhoEnd > 1;
  // latency percentiles
  const pctl = (q: number) => {
    let tot = 0;
    for (let i = 0; i < NB; i++) tot += hist[i];
    if (tot <= 1e-9) return 0;
    let cum = 0;
    for (let i = 0; i < NB; i++) {
      cum += hist[i];
      if (cum / tot >= q) return bucketLat(i);
    }
    return LAT_HI;
  };
  let ampPeak = 1;
  for (let i = 0; i < T; i++) if (s.first[i] > 1e-9) ampPeak = Math.max(ampPeak, s.offered[i] / s.first[i]);
  const snap = Math.min(T - 1, Math.max(0, Math.round(trigEndT) - 1));
  const failing = bad;
  const peakOffered = Math.max(...Array.from(s.offered));
  const minGoodFrom = (() => {
    let mn = Infinity;
    for (let i = K.T_TRIG; i < T; i++) mn = Math.min(mn, s.good[i]);
    return Number.isFinite(mn) ? mn : 0;
  })();
  let fillsMean = 0;
  {
    let n = 0;
    for (let i = K.T_TRIG; i < Math.min(T, K.T_TRIG + 60); i++) {
      fillsMean += s.fills[i];
      n++;
    }
    fillsMean /= Math.max(n, 1);
  }
  // cache recovery time (seconds after trigger end for H to reach 0.95*H0)
  let recoverHsec: number | null = null;
  if (p.trigger === 'flush') {
    for (let i = Math.ceil(K.T_TRIG); i < T; i++) {
      if (s.H[i] >= 0.95 * p.H0 && i > K.T_TRIG + 1) {
        recoverHsec = i - K.T_TRIG;
        break;
      }
    }
  }
  return {
    p, lam0, s, trigEnd: trigEndT, h0: hold0, attempts, goodTot, bad, sli, burn, alert, budget30d, cpu, cpuPeak, cpuAlert, recoveredAt,
    metastable, wastedPct: wastedTot / Math.max(thrTot, 1), p50: pctl(0.5), p99: pctl(0.99), qMax,
    critSuccess: goodC / Math.max(firstC, 1e-9), nonSuccess: goodN / Math.max(firstN, 1e-9), shedPct: shedTot / Math.max(attempts, 1),
    degradedPct: fallbackTot / Math.max(goodTot, 1e-9), goodEnd: mean(s.good, T - 10, T), goodMin: minGoodFrom, offeredPeak: peakOffered, ampPeak,
    rhoEnd, failing, headKept: 0.01 * failing, tailKept: failing + 0.01 * goodTot,
    spans: peakOffered * K.SPANS_PER_TRACE * K.DECISION_WAIT_S, oom, firstBrkOpen,
    brkErrPct: depCallTot > 1e-9 ? depErrTot / depCallTot : 0, snap, minHcache: minH, fillsMean, recoverHsec,
  };
}

function mean(a: Float64Array, lo: number, hi: number): number {
  let s = 0;
  const l = Math.max(0, lo);
  for (let i = l; i < hi; i++) s += a[i];
  return s / Math.max(hi - l, 1);
}

// ---------------------------------------------------------------------------
// Events (§2.8)

export function eventsOf(r: Run): string[] {
  const p = r.p;
  const s = r.s;
  const ev: string[] = [];
  const i = r.snap;
  const Deff = s.Deff[i];
  const hold = s.hold[i];
  const mu = s.mu[i];
  const off = s.offered[i];
  const cpu = r.cpu[i];
  const m = 1 - s.H[i];
  const Perr = Math.exp(-p.Td / Math.max(Deff / 1000, 1e-9));
  if (p.trigger === 'slowdown' && p.Td >= 30) {
    ev.push(
      `Dependency latency rose to ${fmtMs(Deff)}. Each request now holds a worker for ${fmtMs(hold * 1000)}, so ${p.c} workers serve ${fmtRate(mu)}/s against ${fmtRate(off)}/s offered. CPU is ${fmtPct(cpu, 0)}: the threads are blocked, not busy, so a CPU alert or CPU autoscaler sees nothing.`,
    );
  }
  if (r.qMax / Math.max(mu, 1e-9) > p.Tc && r.wastedPct > 0.05) {
    ev.push(
      `The queue reached ${fmtRate(r.qMax)} requests: a new arrival waits ${fmtSec(r.qMax / Math.max(mu, 1e-9))}, longer than the ${p.Tc} s client timeout. The service is completing requests whose clients have already left: ${fmtPct(r.wastedPct, 0)} of its work is wasted.`,
    );
  }
  if (p.retries !== 'none' && r.ampPeak > 1.3) {
    ev.push(
      `Clients retried failed attempts: offered load peaked at ${r.ampPeak.toFixed(1)}× the first-attempt demand. Retries are now part of the load that keeps the queue standing.`,
    );
  }
  if (r.metastable) {
    ev.push(
      `The trigger ended at t = ${r.trigEnd} s, but at t = 240 s offered load is still ${r.rhoEnd.toFixed(1)}× capacity and goodput is ${fmtRate(r.goodEnd)}/s. Two stable states exist; this is the bad one. Waiting does not help: cut load (shed, drop stale work, budget retries) or add capacity.`,
    );
  }
  if (p.trigger === 'flush' || (s.H[i] < p.H0 * 0.9 && p.trigger !== 'none')) {
    if (r.recoverHsec === null && s.H[239] < p.H0 * 0.9) {
      ev.push(
        `Hit ratio fell to ${fmtPct(s.H[239], 0)}; ${fmtPct(1 - s.H[239], 0)} of requests now call the dependency (${s.rhoD[239].toFixed(1)}× its capacity, ${fmtMs(s.Deff[239])}). The cache only refills from requests that finish in time (${fmtRate(s.fills[239])}/s), so it is stuck: the Slack 2-22-22 loop.`,
      );
    } else if (r.recoverHsec !== null && p.trigger === 'flush') {
      ev.push(
        `Admission kept completions fresh: ${fmtRate(r.fillsMean)}/s refills brought the hit ratio back to ${fmtPct(s.H[239], 0)} in ${r.recoverHsec} s.`,
      );
    }
  }
  if (p.Td < 30 && p.trigger !== 'none') {
    ev.push(
      `Dependency timeout ${fmtSec(p.Td)}: ${fmtPct(Perr, 0)} of calls fail fast instead of holding a worker for ${fmtMs(Deff)}. Errors replace slowness; the pool keeps serving cache hits.`,
    );
  }
  if (p.Td >= p.Tc) {
    ev.push(
      `The dependency timeout (${p.Td >= 30 ? 'Off (30 s)' : fmtSec(p.Td)}) is longer than the client timeout (${p.Tc} s): every call that hits it holds a worker for a response nobody will read.`,
    );
  }
  if (p.admission === 'codel') {
    ev.push(
      `The queue has been standing, so CoDel dropped requests queued longer than ${K.CODEL_M * 1000} ms and adaptive LIFO served the newest first: every served request is still wanted, and p99 stays at ${fmtSec(r.p99)}.`,
    );
  }
  if (p.admission === 'fixed' && (p.Lfixed - p.c) / Math.max(mu, 1e-9) > p.Tc) {
    ev.push(
      `Fixed limit L = ${p.Lfixed} allows ${Math.max(p.Lfixed - p.c, 0)} queued requests: ${fmtSec(Math.max(p.Lfixed - p.c, 0) / Math.max(mu, 1e-9))} of queue at the current hold time, above the client timeout. A limit sized for ${fmtMs(r.h0 * 1000)} is wrong at ${fmtMs(hold * 1000)} (Little's law).`,
    );
  }
  if (p.admission === 'adaptive') {
    ev.push(
      `Latency rose to ${fmtMs(s.lat[i] * 1000)} vs minRTT ${fmtMs(r.h0 * 1000)}: the ${p.algo === 'gradient' ? 'gradient' : 'AIMD rule'} cut the limit to ${s.L[i].toFixed(0)} (floor ${p.Lmin}). It protects the dependency, but it cannot tell a slow dependency from overload: pair it with a timeout and breaker.`,
    );
  }
  if (p.breaker && r.firstBrkOpen === null && p.trigger !== 'none') {
    ev.push(
      `Breaker is on but saw ${fmtPct(r.brkErrPct, 0)} errors: with no timeout, slow calls are not failures. Set a timeout so slowness becomes a countable error.`,
    );
  }
  if (p.breaker && r.firstBrkOpen !== null) {
    ev.push(
      `Breaker opened after ${fmtPct(r.brkErrPct, 0)} dependency timeouts in 5 s: cache misses get a fallback (${fmtPct(r.degradedPct, 0)} of responses degraded) and the dependency's load drops to probes.`,
    );
  }
  if (p.criticality) {
    ev.push(
      `Shedding took non-critical requests first: critical success ${fmtPct(r.critSuccess, 0)} vs non-critical ${fmtPct(r.nonSuccess, 0)}.`,
    );
  }
  if (p.retries === 'budget') {
    ev.push(
      `The ${p.budgetPct}% retry budget capped retries: offered load stayed within ${r.ampPeak.toFixed(1)}× of demand.`,
    );
  }
  if (r.burn[3600] >= 14.4 && r.burn[300] >= 14.4) {
    ev.push(
      `SLI at the load balancer was ${fmtPct(r.sli, 1)} during the run. One-hour burn rate ${r.burn[3600].toFixed(1)}× and 5-minute ${r.burn[300].toFixed(1)}× are both above 14.4: this pages (2% of the 30-day budget in an hour).`,
    );
  } else {
    ev.push(
      `This incident used ${fmtPct(r.budget30d, 1)} of the 30-day budget: below the fast-burn page; it would show up as a ticket only if the 3-day burn exceeds 1×.`,
    );
  }
  if (r.oom) {
    ev.push(
      `The unbounded queue passed ${fmtRate(K.Q_CAP)} requests: in a real process this is an out-of-memory crash, which turns a brownout into an outage.`,
    );
  }
  ev.push(
    `${fmtRate(r.failing)} attempts failed or were slow. Head sampling at 1% kept about ${fmtRate(r.headKept)} of their traces; tail sampling would keep all ${fmtRate(r.failing)}, at the cost of buffering ${fmtRate(r.spans)} spans for 30 s in a collector tier that receives all spans of a trace.`,
  );
  void m;
  return ev;
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS: CanvasGroup[] = [{ id: 'svc-box', label: 'One service (fleet-wide pool)', x: 30, y: 12, w: 54, h: 76 }];

export function nodesFor(r: Run): CanvasNode[] {
  const p = r.p;
  const i = r.snap;
  const s = r.s;
  const busy = clamp((s.thr[i] * s.hold[i]) / p.c, 0, 1);
  const brkLabel = (['off', 'closed', 'open', 'half-open'] as const)[s.brk[i]];
  const Lshown = p.admission === 'fixed' ? p.Lfixed : p.admission === 'adaptive' ? s.L[i].toFixed(0) : '∞';
  return [
    { id: 'clients', label: 'Clients', kind: 'client', x: 6, y: 50, sublabel: `${fmtRate(r.lam0)}/s · retries ${RETRY_LABEL[p.retries]}`, failable: false },
    { id: 'lb', label: 'Load balancer', kind: 'lb', x: 20, y: 50, sublabel: 'SLI measured here', failable: false },
    {
      id: 'admit',
      label: 'Admission',
      kind: 'queue',
      x: 38,
      y: 50,
      sublabel: `${ADM_SHORT[p.admission]} · L ${Lshown} · queue ${fmtRate(s.q[i])}`,
      failable: false,
    },
    {
      id: 'svc',
      label: 'Service workers',
      kind: 'service',
      x: 56,
      y: 50,
      sublabel: `${p.c} workers · ${(busy * 100).toFixed(0)}% busy · CPU ${(r.cpu[i] * 100).toFixed(0)}%`,
      failable: false,
    },
    { id: 'cache', label: 'Cache', kind: 'cache', x: 76, y: 24, sublabel: `hit ${(s.H[i] * 100).toFixed(0)}%`, failable: false },
    { id: 'breaker', label: 'Breaker', kind: 'service', x: 76, y: 76, sublabel: brkLabel, failable: false },
    { id: 'dep', label: 'Dependency', kind: 'db', x: 93, y: 76, sublabel: `${fmtMs(s.Deff[i])} · ρ ${s.rhoD[i].toFixed(2)}`, failable: false },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-cl', from: 'clients', to: 'lb' },
    { id: 'e-la', from: 'lb', to: 'admit' },
    { id: 'e-as', from: 'admit', to: 'svc' },
    { id: 'e-sc', from: 'svc', to: 'cache' },
    { id: 'e-sb', from: 'svc', to: 'breaker' },
    { id: 'e-bd', from: 'breaker', to: 'dep' },
    { id: 'e-ret', from: 'lb', to: 'clients', async: true },
  ];
}

const hiTone = (v: number, ok: number, warn: number): MetricTone => (v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
const loTone = (v: number, ok: number, warn: number): MetricTone => (v <= ok ? 'ok' : v <= warn ? 'warn' : 'bad');

export function toResult(r: Run): SimulationResult {
  const p = r.p;
  const s = r.s;
  const i = r.snap;
  const busy = clamp((s.thr[i] * s.hold[i]) / p.c, 0, 1);
  const rhoNow = s.offered[i] / Math.max(s.mu[i], 1e-9);
  const brkNow = s.brk[i];
  const nodes: Record<string, Partial<NodeStatus>> = {
    clients: { health: 'healthy' },
    lb: { health: r.sli < 0.5 ? 'critical' : r.sli < 0.95 ? 'degraded' : 'healthy' },
    admit: { health: (rhoNow > 1 && s.q[i] / Math.max(s.mu[i], 1e-9) > p.Tc ? 'critical' : s.q[i] > 0 ? 'degraded' : 'healthy') as NodeHealth },
    svc: { health: busy > 0.97 && r.wastedPct > 0.2 ? 'critical' : busy > 0.8 ? 'degraded' : 'healthy', utilization: busy },
    cache: { health: s.H[i] < p.H0 * 0.5 ? 'critical' : s.H[i] < p.H0 * 0.9 ? 'degraded' : 'healthy' },
    breaker: { health: brkNow === 2 ? 'critical' : brkNow === 3 ? 'degraded' : 'healthy' },
    dep: { health: s.rhoD[i] > 0.9 ? 'critical' : s.rhoD[i] > 0.7 || s.Deff[i] > 4 * p.D0ms ? 'degraded' : 'healthy', utilization: Math.min(s.rhoD[i], 10) },
  };
  const hasRetry = s.retried[i] > 0.5;
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-cl': { state: 'active', label: `${fmtRate(s.offered[i])}/s offered (${(s.offered[i] / Math.max(s.first[i], 1e-9)).toFixed(1)}× base)` },
    'e-la': { state: 'active', label: `${fmtRate(s.admitted[i])}/s in · ${fmtRate(s.shed[i])}/s shed` },
    'e-as': { state: 'active', label: `${fmtRate(s.thr[i])}/s served · ${fmtRate(s.good[i])}/s good` },
    'e-sc': { state: 'active', label: `${fmtRate(s.thr[i])}/s` },
    'e-sb': { state: 'active', label: `${fmtRate(s.thr[i] * (1 - s.H[i]))}/s misses` },
    'e-bd':
      brkNow === 2
        ? { state: 'severed', label: 'open: fallback' }
        : { state: 'active', label: `${fmtRate(s.calls[i])}/s calls · ${((s.errs[i] / Math.max(s.calls[i], 1e-9)) * 100).toFixed(0)}% timeouts` },
    'e-ret': hasRetry ? { state: 'active', label: `${fmtRate(s.retried[i])}/s retries` } : { state: 'idle' },
  };
  const rec = r.recoveredAt;
  const peakCap = Math.max(...Array.from(s.mu));
  void peakCap;
  const metrics: CanvasMetric[] = [
    {
      label: 'Goodput (end of run)',
      value: `${fmtRate(r.goodEnd)}/s of ${fmtRate(r.lam0)}/s · min ${fmtRate(r.goodMin)}/s`,
      tone: hiTone(r.goodEnd / r.lam0, 0.95, 0.5),
      hint: 'Goodput counts only useful responses finished before the client timeout T_c; raw throughput still looks high while serving already-abandoned requests. Healthy overload control keeps goodput flat past the knee.',
    },
    {
      label: 'Offered / capacity',
      value: `${fmtRate(r.offeredPeak)}/s peak · ρ ${r.rhoEnd.toFixed(2)} at end · ${r.ampPeak.toFixed(1)}× from retries`,
      tone: loTone(r.rhoEnd, 0.8, 1),
      hint: 'Capacity μ = worker slots ÷ hold time (Little’s law). Utilisation ρ = offered load ÷ μ; once ρ > 1, arrivals outpace completions so a queue builds. Retry multiplier shows how much retries amplified base demand.',
    },
    {
      label: 'Recovery',
      value: p.trigger === 'none' ? 'no trigger' : rec === null ? 'not recovered (metastable)' : `+${rec.toFixed(0)} s after trigger`,
      tone: p.trigger === 'none' ? 'neutral' : rec === null ? 'bad' : loTone(rec, 10, 60),
      hint: 'Seconds after the fault ends until goodput returns to ≥ 95% of baseline for 10 consecutive seconds. “Not recovered (metastable)” means retries, a stale queue, or a cold cache kept the service collapsed after the trigger vanished.',
    },
    {
      label: 'Wasted work',
      value: `${fmtPct(r.wastedPct, 0)} of completions after the client left`,
      tone: loTone(r.wastedPct, 0.01, 0.2),
      hint: 'Share of completed requests that finished after the client’s T_c deadline expired—burning worker threads and downstream capacity on responses nobody will ever read.',
    },
    {
      label: 'Latency (ok responses)',
      value: `p50 ${fmtSec(r.p50)} · p99 ${fmtSec(r.p99)} · max queue ${fmtRate(r.qMax)}`,
      tone: loTone(r.p99, p.Tc / 2, p.Tc),
      hint: 'Measured over successful responses only (estimated via log buckets): fast 503 rejections are excluded so load shedding never makes latency look artificially fast while users are failing.',
    },
    {
      label: 'Error budget',
      value: `${r.alert} · 1 h burn ${r.burn[3600].toFixed(1)}× · ${fmtPct(r.budget30d, 1)} of 30-day budget`,
      tone: r.alert === 'No alert' ? 'ok' : r.alert.startsWith('Ticket') ? 'warn' : 'bad',
      hint: 'Burn rate = window error ratio ÷ allowed error budget (1 − SLO). 1× burns the 30-day budget in 30 days; 14.4× sustained over 1 h and 5 min burns 2% of the month in an hour and pages on-call.',
    },
    {
      label: 'CPU alert (80%) vs SLO',
      value: `CPU peak ${(r.cpuPeak * 100).toFixed(0)}% · ${r.cpuAlert ? 'fires' : 'silent'}`,
      tone: !r.cpuAlert && r.alert.startsWith('Page') ? 'warn' : 'neutral',
      hint: 'CPU = throughput × local CPU time ÷ cores. Threads blocked waiting on a slow dependency use almost zero CPU, so a classic 80% CPU alert stays silent while users experience a full outage.',
    },
    {
      label: 'Admission & dependency',
      value: `L ${p.admission === 'adaptive' ? s.L[i].toFixed(0) : p.admission === 'fixed' ? p.Lfixed : '∞'} · shed ${fmtPct(r.shedPct, 0)} · crit ok ${p.criticality ? fmtPct(r.critSuccess, 0) : 'n/a'} · dep ${fmtMs(s.Deff[i])} · breaker ${(['off', 'closed', 'open', 'half-open'] as const)[brkNow]} · hit ${(s.H[i] * 100).toFixed(0)}%`,
      tone: 'neutral',
      hint: 'Snapshot at the end of the trigger window: active concurrency cap L, fraction of offered traffic shed, critical-tier success rate, dependency latency, circuit breaker state, and cache hit ratio.',
    },
  ];
  return { nodes, edges, metrics, events: eventsOf(r) };
}

export function makeRunner(p: SimParams): (s: CanvasSimState) => Run {
  let lastQps = -1;
  let last: Run | null = null;
  return (s) => {
    if (last && s.qps === lastQps) return last;
    last = run(p, s.qps);
    lastQps = s.qps;
    return last;
  };
}

// ---------------------------------------------------------------------------
// Panel data

export interface LoadPoint {
  t: number;
  offered: number;
  thr: number;
  good: number;
  mu: number;
  q: number;
}
export function loadSeries(r: Run): LoadPoint[] {
  const out: LoadPoint[] = [];
  for (let i = 0; i < K.T_SIM; i++) {
    out.push({
      t: i + 1,
      offered: finite(r.s.offered[i]),
      thr: finite(r.s.thr[i]),
      good: finite(r.s.good[i]),
      mu: finite(r.s.mu[i]),
      q: finite(Math.min(r.s.q[i], 1e6)),
    });
  }
  return out;
}

export interface KneePoint {
  rho: number;
  pooled: number;
  single: number;
}
export function kneeSeries(r: Run): { pts: KneePoint[]; base: number; trig: number; trigCapped: boolean } {
  const p = r.p;
  const h = Math.max(r.h0, 1e-9);
  const lat = (rho: number, c: number) => {
    const wq = (h * Math.pow(rho, Math.sqrt(2 * (c + 1)) - 1)) / (c * (1 - rho));
    return Math.min(h + wq, 60);
  };
  const pts: KneePoint[] = [];
  for (let k = 0; k <= 50; k++) {
    const rho = Math.min(0.99, (k / 50) * 0.99);
    pts.push({ rho: Number(rho.toFixed(3)), pooled: finite(lat(rho, p.c) * 1000), single: finite(lat(rho, 1) * 1000) });
  }
  const base = (r.lam0 * h) / p.c;
  let mx = 0;
  for (let i = Math.round(K.T_TRIG); i < Math.min(K.T_SIM, Math.round(r.trigEnd)); i++) mx = Math.max(mx, (r.s.first[i] * r.s.hold[i]) / p.c);
  if (p.trigger === 'none') mx = base;
  return { pts, base: Math.min(base, 0.99), trig: Math.min(mx, 0.99), trigCapped: mx > 0.99 };
}

// ---------------------------------------------------------------------------
// Presets (§2.9)

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  incident: string;
  params: Partial<SimParams>;
  state: CanvasSimState;
}
const st = (qps: number): CanvasSimState => ({ qps, failedNodeIds: [], partitioned: false });

export const PRESETS: FailurePreset[] = [
  {
    id: 'blocked-threads',
    label: 'Blocked threads: slow dependency, no timeout',
    blurb: 'Dependency +2,000 ms for 30 s, unbounded FIFO, 3 retries, no timeout: not recovered, CPU idle. Try T_d 250 ms + CoDel + budget.',
    incident: 'Release It! Ch 4 blocked threads / SRE Ch 22.',
    params: { trigger: 'slowdown', slowMs: 2000, admission: 'unbounded', retries: 'three', Td: 30, breaker: false },
    state: st(2000),
  },
  {
    id: 'slack-flush',
    label: 'Slack 2-22-22: cache flush at peak',
    blurb: 'Cache H 0.8 → 0.2, unbounded FIFO, 3 retries, T_d 1 s: timed-out queries cannot refill the cache. Try Fixed limit L = 100.',
    incident: 'Slack, Feb 22 2022: a Consul rollout flushed memcached at peak; timed-out queries could not refill it.',
    params: { trigger: 'flush', flushTo: 0.2, admission: 'unbounded', retries: 'three', Td: 1, Cd: 1000 },
    state: st(2000),
  },
  {
    id: 'retry-storm',
    label: 'Retry storm after a 30 s surge',
    blurb: '×2 surge, unbounded FIFO, 3 retries, T_d 500 ms: offered stays near 4× after the surge ends. Try CoDel + budget.',
    incident: 'Interview trap: "autoscaling will absorb it"; Huang et al., retry-amplified metastability.',
    params: { trigger: 'surge', surgeX: 2, admission: 'unbounded', retries: 'three', Td: 0.5 },
    state: st(2000),
  },
  {
    id: 'breaker-never',
    label: 'Breaker that never trips',
    blurb: '+2,000 ms slowdown, adaptive limit, 10% budget, breaker on, no timeout: slow calls are not errors, so the breaker never opens and goodput collapses during the trigger. Set T_d 250 ms.',
    incident: 'Release It! Ch 5: a breaker needs a timeout; Uber Cinnamon floor.',
    params: { trigger: 'slowdown', slowMs: 2000, admission: 'adaptive', retries: 'budget', budgetPct: 10, Td: 30, breaker: true },
    state: st(2000),
  },
];
