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
// Notification Lab: closed-form model over one blast window (spec §2). No randomness.

export type Topology = 'shared' | 'lanes' | 'reserve';
export type Dedup = 'off' | 'uuid' | 'derived';
export type Retry = 'immediate' | 'backoff' | 'retryafter';

export interface SimParams {
  // primary
  audience: number;
  quota: number;
  topology: Topology;
  dedup: Dedup;
  // senders & quota
  enqueueRate: number;
  senders: number;
  sendMs: number;
  reservePct: number;
  // retries & at-least-once
  retry: Retry;
  maxAttempts: number;
  backoffMs: number;
  visibilityS: number;
  heartbeat: boolean;
  upstreamDupPct: number;
  upstreamGapS: number;
  dedupWindowS: number;
  crashPct: number;
  // freshness
  ttlOtpS: number;
  ttlMktS: number; // 0 = off
}

export const DEFAULT_PARAMS: SimParams = {
  audience: 1_000_000,
  quota: 10_000,
  topology: 'reserve',
  dedup: 'derived',
  enqueueRate: 100_000,
  senders: 800,
  sendMs: 50,
  reservePct: 20,
  retry: 'backoff',
  maxAttempts: 5,
  backoffMs: 500,
  visibilityS: 300,
  heartbeat: true,
  upstreamDupPct: 0.5,
  upstreamGapS: 60,
  dedupWindowS: 3600,
  crashPct: 0.1,
  ttlOtpS: 60,
  ttlMktS: 0,
};

export const QPS_CONTROL = { min: 50, max: 5_000, step: 50, initial: 500 };
export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

export const AUDIENCE_STEPS = [0, 100_000, 1_000_000, 4_000_000, 20_000_000, 100_000_000] as const;
export const QUOTA_STEPS = [1_000, 2_500, 10_000, 12_500, 50_000, 200_000] as const;
export const E_STEPS = [10_000, 100_000, 800_000, 2_000_000] as const;
export const M_STEPS = [50, 200, 800, 2_000, 8_000] as const;
export const SEND_STEPS = [20, 50, 80, 200] as const;
export const RESERVE_STEPS = [5, 10, 20, 40] as const;
export const ATTEMPT_STEPS = [3, 5, 8, 15] as const;
export const BACKOFF_STEPS = [100, 500, 1_000] as const;
export const VIS_STEPS = [10, 30, 60, 300] as const;
export const DUP_STEPS = [0, 0.5, 2, 10] as const;
export const GAP_STEPS = [5, 60, 900, 7_200] as const;
export const WINDOW_STEPS = [60, 600, 3_600, 86_400] as const;
export const CRASH_STEPS = [0, 0.1, 1] as const;
export const TTL_OTP_STEPS = [30, 60, 300] as const;
export const TTL_MKT_STEPS = [0, 900, 3_600, 21_600] as const;

/** Indicative constants (spec §2.5). */
export const K = {
  RA_S: 30,
  BACKOFF_CAP_S: 30,
  TIME_MAX_S: 604_800,
  COUNT_MAX: 1e10,
  EPS: 1e-9,
  ITER: 12,
  AMPLIF_MAX: 1000,
} as const;

// ---------------------------------------------------------------------------
// Helpers

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 10) return v.toFixed(0);
  return v === 0 ? '0' : v.toFixed(1);
}

export function fmtCount(n: number): string {
  const v = Math.max(0, finite(n, K.COUNT_MAX));
  if (v >= K.COUNT_MAX) return '>10B';
  return fmtRate(v);
}

export function fmtDur(s: number): string {
  const v = Math.max(0, finite(s, K.TIME_MAX_S));
  if (v >= K.TIME_MAX_S) return '>7 d (saturated)';
  if (v === 0) return '0 s';
  if (v < 1) return `${(v * 1000).toFixed(0)} ms`;
  if (v < 60) return `${v.toFixed(v < 10 ? 2 : 0)} s`;
  if (v < 3600) return `${(v / 60).toFixed(1)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}

/** Fraction → percent string; tiny values keep two decimals so 0.05% doesn't read as 0%. */
export function fmtPct(f: number): string {
  const v = clamp(finite(f), 0, 1) * 100;
  if (v === 0) return '0%';
  if (v < 0.01) return '<0.01%';
  if (v < 1) return `${v.toFixed(2)}%`;
  if (v < 10) return `${v.toFixed(1)}%`;
  return `${v.toFixed(0)}%`;
}

export const policyLabel = (r: Retry) => (r === 'immediate' ? 'immediate' : r === 'backoff' ? 'exp backoff' : 'Retry-After');
export const dedupLabel = (d: Dedup) => (d === 'off' ? 'off' : d === 'uuid' ? 'per-enqueue UUID' : 'derived from event');
export const fmtWindow = (s: number) => (s >= 86_400 ? `${s / 86_400} d` : s >= 3600 ? `${s / 3600} h` : `${s / 60} min`);

const tone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// Model

export interface Model {
  params: SimParams;
  lambdaO: number;
  failed: boolean;
  Qe: number;
  S: number;
  tE: number;
  // topology outcome
  pO: number;
  pM: number;
  Am: number;
  attempts: number;
  accepted: number;
  otpAccepted: number;
  Gm: number; // campaign accepted msgs/s
  G: number; // shared: total accepted
  rejRate: number;
  amplif: number;
  amplifClamped: boolean;
  // blast
  tBlast: number;
  tBlastSaturated: boolean;
  staleDrop: number;
  // OTP
  bPeak: number;
  wPk: number;
  qExp: number;
  rExp: number;
  otpExp: number;
  otpExpCount: number;
  k99: number; // attempts for 99% OTP success; Infinity never leaves this object
  otpFailed: boolean;
  otpP99: number;
  baseLatency: number;
  mktBacklogPeak: number;
  // duplicates
  dupUp: number;
  dupAck: number;
  dupFloor: number;
  leaseRun: boolean;
  dupVis: number;
  forkMax: number;
  dupRate: number;
  dupCount: number;
  procN: number;
  failN: number; // fail(p) for the OTP / shared probability
  reserveShort: boolean;
  events: string[];
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const lam = Math.max(0, s.qps);
  const failed = s.failedNodeIds.includes('provider');
  const Qe = failed ? 0 : p.quota;
  const N = p.audience;
  const n = p.maxAttempts;
  const sendS = p.sendMs / 1000;
  const S = (p.senders * 1000) / p.sendMs;
  const EPS = K.EPS;

  const d = (i: number) =>
    p.retry === 'immediate'
      ? 0
      : p.retry === 'backoff'
        ? Math.min((p.backoffMs / 1000) * 2 ** (i - 1), K.BACKOFF_CAP_S)
        : K.RA_S;
  const proc = (k: number) => {
    let t = k * sendS;
    for (let i = 1; i < k; i++) t += d(i);
    return t;
  };
  const fits = (T: number) => {
    let best = 0;
    for (let k = 1; k <= n; k++) if (proc(k) <= T) best = k;
    return best;
  };
  const k99 = (pr: number) => (pr >= 1 ? 1 : pr <= 0 ? Infinity : Math.ceil(Math.log(0.01) / Math.log(1 - pr)));
  const fail = (pr: number) => (pr >= 1 ? 0 : (1 - pr) ** n);
  const tE = N > 0 ? N / p.enqueueRate : 0;

  // Step 1: acceptance probability and goodput per topology
  let pO = 1;
  let pM = 1;
  let Am = 0;
  let attempts = 0;
  let accepted = 0;
  let otpAccepted = 0;
  let Gm = 0;
  let G = 0;
  let reserveShort = false;
  if (p.topology === 'shared') {
    const A = N > 0 ? S : lam;
    const pr = A > 0 ? Math.min(1, Qe / A) : 1;
    G = Math.min(S, Qe);
    pO = pM = pr;
    Am = N > 0 ? S : 0;
    attempts = A;
    accepted = pr * A;
    otpAccepted = Math.min(lam, accepted);
    Gm = N > 0 ? Math.max(G - lam, 0) : 0;
  } else if (p.topology === 'lanes') {
    Am = N > 0 ? S : 0;
    let pr = 1;
    let Ao = lam;
    for (let it = 0; it < K.ITER; it++) {
      Ao = (lam * (1 - (1 - pr) ** n)) / Math.max(pr, EPS);
      pr = Math.min(1, Qe / Math.max(Am + Ao, EPS));
    }
    pO = pM = pr;
    otpAccepted = lam * (1 - fail(pr));
    Gm = Math.min(pr * Am, Math.max(Qe - otpAccepted, 0));
    attempts = Am + (pr > EPS ? (lam * (1 - (1 - pr) ** n)) / pr : lam);
    accepted = otpAccepted + Gm;
  } else {
    otpAccepted = Math.min(lam, Qe);
    pO = lam > 0 ? otpAccepted / lam : 1;
    Gm = N > 0 ? Math.min(S, Qe * (1 - p.reservePct / 100), Math.max(Qe - otpAccepted, 0)) : 0;
    pM = 1;
    Am = Gm;
    attempts = lam + Gm;
    accepted = otpAccepted + Gm;
    reserveShort = lam > Qe * (p.reservePct / 100);
  }
  const rejRate = attempts > EPS ? clamp(1 - accepted / attempts, 0, 1) : 0;
  const amplifRaw = 1 / Math.max(pM, 1 / K.AMPLIF_MAX);
  const amplifClamped = amplifRaw >= K.AMPLIF_MAX;
  const amplif = Math.min(amplifRaw, K.AMPLIF_MAX);

  // Step 2: blast duration and staleness
  let tBlastRaw = 0;
  if (N > 0) {
    if (p.topology === 'shared') tBlastRaw = G - lam > EPS ? Math.max(tE, N / (G - lam)) : K.TIME_MAX_S;
    else tBlastRaw = Gm > EPS ? Math.max(tE, N / Gm) : K.TIME_MAX_S;
  }
  const tBlast = Math.min(tBlastRaw, K.TIME_MAX_S);
  const tBlastSaturated = N > 0 && tBlast >= K.TIME_MAX_S;
  const staleDrop = p.ttlMktS > 0 && tBlast > p.ttlMktS ? 1 - p.ttlMktS / tBlast : 0;

  // Step 3: OTP latency and expiry
  let bPeak = 0;
  let wPk = 0;
  let qExp = 0;
  if (p.topology === 'shared') {
    bPeak = N > 0 ? Math.max(0, (p.enqueueRate + lam - G) * tE) : 0;
    wPk = G > EPS ? Math.min(bPeak / G, K.TIME_MAX_S) : K.TIME_MAX_S;
    qExp = wPk > p.ttlOtpS ? 1 - p.ttlOtpS / wPk : 0;
  }
  const rExp = pO >= 1 ? 0 : (1 - pO) ** fits(p.ttlOtpS);
  const otpExp = clamp(1 - (1 - qExp) * (1 - rExp), 0, 1);
  const kk = k99(pO);
  const otpFailed = kk > n;
  const baseLatency = proc(otpFailed ? n : kk);
  const otpP99 = Math.min(wPk + baseLatency, K.TIME_MAX_S);
  const otpExpCount = Math.min(lam * Math.max(tBlast, 60) * otpExp, K.COUNT_MAX);
  const mktBacklogPeak =
    p.topology === 'shared' ? bPeak : N > 0 ? Math.max(0, (p.enqueueRate - Gm) * tE) : 0;

  // Step 4: duplicates (send-time dedup, mark after send)
  const u = p.upstreamDupPct / 100;
  const c = p.crashPct / 100;
  const dupUp = u * (p.dedup === 'derived' && p.upstreamGapS <= p.dedupWindowS ? 0 : 1);
  const dupAck = (c / 2) * (p.dedup === 'off' || p.visibilityS > p.dedupWindowS ? 1 : 0);
  const dupFloor = c / 2;
  const procN = proc(n);
  const leaseRun = !p.heartbeat && procN > p.visibilityS;
  const dupVis = leaseRun ? (1 - pM) ** Math.max(fits(p.visibilityS), 1) : 0;
  const forkMax = leaseRun ? Math.min(Math.floor(procN / p.visibilityS), 10) : 0;
  const dupRate = Math.min(dupUp + dupAck + dupFloor + dupVis, 1);
  const dupCount = Math.min(N * dupRate, K.COUNT_MAX);

  const m: Model = {
    params: p, lambdaO: lam, failed, Qe, S, tE, pO, pM, Am, attempts, accepted, otpAccepted, Gm, G, rejRate, amplif,
    amplifClamped, tBlast, tBlastSaturated, staleDrop, bPeak, wPk, qExp, rExp, otpExp, otpExpCount, k99: finite(kk, 0),
    otpFailed, otpP99, baseLatency, mktBacklogPeak, dupUp, dupAck, dupFloor, leaseRun, dupVis, forkMax, dupRate,
    dupCount, procN, failN: fail(pO), reserveShort, events: [],
  };
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const N = p.audience;
  const shared = p.topology === 'shared';

  if (m.failed) {
    ev.push(
      'Provider unavailable: every lane accumulates. Fail OTP over to SMS or a second provider; pause campaigns rather than retrying them.',
    );
  }
  if (shared && m.wPk > 0) {
    ev.push(
      `Shared FIFO: an OTP enqueued at t = ${fmtDur(m.tE)} waits behind ${fmtCount(m.bPeak)} campaign messages; at ${fmtRate(m.G)}/s accepted that is ${fmtDur(m.wPk)}. Priority must be a separate lane, not a field on the message.`,
    );
  }
  if (m.qExp > 0) {
    ev.push(
      `${fmtPct(m.otpExp)} of OTPs arriving during the blast expire before delivery (TTL ${p.ttlOtpS} s). Users retry login and add more OTPs to the same queue.`,
    );
  }
  if (p.topology === 'lanes' && m.pO < 1 && !m.failed) {
    ev.push(
      `Lanes isolate the queues but not the quota: campaign senders attempt ${fmtRate(m.Am)}/s against ${fmtRate(p.quota)}/s, so ${fmtPct(m.rejRate)} of all calls, OTPs included, get 429. Reserve quota for OTP with a token bucket or use a separate provider project.`,
    );
  }
  if (p.retry === 'immediate' && m.pO < 1 && !m.failed) {
    ev.push(
      `Immediate retries: ${m.amplifClamped ? '>1000' : m.amplif.toFixed(1)}× attempts per delivered message, and ${p.maxAttempts} attempts are spent in ${fmtDur(m.procN)}, so ${fmtPct(m.failN)} of OTPs exhaust retries.`,
    );
  }
  if (p.topology === 'reserve' && !m.failed && m.reserveShort) {
    ev.push(
      `OTP rate exceeds the reserve (${p.reservePct}% of Q): OTP still goes first but the campaign slows to ${fmtRate(m.Gm)}/s.`,
    );
  }
  if (p.topology === 'reserve' && !m.failed && m.Gm <= K.EPS && N > 0) {
    ev.push('OTP traffic uses the whole quota: the blast never finishes. Raise the quota before the event or move OTP to SMS.');
  }
  if (m.tBlast > 600 && !m.failed) {
    ev.push(
      `Broadcast takes ${m.tBlastSaturated ? '>7 d (never finishes)' : fmtDur(m.tBlast)} at ${fmtRate(shared ? m.Gm : m.Gm)}/s: the quota, not the workers, sets the duration. Stagger by segment or time zone, collapse per device, or request quota ahead of time.`,
    );
  }
  if (m.staleDrop > 0) {
    ev.push(
      `${fmtPct(m.staleDrop)} of the audience would receive this after ${fmtDur(p.ttlMktS)}; dropped instead (staleness filter).`,
    );
  }
  if (p.dedup === 'uuid' && p.upstreamDupPct > 0) {
    ev.push(
      `Per-enqueue UUID: a re-triggered campaign gets new IDs, so ${p.upstreamDupPct}% of users get it twice. Derive the key from (user, campaign, channel).`,
    );
  }
  if (p.dedup === 'derived' && p.upstreamGapS > p.dedupWindowS) {
    ev.push(
      `Dedup window ${fmtWindow(p.dedupWindowS)} is shorter than the re-trigger gap ${fmtDur(p.upstreamGapS)}: the key has expired when the duplicate arrives.`,
    );
  }
  if (m.leaseRun) {
    ev.push(
      `Retry chain (${fmtDur(m.procN)}) outlives the visibility timeout (${p.visibilityS} s): ${fmtPct(m.dupVis)} of messages get a concurrent copy (up to ${m.forkMax}) that passes the dedup check because the first has not marked yet. Extend the lease with heartbeats.`,
    );
  }
  if (p.crashPct > 0) {
    ev.push(
      `Floor: ${fmtPct(m.dupFloor)} duplicates from crashes after the provider accepted but before the dedup mark. No key can fix this: the provider and your store cannot commit atomically.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring (spec §2.1–2.2)

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const shared = p.topology === 'shared';
  return [
    { id: 'otp-svc', label: 'Auth service (OTP)', kind: 'client', x: 6, y: 25, sublabel: `${fmtRate(m.lambdaO)} OTP/s · TTL ${p.ttlOtpS} s`, failable: false },
    {
      id: 'campaign',
      label: 'Campaign scheduler',
      kind: 'client',
      x: 6,
      y: 72,
      sublabel: `${fmtCount(p.audience)} users · enqueued at ${fmtRate(p.enqueueRate)}/s`,
      failable: false,
    },
    {
      id: 'notify-api',
      label: 'Notification API',
      kind: 'service',
      x: 26,
      y: 48,
      sublabel: `prefs · quiet hours · key: ${p.dedup}`,
      failable: false,
    },
    { id: 'dedup', label: 'Dedup store', kind: 'cache', x: 26, y: 88, sublabel: `window ${fmtWindow(p.dedupWindowS)} · mark after send`, failable: false },
    {
      id: 'q-otp',
      label: 'OTP lane',
      kind: 'queue',
      x: 47,
      y: 25,
      sublabel: shared ? 'merged into shared FIFO' : '0 queued',
      failable: false,
    },
    {
      id: 'q-mkt',
      label: shared ? 'Shared FIFO' : 'Campaign lane',
      kind: 'queue',
      x: 47,
      y: 72,
      sublabel: `${fmtCount(m.mktBacklogPeak)} peak`,
      failable: false,
    },
    {
      id: 'senders',
      label: 'Send workers',
      kind: 'service',
      x: 67,
      y: 48,
      sublabel: `${fmtRate(p.senders)} in flight · ${fmtRate(m.S)}/s attempts`,
      failable: false,
    },
    {
      id: 'limiter',
      label: 'Provider token bucket',
      kind: 'service',
      x: 67,
      y: 88,
      sublabel: p.topology === 'reserve' ? `reserve ${p.reservePct}% for OTP` : 'off',
      failable: false,
    },
    {
      id: 'provider',
      label: 'APNs / FCM',
      kind: 'external',
      x: 90,
      y: 35,
      sublabel: `quota ${fmtRate(p.quota)}/s · 429 ${fmtPct(m.rejRate)}`,
      failable: true,
    },
    { id: 'funnel', label: 'Delivery events', kind: 'storage', x: 90, y: 78, sublabel: 'sent / delivered / opened', failable: false },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-oa', from: 'otp-svc', to: 'notify-api' },
    { id: 'e-ca', from: 'campaign', to: 'notify-api' },
    { id: 'e-ad', from: 'notify-api', to: 'dedup' },
    { id: 'e-aqo', from: 'notify-api', to: 'q-otp', async: true },
    { id: 'e-aqm', from: 'notify-api', to: 'q-mkt', async: true },
    { id: 'e-qos', from: 'q-otp', to: 'senders' },
    { id: 'e-qms', from: 'q-mkt', to: 'senders' },
    { id: 'e-sl', from: 'senders', to: 'limiter' },
    { id: 'e-sp', from: 'senders', to: 'provider' },
    { id: 'e-pf', from: 'provider', to: 'funnel', async: true },
  ];
}

export const otpTone = (m: Model): MetricTone =>
  m.otpFailed ? 'bad' : m.otpP99 < 5 ? 'ok' : m.otpP99 < m.params.ttlOtpS ? 'warn' : 'bad';

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const N = p.audience;
  const shared = p.topology === 'shared';
  const reserve = p.topology === 'reserve';
  const blastLabel = N === 0 ? 'no blast' : m.tBlastSaturated ? '>7 d (never finishes)' : fmtDur(m.tBlast);

  const rejH: NodeHealth = m.rejRate < 0.01 ? 'healthy' : m.rejRate < 0.2 ? 'degraded' : 'critical';
  const otpH: NodeHealth = m.otpExp < 0.001 ? 'healthy' : m.otpExp < 0.01 ? 'degraded' : 'critical';
  const dupBad = p.dedup !== 'derived' || p.upstreamGapS > p.dedupWindowS;

  const nodes: Record<string, Partial<NodeStatus>> = {
    'otp-svc': { health: otpH, note: m.otpExp >= 0.001 ? `${fmtPct(m.otpExp)} expire / fail` : undefined },
    campaign: { health: m.staleDrop > 0 ? 'degraded' : 'healthy', note: m.staleDrop > 0 ? `${fmtPct(m.staleDrop)} dropped as stale` : undefined },
    'notify-api': { health: p.dedup === 'uuid' && p.upstreamDupPct > 0 ? 'degraded' : 'healthy' },
    dedup: { health: dupBad ? 'degraded' : 'healthy', note: dupBad ? 'duplicates get through' : undefined },
    'q-otp': { health: m.failed ? 'critical' : 'healthy' },
    'q-mkt': {
      health: m.tBlast > 3600 || m.failed ? 'critical' : m.tBlast > 600 ? 'degraded' : 'healthy',
      note: shared && m.wPk > 0 ? `OTPs wait ${fmtDur(m.wPk)} behind it` : undefined,
    },
    senders: {
      health: m.amplif > 3 ? 'critical' : m.amplif > 1.2 ? 'degraded' : 'healthy',
      note: m.amplif > 1.05 ? `${m.amplifClamped ? '>1000' : m.amplif.toFixed(1)}× attempts / delivery` : undefined,
    },
    limiter: { health: 'healthy', note: reserve && m.reserveShort ? 'OTP exceeds reserve' : undefined },
    provider: {
      health: rejH,
      utilization: finite(p.quota > 0 ? m.accepted / p.quota : 0),
      note: m.rejRate >= 0.01 ? `rejecting ${fmtPct(m.rejRate)} with 429` : undefined,
    },
    funnel: { health: 'healthy' },
  };

  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-oa': { state: 'active', label: `${fmtRate(m.lambdaO)}/s` },
    'e-ca': N > 0 ? { state: 'active', label: `${fmtRate(p.enqueueRate)}/s for ${fmtDur(m.tE)}` } : { state: 'idle' },
    'e-ad': p.dedup === 'off' ? { state: 'idle', label: 'no check' } : { state: 'active', label: 'check key' },
    'e-aqo': shared ? { state: 'idle' } : { state: 'active', label: 'OTP' },
    'e-aqm': { state: N > 0 || shared ? 'active' : 'idle', label: shared ? 'everything' : 'campaign' },
    'e-qos': shared ? { state: 'idle' } : { state: 'active', label: 'wait 0 s' },
    'e-qms': N > 0 || shared ? { state: 'active', label: `${fmtRate(m.Gm)}/s` } : { state: 'idle' },
    'e-sl': reserve ? { state: 'active', label: 'tokens' } : { state: 'idle' },
    'e-sp': { state: 'active', label: `${fmtRate(m.attempts)}/s attempts · ${fmtRate(m.accepted)}/s accepted` },
    'e-pf': { state: 'active', label: 'webhooks (at-least-once)' },
  };
  if (shared) edges['e-qos'] = { state: 'idle', label: `wait ${fmtDur(m.wPk)}` };

  const otpValue = m.otpFailed ? `failed (>${p.maxAttempts} attempts)` : fmtDur(m.otpP99);
  const dupTone: MetricTone = m.dupRate <= m.dupFloor + 1e-12 ? 'ok' : m.dupRate < 0.01 ? 'warn' : 'bad';
  const metrics: CanvasMetric[] = [
    {
      label: 'OTP p99',
      value: otpValue,
      tone: otpTone(m),
      hint: 'Worst-case OTP wait in a shared queue (right as enqueue finishes) plus the send and retry time needed for 99% of OTPs to succeed (k99 attempts including backoff delays).',
    },
    {
      label: 'OTPs expired / failed',
      value: `${fmtPct(m.otpExp)} · ${fmtCount(m.otpExpCount)} during blast`,
      tone: tone(m.otpExp, 0.001, 0.01),
      hint: 'Share and count of login codes that miss their TTL deadline during the blast window (at least 60 s): combines codes stuck waiting too long in a shared queue with codes whose 429 retry chain outlasts the TTL: 1 − (1 − queue expiry) × (1 − retry expiry).',
    },
    {
      label: 'Blast duration',
      value: N === 0 ? 'no blast' : `${blastLabel} · last user at +${blastLabel}`,
      tone: N === 0 ? 'neutral' : m.tBlast < 600 ? 'ok' : m.tBlast < 3600 ? 'warn' : 'bad',
      hint: 'How long the full N-user broadcast takes at the provider’s remaining campaign throughput: N ÷ campaign accepted rate (or N ÷ (G − λo) on a shared queue), floored at the enqueue time. Also shows how late the last user receives the push.',
    },
    {
      label: 'Provider 429 rate',
      value: `${fmtPct(m.rejRate)} · ${m.amplifClamped ? '>1000' : m.amplif.toFixed(1)}× attempts per delivery`,
      tone: tone(m.rejRate, 0.01, 0.2),
      hint: 'Fraction of provider calls rejected with HTTP 429 (1 − accepted ÷ attempts). Because rejected calls must be retried, each accepted message costs 1 ÷ p total attempts on average.',
    },
    {
      label: 'Queue ahead of OTP',
      value: shared ? `${fmtCount(m.bPeak)} msgs · ${fmtDur(m.wPk)}` : '0 (own lane)',
      tone: !shared ? 'ok' : m.wPk >= p.ttlOtpS ? 'bad' : m.bPeak > 0 ? 'warn' : 'ok',
      hint: 'Peak campaign messages stacked in front of a newly arriving OTP on a shared FIFO queue, and the resulting head-of-line wait (B_peak ÷ provider goodput G). Drops to 0 when OTPs get their own lane.',
    },
    {
      label: 'Duplicate sends / blast',
      value: `${fmtCount(m.dupCount)} (${fmtPct(m.dupRate)}) · floor ${fmtPct(m.dupFloor)}`,
      tone: dupTone,
      hint: 'Total duplicate deliveries per blast from four sources: upstream caller re-triggers, crash redeliveries before the dedup mark, concurrent worker copies when retries outlive the visibility timeout, plus the irreducible floor (worker crashes right after provider accept).',
    },
    {
      label: 'Dropped as stale',
      value: p.ttlMktS > 0 ? fmtCount(m.staleDrop * N) : 'off',
      tone: m.staleDrop > 0 ? 'warn' : 'neutral',
      hint: 'Promotional messages intentionally discarded because they would arrive after the campaign staleness TTL: N × (1 − staleness TTL ÷ blast duration). Dropping late promos is a feature, not an error.',
    },
    {
      label: 'Provider goodput',
      value: `${fmtRate(m.accepted)}/s of ${fmtRate(p.quota)}/s`,
      tone: m.failed ? 'bad' : 'ok',
      hint: 'Useful messages actually accepted by APNs/FCM per second (OTP + campaign combined) compared against the hard provider quota Q. Rejected 429 retries do not count toward goodput.',
    },
  ];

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
// §2.7 Chart data

export interface LatencyPoint {
  t: number;
  ms: number; // seconds, clamped; name kept short for Recharts
  over: boolean;
}

export function latencySeries(m: Model): { points: LatencyPoint[]; cap: number; horizon: number } {
  const p = m.params;
  const cap = 2 * p.ttlOtpS;
  const horizon = Math.max(m.tBlast, 60);
  const pts: LatencyPoint[] = [];
  for (let i = 0; i < 60; i++) {
    const t = (i * horizon) / 59;
    let wait = 0;
    if (p.topology === 'shared' && m.wPk > 0) {
      if (t <= m.tE) wait = m.tE > 0 ? (m.wPk * t) / m.tE : m.wPk;
      else if (t < m.tBlast) wait = (m.wPk * (m.tBlast - t)) / Math.max(m.tBlast - m.tE, K.EPS);
    }
    const v = wait + m.baseLatency;
    pts.push({ t, ms: Math.min(finite(v, cap), cap), over: v > cap });
  }
  return { points: pts, cap, horizon };
}

export interface QuotaBar {
  topology: string;
  otp: number;
  campaign: number;
  rejected: number;
  unused: number;
}

const TOPOLOGY_NAME: Record<Topology, string> = {
  shared: 'Shared FIFO',
  lanes: 'Priority lanes',
  reserve: 'Lanes + reservation',
};

export function quotaSplit(p: SimParams, s: CanvasSimState): QuotaBar[] {
  return (['shared', 'lanes', 'reserve'] as const).map((topology) => {
    const m = compute({ ...p, topology }, s);
    const rejected = Math.max(m.attempts - m.accepted, 0);
    return {
      topology: TOPOLOGY_NAME[topology],
      otp: finite(m.otpAccepted),
      campaign: finite(Math.max(m.accepted - m.otpAccepted, 0)),
      rejected: finite(rejected),
      unused: finite(Math.max(m.Qe - m.accepted, 0)),
    };
  });
}

// ---------------------------------------------------------------------------
// §2.9 Failure presets

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  incident: string;
  params: Partial<SimParams>;
  state: CanvasSimState;
}

export const PRESETS: FailurePreset[] = [
  {
    id: 'super-bowl',
    label: 'Super Bowl blast, one queue',
    blurb: '4M pushes into one FIFO at a 10k/s quota: OTPs wait ~395 s. Switch to Priority lanes, then to reservation.',
    incident: 'Duolingo 2024: 4M pushes in ~5 s, about 80× their normal per-second limit.',
    params: { audience: 4_000_000, enqueueRate: 800_000, quota: 10_000, topology: 'shared', senders: 800, sendMs: 50 },
    state: { qps: 500, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'lanes-shared-quota',
    label: 'Lanes, shared quota',
    blurb: 'Immediate retries on separate lanes: ~76% of calls get 429. Reservation fixes it without touching the queue.',
    incident: 'Interview trap: “we added a priority queue, why are OTPs still failing?”',
    params: { audience: 4_000_000, topology: 'lanes', retry: 'immediate', maxAttempts: 5, quota: 10_000, senders: 2_000, sendMs: 50 },
    state: { qps: 500, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'lease-overrun',
    label: 'Retry chain outlives the lease',
    blurb: 'Retry-After × 8 attempts vs a 30 s visibility timeout, no heartbeat, UUID dedup: ~41% get a concurrent copy.',
    incident: 'AWS “fork-bomb”: a consumer slower than the visibility timeout gets parallel redelivery.',
    params: {
      audience: 4_000_000,
      topology: 'lanes',
      retry: 'retryafter',
      maxAttempts: 8,
      visibilityS: 30,
      heartbeat: false,
      dedup: 'uuid',
      senders: 800,
    },
    state: { qps: 500, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'quiet-hours',
    label: '08:00 quiet-hours release',
    blurb: '20M held overnight and released at once: the last user gets the 08:00 digest at 08:42. Set staleness to 15 min.',
    incident: '“Hold until 08:00 local” without spreading the release or a staleness TTL.',
    params: { audience: 20_000_000, enqueueRate: 2_000_000, quota: 10_000, topology: 'reserve', reservePct: 20, ttlMktS: 0 },
    state: { qps: 500, failedNodeIds: [], partitioned: false },
  },
];
