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
// Gateway Fleet Lab: 1-second time-step reconnect loop + closed-form presence and rebalance (spec §2). No randomness.

export type EventKind = 'none' | 'hard' | 'drain' | 'zone' | 'scale';
export type Policy = 'immediate' | 'fixed' | 'jitter';
export type PresenceMode = 'broadcast' | 'visible' | 'off';
export type LbAlgo = 'rr' | 'least';
export type MaxLife = 'none' | '30m' | '2h';

export interface SimParams {
  event: EventKind;
  policy: Policy;
  presence: PresenceMode;
  channelN: number;
  // fleet & lb
  G: number;
  Kmax: number;
  H: number;
  lb: LbAlgo;
  batchPct: number;
  drainS: number;
  maxLife: MaxLife;
  // connect path
  authCap: number;
  bootCap: number;
  resume: boolean;
  jitterS: number;
  // presence & messages
  statusPerHour: number;
  phi: number;
  V: number;
  T: number;
  graceS: number;
  presenceCap: number;
  msgsPerMin: number;
}

export const DEFAULT_PARAMS: SimParams = {
  event: 'none',
  policy: 'jitter',
  presence: 'visible',
  channelN: 1_000,
  G: 40,
  Kmax: 100_000,
  H: 2_000,
  lb: 'rr',
  batchPct: 25,
  drainS: 60,
  maxLife: 'none',
  authCap: 20_000,
  bootCap: 10_000,
  resume: true,
  jitterS: 10,
  statusPerHour: 6,
  phi: 0.3,
  V: 50,
  T: 1_000,
  graceS: 30,
  presenceCap: 2_000_000,
  msgsPerMin: 2,
};

export const C_STEPS = [100_000, 500_000, 1_000_000, 2_000_000, 3_000_000, 5_000_000, 10_000_000, 20_000_000] as const;
export const QPS_CONTROL = { min: 100_000, max: 20_000_000, step: 100_000, initial: 2_000_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 2_000_000, failedNodeIds: [], partitioned: false };

export const N_STEPS = [2, 10, 100, 1_000, 10_000, 50_000, 100_000] as const;
export const G_STEPS = [10, 20, 40, 80, 160] as const;
export const KMAX_STEPS = [25_000, 50_000, 100_000, 250_000, 500_000] as const;
export const H_STEPS = [500, 1_000, 2_000, 5_000, 10_000] as const;
export const BATCH_STEPS = [5, 10, 25, 50] as const;
export const DRAIN_STEPS = [10, 30, 60, 120, 300] as const;
export const AUTH_STEPS = [5_000, 10_000, 20_000, 50_000, 100_000] as const;
export const BOOT_STEPS = [2_000, 5_000, 10_000, 30_000, 100_000] as const;
export const JITTER_STEPS = [2, 5, 10, 30, 60] as const;
export const STATUS_STEPS = [1, 6, 20, 60] as const;
export const PHI_STEPS = [0.1, 0.3, 0.6, 1.0] as const;
export const V_STEPS = [20, 50, 200] as const;
export const T_STEPS = [100, 1_000, 10_000] as const;
export const GRACE_STEPS = [0, 10, 30, 60] as const;
export const PCAP_STEPS = [500_000, 2_000_000, 10_000_000, 50_000_000] as const;
export const MSG_STEPS = [0.5, 2, 10] as const;

/** Indicative constants (spec §2.5). */
export const K = {
  T_MAX: 900,
  KAPPA: 0.5,
  U_MIN: 0.05,
  RESUME_COST: 0.05,
  RESUME_MISS: 0.05,
  FIXED_DELAY: 2,
  BACKOFF_CAP: 30,
  SESSION_LIFE: 28_800,
  WAVE_GAP: 90,
  RATE_MAX: 1e12,
  EPS: 1e-9,
} as const;

// ---------------------------------------------------------------------------
// Helpers

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e12) return '>1T (saturated)';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 10) return v.toFixed(0);
  return v === 0 ? '0' : v.toFixed(1);
}

export function fmtDur(s: number): string {
  const v = Math.max(0, finite(s));
  if (v === 0) return '0 s';
  if (v < 1) return `${(v * 1000).toFixed(0)} ms`;
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} s`;
  if (v < 3600) return `${(v / 60).toFixed(1)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}

export function fmtPct(f: number): string {
  const v = Math.max(0, finite(f)) * 100;
  if (v === 0) return '0%';
  if (v < 1) return `${v.toFixed(1)}%`;
  if (v >= 1000) return '>1000%';
  return `${v.toFixed(0)}%`;
}

export const fmtRatio = (x: number) => (x >= 1000 ? '>1000' : x >= 10 ? x.toFixed(0) : x.toFixed(2));

const tone3 = (v: number, ok: number, warn: number): MetricTone => (v <= ok ? 'ok' : v <= warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// Model

export type Stage = 'handshake' | 'auth' | 'bootstrap';

export interface Model {
  params: SimParams;
  C: number;
  killedPods: number;
  killedGroups: string[];
  // fleet
  Glive: number;
  connsPerGw: number;
  overflow: number;
  gwUtil: number;
  freshPods: number;
  // schedule
  waves: number;
  Dw: number;
  Dtotal: number;
  // admission
  targets: number;
  Hcap: number;
  costPer: number;
  bootEff: number;
  Aeff: number;
  stage: Stage;
  // loop outputs
  offered: Float64Array;
  served: Float64Array;
  connectedAt: Float64Array;
  Trec: number | null;
  peakOffered: number;
  peakRho: number;
  uPeak: number;
  rhoEnd: number;
  wasted: number;
  metastable: boolean;
  fullBoots: number;
  resumes: number;
  servedReal: number;
  replayMsgs: number;
  meanOutage: number;
  drainRate: number;
  // scale-out
  Tbal: number;
  oldUtil1h: number;
  Lsock: number;
  hotNewRate: number;
  targetPerPod: number;
  // presence
  nL: number;
  M: number;
  f: number;
  steady: number;
  stormEvents: number;
  stormRate: number;
  fracGrace: number;
  DinChannel: number;
  presenceUtil: number;
  nSquared: number;
  msgRate: number;
  events: string[];
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const C = Math.max(0, s.qps);
  const EPS = K.EPS;
  const killedGroups = ['gw-a', 'gw-b', 'gw-new'].filter((id) => s.failedNodeIds.includes(id));
  const killedPods = killedGroups.length;

  // Step 1: fleet state
  const zonePods = p.event === 'zone' ? Math.round(p.G / 3) : 0;
  const Glive = Math.max(p.G - killedPods - zonePods, 0);
  const connsPerGw = Glive > 0 ? C / Glive : C;
  const overflow = Math.max(C - Glive * p.Kmax, 0);
  const gwUtil = Math.min(connsPerGw / p.Kmax, 10);
  const b = p.batchPct / 100;
  const freshPods = p.event === 'hard' || p.event === 'drain' ? Math.max(1, Math.round(b * p.G)) : p.event === 'scale' ? Math.round(0.5 * p.G) : 0;

  // Step 4: admission capacity
  const targets =
    p.lb === 'least' && (p.event === 'hard' || p.event === 'drain')
      ? Math.max(1, Math.round(b * p.G))
      : p.lb === 'least' && p.event === 'scale'
        ? Math.round(0.5 * p.G)
        : Glive;
  const Hcap = Math.min(targets, Glive) * p.H;
  const costPer = p.resume ? (1 - K.RESUME_MISS) * K.RESUME_COST + K.RESUME_MISS : 1;
  const bootEff = p.bootCap / costPer;
  const Aeff = Glive > 0 ? Math.min(Hcap, p.authCap, bootEff) : 0;
  const stage: Stage = Hcap <= p.authCap && Hcap <= bootEff ? 'handshake' : p.authCap <= bootEff ? 'auth' : 'bootstrap';

  // Step 2/3: arrival schedule
  const SIZE = K.T_MAX + 200;
  const pending = new Float64Array(SIZE);
  const discAt = new Float64Array(SIZE);
  const Jslots = Math.max(1, Math.round(p.jitterS));
  const add = (t: number, x: number) => {
    const i = Math.min(Math.max(Math.round(t), 0), SIZE - 1);
    pending[i] += x;
  };
  const arrive = (t0: number, D: number) => {
    discAt[Math.min(t0, SIZE - 1)] += D;
    if (p.policy === 'immediate') add(t0, D);
    else if (p.policy === 'fixed') add(t0 + K.FIXED_DELAY, D);
    else for (let i = 0; i < Jslots; i++) add(t0 + i, D / Jslots);
  };
  let Dtotal = 0;
  let waves = 0;
  let Dw = 0;
  const Td = Math.max(1, p.drainS);
  if (killedPods > 0) {
    const D = (killedPods * C) / Math.max(p.G, 1);
    arrive(0, D);
    Dtotal += D;
  }
  if (p.event === 'zone') {
    arrive(0, C / 3);
    Dtotal += C / 3;
  }
  if (p.event === 'hard' || p.event === 'drain') {
    waves = Math.ceil(1 / b);
    Dw = C * b;
    for (let k = 0; k < waves; k++) {
      const start = k * K.WAVE_GAP;
      if (start > K.T_MAX) break;
      if (p.event === 'hard') arrive(start, Dw);
      else {
        for (let i = 0; i < Td; i++) {
          add(start + i, Dw / Td);
          discAt[Math.min(start + i, SIZE - 1)] += Dw / Td;
        }
      }
      Dtotal += Dw;
    }
  }
  const retryPolicy: Policy = p.event === 'drain' ? 'jitter' : p.policy;
  const ovfPeriod = p.policy === 'immediate' ? 1 : p.policy === 'fixed' ? 2 : 30;
  const ovfRate = overflow > 0 ? overflow / ovfPeriod : 0;

  // Step 5: 1 s time-step loop
  const offered = new Float64Array(K.T_MAX + 1);
  const served = new Float64Array(K.T_MAX + 1);
  const connectedAt = new Float64Array(K.T_MAX + 1);
  const rhoArr = new Float64Array(K.T_MAX + 1);
  let connected = 0;
  let wasted = 0;
  let servedRealTotal = 0;
  let sumTServed = 0;
  let Trec: number | null = Dtotal === 0 ? 0 : null;
  let peakOffered = 0;
  let peakRho = 0;
  let uPeak = 1;
  if (Glive > 0) {
    for (let t = 0; t <= K.T_MAX; t++) {
      const offReal = pending[t];
      const off = Math.min(offReal + ovfRate, K.RATE_MAX);
      const rho = off / Math.max(Aeff, EPS);
      const u = rho <= 1 ? 1 : Math.max(K.U_MIN, 1 / (1 + K.KAPPA * (rho - 1)));
      const srv = Math.min(off, Aeff) * u;
      const realShare = off > 0 ? offReal / off : 0;
      const srvReal = srv * realShare;
      const failedReal = Math.max(offReal - srvReal, 0);
      if (retryPolicy === 'immediate') add(t + 1, failedReal);
      else if (retryPolicy === 'fixed') add(t + K.FIXED_DELAY, failedReal);
      else if (failedReal > 0) {
        const w = Math.max(1, Math.round(Math.min(K.BACKOFF_CAP, 2 * Math.max(p.jitterS, 1) * (1 + t / 30))));
        for (let i = 1; i <= w; i++) add(t + i, failedReal / w);
      }
      connected += srvReal;
      servedRealTotal += srvReal;
      sumTServed += t * srvReal;
      wasted = Math.min(wasted + (off - srv), K.RATE_MAX);
      offered[t] = off;
      served[t] = srv;
      connectedAt[t] = connected;
      rhoArr[t] = rho;
      if (off > peakOffered) peakOffered = off;
      if (rho > peakRho) {
        peakRho = rho;
        uPeak = u;
      }
      if (Trec === null && connected >= 0.999 * Dtotal) Trec = t;
    }
  }
  const rhoEnd = rhoArr[K.T_MAX];
  const metastable = Dtotal > 0 && Trec === null && rhoEnd > 1;
  const resumeFrac = p.resume ? 1 - K.RESUME_MISS : 0;
  const fullBoots = servedRealTotal * (1 - resumeFrac);
  const resumes = servedRealTotal * resumeFrac;
  let sumTDisc = 0;
  let sumDisc = 0;
  for (let t = 0; t < SIZE; t++) {
    sumTDisc += t * discAt[t];
    sumDisc += discAt[t];
  }
  const meanOutage =
    servedRealTotal > 0 && sumDisc > 0 ? Math.max(sumTServed / servedRealTotal - sumTDisc / sumDisc, 0) : 0;
  const replayMsgs = Math.min(Dtotal * (p.msgsPerMin / 60) * meanOutage, K.RATE_MAX);
  const drainRate = p.event === 'drain' ? Dw / Td : 0;

  // Step 6: scale-out rebalance
  const Gnew = Math.round(1.5 * p.G);
  const targetPerPod = C / Math.max(Gnew, 1);
  const x0 = C / Math.max(p.G, 1);
  const L = p.maxLife === 'none' ? K.SESSION_LIFE : 0.75 * (p.maxLife === '30m' ? 1800 : 7200);
  let Tbal = 0;
  let oldUtil1h = 0;
  let hotNewRate = 0;
  if (p.event === 'scale') {
    if (p.lb === 'rr') {
      const ratio = (x0 - targetPerPod) / Math.max(0.1 * targetPerPod, EPS);
      Tbal = x0 - targetPerPod > 0.1 * targetPerPod ? L * Math.log(Math.max(ratio, 1)) : 0;
      oldUtil1h = (targetPerPod + (x0 - targetPerPod) * Math.exp(-3600 / L)) / p.Kmax;
    } else {
      Tbal = L / 3;
      hotNewRate = C / L / Math.max(Math.round(0.5 * p.G), 1);
      oldUtil1h = Math.max(x0 * Math.exp(-3600 / L), targetPerPod) / p.Kmax;
    }
  }

  // Step 7: presence
  const nL = Math.min(p.channelN, C);
  const M = nL * p.phi;
  const f = p.presence === 'broadcast' ? M : p.presence === 'visible' ? Math.min(M, p.V) : p.channelN > p.T ? 0 : M;
  const ps = p.statusPerHour / 3600;
  const steady = nL * ps * f + Math.max(C - nL, 0) * ps * 10;
  const DinChannel = C > 0 ? Dtotal * (nL / C) : 0;
  const graceIdx = Math.min(Math.round(p.graceS), K.T_MAX);
  const fracGrace = p.graceS > 0 && Dtotal > 0 ? clamp(connectedAt[graceIdx] / Dtotal, 0, 1) : 0;
  const stormEvents = Math.min(2 * DinChannel * (1 - fracGrace) * f, K.RATE_MAX);
  const stormRate = stormEvents / Math.max(Trec ?? K.T_MAX, 1);
  const presenceUtil = Math.min((steady + stormRate) / p.presenceCap, 100);
  const nSquared = Math.min(nL * M, K.RATE_MAX);
  const msgRate = (C * p.msgsPerMin) / 60;

  const m: Model = {
    params: p, C, killedPods, killedGroups, Glive, connsPerGw, overflow, gwUtil, freshPods, waves, Dw, Dtotal, targets,
    Hcap, costPer, bootEff, Aeff, stage, offered, served, connectedAt, Trec, peakOffered, peakRho, uPeak, rhoEnd, wasted,
    metastable, fullBoots, resumes, servedReal: servedRealTotal, replayMsgs, meanOutage, drainRate, Tbal, oldUtil1h,
    Lsock: L, hotNewRate, targetPerPod, nL, M, f, steady, stormEvents, stormRate, fracGrace, DinChannel, presenceUtil,
    nSquared, msgRate, events: [],
  };
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events

const GROUP_NAME: Record<string, string> = { 'gw-a': 'Gateways A', 'gw-b': 'Gateways B', 'gw-new': 'Fresh gateways' };

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const stageName = m.stage === 'handshake' ? `handshake on ${m.targets} pods` : m.stage;
  const reconnects = m.Dtotal > 0;

  if (m.Glive === 0) {
    ev.push('No gateways: every client is disconnected and nothing can reconnect.');
    return;
  }
  for (const g of m.killedGroups) {
    const per = (m.C / Math.max(p.G, 1)) / (p.policy === 'jitter' ? Math.max(p.jitterS, 1) : 1);
    ev.push(
      `Pod in ${GROUP_NAME[g]} died: ${fmtRate(m.C / Math.max(p.G, 1))} sockets reconnect to the other ${m.Glive} pods (${fmtRate(per)}/s).`,
    );
  }
  if (p.event === 'hard' && m.peakRho > 1) {
    ev.push(
      `Wave 1 dropped ${fmtRate(m.Dw)} sockets at once. Admission is ${fmtRate(m.Aeff)}/s (${stageName}), so the first second offered ${fmtRate(m.peakOffered)} reconnects (ρ = ${fmtRatio(m.peakRho)}). Attempts that time out still cost work, so only ${(m.uPeak * 100).toFixed(0)}% of capacity did useful work.`,
    );
  }
  if (m.metastable) {
    ev.push(
      `After ${K.T_MAX} s load is still ${fmtRatio(m.rhoEnd)}× capacity. The deploy step finished long ago; retries are now the load. This is a metastable failure: it needs load to be cut (admission semaphore, backoff with jitter), not more time. Discord saw queued, retried registry calls grow until the VM ran out of memory.`,
    );
  }
  if (p.lb === 'least' && (p.event === 'hard' || p.event === 'drain')) {
    ev.push(
      `Least-connections sends every reconnect to the ${m.targets} fresh pods (they hold the fewest sockets): handshake capacity is ${fmtRate(m.Hcap)}/s instead of ${fmtRate(m.Glive * p.H)}/s. Use round robin with a per-pod admission cap, or slow-start.`,
    );
  }
  if (p.event === 'drain') {
    const rho = m.drainRate / Math.max(m.Aeff, K.EPS);
    ev.push(
      `Draining closes ${fmtRate(m.Dw)} sockets over ${p.drainS} s (${fmtRate(m.drainRate)}/s, ρ ${fmtRatio(rho)}). Clients reconnect to other pods at a pace the connect path can absorb. Deploy time grows to ${m.waves} × (${p.drainS} + settle) s.`,
    );
  }
  if (!p.resume && reconnects) {
    ev.push(
      `Session state lived in gateway memory, so every reconnect is a full bootstrap (channel list, unreads, presence snapshot): bootstrap caps admission at ${fmtRate(p.bootCap)}/s. A resume token with an external session store makes 95% of reconnects a delta fetch.`,
    );
  }
  if (p.resume && reconnects) {
    ev.push(
      `${fmtRate(m.resumes)} of ${fmtRate(m.servedReal)} reconnects resumed from their last seq: the client sent its cursor and received only missed messages (${fmtRate(m.replayMsgs)} total).`,
    );
  }
  if (p.policy === 'fixed' && reconnects && p.event !== 'drain') {
    ev.push('Fixed 2 s delay: the whole cohort comes back together every 2 s. The spike moves; it does not spread.');
  }
  if (p.event === 'zone' && m.overflow > 0) {
    ev.push(
      `Zone loss left ${m.Glive} pods for ${fmtRate(m.C)} sockets: ${fmtRate(m.connsPerGw)} per pod > Kmax ${fmtRate(p.Kmax)}. ${fmtRate(m.overflow)} clients cannot connect at all and retry forever. Size each zone for N+1: survivors must hold the whole fleet.`,
    );
  } else if (m.overflow > 0) {
    ev.push(
      `${fmtRate(m.C)} sockets on ${m.Glive} pods is ${fmtRate(m.connsPerGw)} per pod > Kmax ${fmtRate(p.Kmax)}: ${fmtRate(m.overflow)} clients cannot connect at all and retry forever.`,
    );
  }
  if (p.presence === 'broadcast' && p.channelN >= 1000) {
    ev.push(
      `Channel of ${fmtRate(p.channelN)} with ${(p.phi * 100).toFixed(0)}% online: every status change goes to ${fmtRate(m.f)} members, ${fmtRate(m.nSquared)} deliveries if they all flap once. ${fmtRate(m.steady)}/s steady presence is ${fmtRatio(m.steady / Math.max(m.msgRate, K.EPS))}× the message rate.`,
    );
  }
  if (m.stormEvents > 0 && m.DinChannel > 0) {
    ev.push(
      `${fmtRate(m.DinChannel)} members of the ${fmtRate(p.channelN)}-member channel went offline and online again: ${fmtRate(m.stormEvents)} presence deliveries during recovery. A ${p.graceS || 30} s grace period would have suppressed ${p.graceS > 0 ? fmtPct(m.fracGrace) : 'most of'} of them.`,
    );
  }
  if (p.presence === 'visible' && p.channelN > p.V) {
    ev.push(`Each client subscribes only to the ≤ ${p.V} members on screen (Slack’s model): a change reaches at most ${p.V} viewers.`);
  }
  if (p.presence === 'off' && p.channelN > p.T) {
    ev.push(
      `Above ${fmtRate(p.T)} members, presence is not pushed; the member list loads counts or statuses on view (Discord-style lazy member list).`,
    );
  }
  if (p.event === 'scale' && p.lb === 'rr') {
    ev.push(
      `New pods only get new sockets. With ${(m.Lsock / 3600).toFixed(2)} h average socket life, old pods are still at ${fmtPct(m.oldUtil1h)} after 1 h and need ${fmtDur(m.Tbal)} to rebalance. A randomized max connection lifetime (e.g. 30 min) forces a slow, spread-out reshuffle.`,
    );
  }
  if (p.event === 'scale' && p.lb === 'least') {
    ev.push(
      `Least-connections puts every new socket on the ${Math.round(0.5 * p.G)} new pods: balanced in ${fmtDur(m.Tbal)}, but any reconnect herd in that window hits only them.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring (spec §2.1–2.2)

export const GROUPS: CanvasGroup[] = [
  { id: 'fleet', label: 'Gateway fleet (G pods)', x: 28, y: 10, w: 16, h: 80 },
  { id: 'core', label: 'Connect path', x: 52, y: 4, w: 40, h: 40 },
];



interface Shares {
  a: number;
  b: number;
  n: number;
  podsA: number;
  podsB: number;
  podsN: number;
}

export function shares(m: Model): Shares {
  const p = m.params;
  const fresh = Math.min(m.freshPods, m.Glive);
  const rest = Math.max(m.Glive - fresh, 0);
  const podsA = Math.ceil(rest / 2);
  const podsB = Math.floor(rest / 2);
  const podsN = fresh;
  const live = Math.max(m.Glive, 1);
  if (p.lb === 'least' && fresh > 0 && (p.event === 'hard' || p.event === 'drain' || p.event === 'scale')) {
    return { a: 0, b: 0, n: 1, podsA, podsB, podsN };
  }
  return { a: podsA / live, b: podsB / live, n: podsN / live, podsA, podsB, podsN };
}

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const sh = shares(m);
  const util = fmtPct(m.gwUtil);
  const connsNew =
    sh.podsN === 0
      ? 0
      : p.event === 'scale'
        ? p.lb === 'least'
          ? m.targetPerPod
          : 0
        : p.lb === 'least'
          ? m.Dw / Math.max(sh.podsN, 1)
          : m.connsPerGw;
  const podLabel = (n: number) => `${n} pods · ${fmtRate(m.connsPerGw)}/pod · ${util}`;
  return [
    { id: 'clients', label: 'Clients', kind: 'client', x: 6, y: 50, sublabel: `${fmtRate(m.C)} online`, failable: false },
    { id: 'lb', label: 'L4 load balancer', kind: 'lb', x: 18, y: 50, sublabel: p.lb === 'rr' ? 'round robin' : 'least connections', failable: false },
    { id: 'gw-a', label: 'Gateways A', kind: 'service', x: 36, y: 22, sublabel: podLabel(sh.podsA), failable: true },
    { id: 'gw-b', label: 'Gateways B', kind: 'service', x: 36, y: 50, sublabel: podLabel(sh.podsB), failable: true },
    {
      id: 'gw-new',
      label: 'Fresh gateways',
      kind: 'service',
      x: 36,
      y: 78,
      sublabel: sh.podsN === 0 ? 'none (no deploy / scale-out)' : `${sh.podsN} new pods · ${fmtRate(connsNew)}/pod`,
      failable: true,
    },
    { id: 'auth', label: 'Auth / session', kind: 'service', x: 60, y: 12, sublabel: `${fmtRate(p.authCap)}/s token checks`, failable: false },
    { id: 'boot', label: 'Bootstrap API', kind: 'service', x: 60, y: 34, sublabel: `full boot · ${fmtRate(p.bootCap)}/s`, failable: false },
    { id: 'resume', label: 'Resume store', kind: 'cache', x: 84, y: 22, sublabel: p.resume ? 'on' : 'off (state in gateway)', failable: false },
    {
      id: 'presence',
      label: 'Presence',
      kind: 'service',
      x: 60,
      y: 58,
      sublabel: `${p.presence === 'broadcast' ? 'broadcast' : p.presence === 'visible' ? `visible ≤ ${p.V}` : `off > ${fmtRate(p.T)}`} · ${fmtRate(m.steady + m.stormRate)}/s`,
      failable: false,
    },
    { id: 'channel', label: 'Channel servers', kind: 'service', x: 60, y: 82, sublabel: 'owner per channel · assigns seq', failable: false },
    { id: 'log', label: 'Message log', kind: 'db', x: 84, y: 82, sublabel: '(channel_id, seq)', failable: false },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-cl', from: 'clients', to: 'lb' },
    { id: 'e-la', from: 'lb', to: 'gw-a' },
    { id: 'e-lb', from: 'lb', to: 'gw-b' },
    { id: 'e-ln', from: 'lb', to: 'gw-new' },
    { id: 'e-aa', from: 'gw-a', to: 'auth' },
    { id: 'e-ba', from: 'gw-b', to: 'auth' },
    { id: 'e-na', from: 'gw-new', to: 'auth' },
    { id: 'e-ab', from: 'auth', to: 'boot' },
    { id: 'e-ar', from: 'auth', to: 'resume' },
    { id: 'e-ap', from: 'gw-a', to: 'presence', async: true },
    { id: 'e-bp', from: 'gw-b', to: 'presence', async: true },
    { id: 'e-np', from: 'gw-new', to: 'presence', async: true },
    { id: 'e-ca', from: 'channel', to: 'gw-a', async: true },
    { id: 'e-cb', from: 'channel', to: 'gw-b', async: true },
    { id: 'e-cn', from: 'channel', to: 'gw-new', async: true },
    { id: 'e-cl2', from: 'channel', to: 'log' },
  ];
}

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const sh = shares(m);
  const idle = p.event === 'none' && m.killedPods === 0;
  const peakServed = m.served.reduce((a, b) => Math.max(a, b), 0);
  const fullPeak = peakServed * (p.resume ? K.RESUME_MISS : 1);
  const resumePeak = peakServed * (p.resume ? 1 - K.RESUME_MISS : 0);
  const presenceIn = (m.C * p.statusPerHour) / 3600;

  const gwHealth: NodeHealth = m.gwUtil >= 1 ? 'critical' : m.gwUtil >= 0.7 ? 'degraded' : 'healthy';
  const stageH = (st: Stage): NodeHealth => {
    if (idle || m.Dtotal === 0) return 'healthy';
    if (m.stage !== st) return 'healthy';
    return m.peakRho > 1 ? 'critical' : m.peakRho > 0.8 ? 'degraded' : 'healthy';
  };
  const gwFailH = (n: number): NodeHealth => (m.Glive === 0 ? 'down' : n === 0 ? 'healthy' : m.stage === 'handshake' && m.peakRho > 1 ? 'critical' : gwHealth);
  const presH: NodeHealth = m.presenceUtil >= 1 ? 'critical' : m.presenceUtil >= 0.7 ? 'degraded' : 'healthy';
  const authUtil = Math.min(m.peakOffered / Math.max(p.authCap, 1), 10);
  const bootUtil = Math.min((m.peakOffered * m.costPer) / Math.max(p.bootCap, 1), 10);

  const nodes: Record<string, Partial<NodeStatus>> = {
    clients: { health: m.metastable ? 'critical' : 'healthy', note: m.metastable ? 'not recovered after 15 min' : undefined },
    lb: { health: p.lb === 'least' && m.targets < m.Glive ? 'degraded' : 'healthy', note: p.lb === 'least' && m.targets < m.Glive ? `only ${m.targets} pods take new sockets` : undefined },
    'gw-a': { health: gwFailH(sh.podsA), utilization: m.gwUtil },
    'gw-b': { health: gwFailH(sh.podsB), utilization: m.gwUtil },
    'gw-new': { health: sh.podsN === 0 ? 'healthy' : gwFailH(sh.podsN), note: m.overflow > 0 ? `${fmtRate(m.overflow)} clients refused` : undefined },
    auth: { health: stageH('auth'), utilization: authUtil },
    boot: { health: stageH('bootstrap'), utilization: bootUtil },
    resume: { health: 'healthy' },
    presence: { health: presH, utilization: Math.min(m.presenceUtil, 10) },
    channel: { health: 'healthy' },
    log: { health: 'healthy' },
  };

  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-cl': idle
      ? { state: 'idle', label: 'steady' }
      : { state: 'active', label: `${fmtRate(m.peakOffered)}/s reconnects${m.peakRho > 1 ? ` · ρ ${fmtRatio(m.peakRho)}` : ''}` },
    'e-la': { state: 'active', label: `${(sh.a * 100).toFixed(0)}% of new sockets` },
    'e-lb': { state: 'active', label: `${(sh.b * 100).toFixed(0)}% of new sockets` },
    'e-ln': sh.podsN === 0 ? { state: 'idle', label: '0%' } : { state: 'active', label: `${(sh.n * 100).toFixed(0)}% of new sockets` },
    'e-aa': idle ? { state: 'idle' } : { state: 'active', label: `${fmtRate(peakServed * sh.a)}/s` },
    'e-ba': idle ? { state: 'idle' } : { state: 'active', label: `${fmtRate(peakServed * sh.b)}/s` },
    'e-na': idle || sh.podsN === 0 ? { state: 'idle' } : { state: 'active', label: `${fmtRate(peakServed * sh.n)}/s` },
    'e-ab': idle ? { state: 'idle' } : { state: 'active', label: `${fmtRate(fullPeak)}/s full` },
    'e-ar': !p.resume ? { state: 'idle', label: 'off' } : idle ? { state: 'idle' } : { state: 'active', label: `${fmtRate(resumePeak)}/s resume` },
    'e-ap': { state: 'active', label: `${fmtRate(presenceIn * (sh.a || 0.33))}/s status` },
    'e-bp': { state: 'active', label: `${fmtRate(presenceIn * (sh.b || 0.33))}/s status` },
    'e-np': sh.podsN === 0 ? { state: 'idle' } : { state: 'active', label: `${fmtRate(presenceIn * sh.n)}/s status` },
    'e-ca': { state: 'active', label: 'deliver by seq' },
    'e-cb': { state: 'active', label: 'deliver by seq' },
    'e-cn': sh.podsN === 0 ? { state: 'idle' } : { state: 'active', label: 'deliver by seq' },
    'e-cl2': { state: 'active', label: 'append' },
  };

  const recLabel =
    m.Dtotal === 0 ? 'no reconnects' : m.Trec === null ? '>15 min (not recovered)' : `${m.Trec} s`;
  const wavesLabel = m.waves > 0 ? ` · wave 1 of ${m.waves}` : '';
  const stageLabel = m.stage === 'handshake' ? `handshake on ${m.targets} pods` : m.stage === 'auth' ? 'auth' : 'bootstrap';
  const fullShare = m.servedReal > 0 ? m.fullBoots / m.servedReal : 0;
  const rebalTone: MetricTone = p.event !== 'scale' ? 'neutral' : m.Tbal < 1800 ? 'ok' : m.Tbal < 14_400 ? 'warn' : 'bad';

  const metrics: CanvasMetric[] = [
    {
      label: 'Reconnect peak',
      value: m.Dtotal === 0 ? 'steady' : `${fmtRate(m.peakOffered)}/s · ρ ${fmtRatio(m.peakRho)}`,
      tone: m.Dtotal === 0 ? 'ok' : tone3(m.peakRho, 0.8, 1),
      hint: 'Peak reconnect attempts/s and load ratio ρ = offered ÷ admission capacity. Above ρ = 1.0, attempts time out and waste capacity on retries.',
    },
    {
      label: 'Time to reconnect all',
      value: `${recLabel}${wavesLabel}`,
      tone: m.Dtotal === 0 ? 'ok' : m.metastable || m.Trec === null ? 'bad' : m.Trec < 60 ? 'ok' : m.Trec < 300 ? 'warn' : 'bad',
      hint: 'Seconds until 99.9% of dropped clients are back online (capped at the 900 s / 15 min window). ">15 min" means retries are still looping.',
    },
    {
      label: 'Wasted attempts',
      value: m.Dtotal === 0 && m.overflow === 0 ? '0' : fmtRate(m.wasted),
      tone: m.wasted === 0 ? 'ok' : m.wasted < m.Dtotal ? 'warn' : 'bad',
      hint: 'Total failed reconnect attempts Σ(offered − served) over 15 min. Timed-out calls still burn CPU, auth, and DB work without connecting anyone.',
    },
    {
      label: 'Admission bottleneck',
      value: `${fmtRate(m.Aeff)}/s · ${m.Glive === 0 ? 'no gateways' : stageLabel}`,
      tone: 'neutral',
      hint: 'Maximum useful reconnects/s the connect path can absorb: tightest of target-pod handshakes (targets × H), auth (A), or effective bootstrap (Bcap ÷ costPer).',
    },
    {
      label: 'Presence deliveries',
      value: `${fmtRate(m.steady)}/s steady · ${fmtRate(m.stormRate)}/s storm · ${fmtPct(m.presenceUtil)}`,
      tone: tone3(m.presenceUtil, 0.7, 1),
      hint: 'Steady online/offline fan-out plus reconnect storm flaps (2 events per dropped user: offline + online), as a % of presence capacity Pcap.',
    },
    {
      label: 'Hottest gateway',
      value: `${fmtRate(m.connsPerGw)} conns · ${fmtPct(m.gwUtil)}${m.overflow > 0 ? ` · ${fmtRate(m.overflow)} refused` : ''}`,
      tone: m.overflow > 0 || m.gwUtil >= 1 ? 'bad' : m.gwUtil >= 0.7 ? 'warn' : 'ok',
      hint: 'Connections per surviving gateway (C ÷ live pods) vs per-pod ceiling Kmax. Any overflow above live pods × Kmax is permanently refused and retries forever.',
    },
    {
      label: 'Catch-up replay',
      value: m.Dtotal === 0 ? 'none' : `${fmtRate(m.replayMsgs)} msgs via cursors · ${fmtRate(m.fullBoots)} full boots`,
      tone: m.Dtotal === 0 ? 'neutral' : fullShare > 0.5 ? 'warn' : 'neutral',
      hint: 'Messages missed during reconnects and replayed via per-device cursors, alongside how many clients had to pay for a full bootstrap instead of a cheap resume.',
    },
    {
      label: 'Rebalance (scale-out only)',
      value: p.event === 'scale' ? `${fmtDur(m.Tbal)} · old pods ${fmtPct(m.oldUtil1h)} after 1 h` : 'n/a',
      tone: rebalTone,
      hint: 'Scale-out only: how long old pods take to shed excess long-lived sockets as connections naturally expire (or hit randomized max lifetime L).',
    },
  ];

  return { nodes, edges, metrics, events: m.events };
}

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

export interface AttemptPoint {
  t: number;
  offered: number;
  served: number;
}

export function attemptSeries(m: Model): AttemptPoint[] {
  const pts: AttemptPoint[] = [];
  for (let t = 0; t <= K.T_MAX; t += 3) {
    pts.push({ t, offered: finite(m.offered[t]), served: finite(m.served[t]) });
  }
  return pts;
}

export interface PresenceBar {
  n: number;
  label: string;
  broadcast: number;
  visible: number;
  off: number;
  current: boolean;
}

export const CHART_N = [10, 100, 1_000, 10_000, 100_000] as const;

export function presenceBars(p: SimParams, C: number): PresenceBar[] {
  return CHART_N.map((n) => {
    const M = Math.min(n, C) * p.phi;
    const label = n >= 1000 ? `${n / 1000}k` : String(n);
    return {
      n,
      label,
      broadcast: Math.max(1, finite(M)),
      visible: Math.max(1, finite(Math.min(M, p.V))),
      off: Math.max(1, finite(n > p.T ? 0 : M)),
      current: n === p.channelN,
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

const st = (qps: number): CanvasSimState => ({ qps, failedNodeIds: [], partitioned: false });

export const PRESETS: FailurePreset[] = [
  {
    id: 'rolling-no-drain',
    label: 'Rolling deploy, no drain',
    blurb: '500k sockets hit 10 fresh pods at once with no resume: metastable. Try Jitter, then Drain + resume On + round robin.',
    incident: 'Interview trap “gateways are stateless”; forced migrations at Netflix (Zuul Push talk, supplementary reading).',
    params: { event: 'hard', batchPct: 25, policy: 'immediate', resume: false, lb: 'least', authCap: 20_000, bootCap: 10_000, H: 2_000, G: 40 },
    state: st(2_000_000),
  },
  {
    id: 'presence-storm',
    label: '#all-company presence storm',
    blurb: '50k-member channel, broadcast presence, 25% deploy: presence far above 100%. Try Visible only, then grace 30 s.',
    incident: 'Discord 2017: 30k-member guilds, 0.9–2.1 s to publish one event.',
    params: { channelN: 50_000, presence: 'broadcast', phi: 0.3, graceS: 0, event: 'hard', batchPct: 25, policy: 'jitter', resume: true },
    state: st(2_000_000),
  },
  {
    id: 'zone-loss',
    label: 'Zone loss without N+1',
    blurb: '27 pods left for 3M sockets: 300k clients refused for good. Resume On + Jitter recovers the rest, not these.',
    incident: 'Capacity-planning trap: per-pod limit set for steady state.',
    params: { G: 40, Kmax: 100_000, event: 'zone', policy: 'immediate', resume: false },
    state: st(3_000_000),
  },
  {
    id: 'autoscale-no-rebalance',
    label: 'Autoscale that never rebalances',
    blurb: 'Scale out +50% with 8 h sockets: old pods stay hot for ~13 h. Try Least connections, then a 30 min max lifetime.',
    incident: 'Long-lived sockets + “add pods when CPU > 60%”.',
    params: { G: 40, Kmax: 100_000, event: 'scale', lb: 'rr', maxLife: 'none' },
    state: st(3_400_000),
  },
];
