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
// Log Lab: closed-form steady-state model at a 600 s horizon (spec §2). No randomness.

export type Kind = 'log' | 'queue';
export type Skew = 'uniform' | 'zipf' | 'hot';
export type Rebalance = 'eager' | 'coop';
export type Commit = 'before' | 'after' | 'auto';
export type Acks = '0' | '1' | 'all';
export type MinIsr = '1' | '2' | '3';

/** `retries` value meaning "retry in place forever". */
export const UNLIMITED = -1;

export interface SimParams {
  // primary
  partitions: number;
  consumers: number;
  costMs: number;
  skew: Skew;
  // consumer group
  kind: Kind;
  rebalance: Rebalance;
  commit: Commit;
  sessionS: number;
  maxPollRecords: number;
  maxPollIntervalS: number;
  poison: boolean;
  dlq: boolean;
  retries: number;
  // broker & durability
  acks: Acks;
  minIsr: MinIsr;
  outOfIsr: number;
  followerLagMs: number;
  brokers: number;
  // retention
  retentionH: number;
  msgKB: number;
}

export const DEFAULT_PARAMS: SimParams = {
  partitions: 12,
  consumers: 12,
  costMs: 1, // spec default is 5 ms, which cannot keep up with 5,000 msgs/s on 12 consumers (see spec §8 log)
  skew: 'uniform',
  kind: 'log',
  rebalance: 'eager',
  commit: 'after',
  sessionS: 45,
  maxPollRecords: 500,
  maxPollIntervalS: 300,
  poison: false,
  dlq: false,
  retries: UNLIMITED,
  acks: 'all',
  minIsr: '1',
  outOfIsr: 0,
  followerLagMs: 20,
  brokers: 6,
  retentionH: 168,
  msgKB: 1,
};

export const QPS_CONTROL = { min: 100, max: 100_000, step: 100, initial: 5_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

export const P_STEPS = [1, 3, 6, 12, 24, 48, 96, 192, 1000] as const;
export const C_STEPS = [1, 2, 3, 6, 12, 24, 48, 96, 192, 1000] as const;
export const COST_STEPS = [0.5, 1, 2, 5, 10, 50, 100, 500, 1000] as const;
export const SESSION_STEPS = [10, 30, 45, 90] as const;
export const POLL_REC_STEPS = [10, 100, 500, 1000] as const;
export const POLL_INT_STEPS = [30, 60, 300, 600] as const;
export const RETRY_STEPS = [0, 3, 10, UNLIMITED] as const;
export const LAGMS_STEPS = [5, 20, 100, 500] as const;
export const BROKER_STEPS = [3, 6, 12, 30, 60] as const;
export const RET_STEPS = [1, 6, 24, 72, 168, 720] as const;
export const MSG_STEPS = [0.1, 1, 10, 100] as const;

/** Indicative constants (spec §2.5). */
export const K = {
  RF: 3,
  HORIZON_S: 600,
  Z_ZIPF: 0.08,
  Z_HOT: 0.5,
  REBAL_BASE_S: 3,
  REBAL_PER_MEMBER_S: 0.005,
  REBAL_MAX_S: 120,
  QUEUE_BATCH: 10,
  LAG_TIMEOUT_S: 30,
  METADATA_S: 5,
  BROKER_DETECT_S: 9,
  ELECT_MS_PER_PART: 1,
  PART_SOFT_CAP: 4000,
  LAG_MAX: 1e9,
  TIME_MAX_S: 2_592_000,
  UTIL_MAX: 10,
  STORAGE_MAX_TB: 1e6,
  QUEUE_RETENTION_S: 14 * 86_400,
  QUEUE_VISIBILITY_S: 30,
  QUEUE_MAX_RECEIVE: 5,
} as const;

// ---------------------------------------------------------------------------
// Helpers

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 10) return v.toFixed(0);
  return v.toFixed(v === 0 ? 0 : 1);
}

export function fmtDur(s: number): string {
  const v = Math.max(0, finite(s, K.TIME_MAX_S));
  if (v >= K.TIME_MAX_S) return '>30 d';
  if (v === 0) return '0 s';
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} s`;
  if (v < 3600) return `${(v / 60).toFixed(1)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}

export function fmtMsgs(n: number): string {
  const v = Math.max(0, finite(n, K.LAG_MAX));
  if (v >= K.LAG_MAX) return '>1B (saturated)';
  return fmtRate(v);
}

export function fmtUtil(u: number): string {
  const v = Math.max(0, finite(u, K.UTIL_MAX));
  if (v >= K.UTIL_MAX) return '>1000%';
  return `${Math.round(v * 100)}%`;
}

export function fmtTB(tb: number): string {
  const v = Math.max(0, finite(tb, K.STORAGE_MAX_TB));
  if (v >= K.STORAGE_MAX_TB) return '>1,000,000 TB';
  if (v >= 100) return `${Math.round(v).toLocaleString('en-US')} TB`;
  if (v >= 1) return `${v.toFixed(1)} TB`;
  if (v >= 0.001) return `${(v * 1000).toFixed(v * 1000 < 10 ? 1 : 0)} GB`;
  return `${(v * 1e6).toFixed(0)} MB`;
}

const tone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// Model

export interface Model {
  params: SimParams;
  R: number;
  isLog: boolean;
  consumersFailed: boolean;
  brokersFailed: boolean;
  C_live: number;
  C_eff: number;
  mu: number;
  h: number;
  k: number;
  L_hot: number;
  L_rest: number;
  meanUtil: number;
  utilHot: number;
  // throughput and lag
  T: number;
  g: number;
  loop: boolean;
  batchS: number;
  stalled: boolean;
  stalledShare: number;
  walkS: number;
  skipDrop: boolean;
  detour: boolean;
  retriesEff: number;
  lagBlipMsgs: number;
  dlqRate: number;
  dlqCount: number;
  a: number;
  ageS: number;
  lagMsgs: number;
  cliffS: number | null;
  // crash
  dRb: number;
  pauseFailed: number;
  pauseOthers: number;
  backlogAdded: number;
  spare: number;
  catchupS: number;
  dupOrLoss: number;
  // durability
  isr: number;
  rejected: boolean;
  exposureS: number;
  atRiskPotential: number;
  atRiskMsgs: number;
  produceP99: number;
  unavailableS: number;
  partsPerBroker: number;
  // retention
  retentionS: number;
  storageTB: number;
  replayS: number | null; // null = queue (not possible)
  events: string[];
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const R = Math.max(0, s.qps);
  const isLog = p.kind === 'log';
  const consumersFailed = s.failedNodeIds.includes('consumers');
  const brokersFailed = s.failedNodeIds.includes('brokers');
  const P = p.partitions;
  const mu = 1000 / p.costMs;

  // Step 1: shares and assignment
  const C_live = Math.max(p.consumers - (consumersFailed ? 1 : 0), 0);
  const C_eff = isLog ? Math.min(C_live, P) : C_live;
  const z = p.skew === 'zipf' ? K.Z_ZIPF : p.skew === 'hot' ? K.Z_HOT : 0;
  let h = 0;
  let k = 1;
  let L_hot = 0;
  let L_rest = 0;
  if (C_eff > 0) {
    if (isLog) {
      h = P === 1 ? 1 : p.skew === 'uniform' ? 1 / P : z + (1 - z) / P;
      k = Math.ceil(P / Math.max(C_eff, 1));
      L_hot = P === 1 ? R : R * (h + ((k - 1) * (1 - h)) / (P - 1));
      L_rest = C_eff > 1 ? Math.max(R - L_hot, 0) / (C_eff - 1) : 0;
    } else {
      L_hot = L_rest = R / C_eff;
    }
  }
  const meanUtil = C_eff > 0 ? R / (C_eff * mu) : 0;

  // Step 3 inputs: poison (log model only)
  const poisonLoad = C_eff > 1 ? L_rest : L_hot;
  const stalled = isLog && C_eff > 0 && p.poison && !p.dlq && p.retries === UNLIMITED;
  const skipDrop = isLog && C_eff > 0 && p.poison && !p.dlq && p.retries !== UNLIMITED;
  const detour = isLog && C_eff > 0 && p.poison && p.dlq;
  // With a DLQ the retry cap is what routes the message; "unlimited" has no cap, so assume 3 (documented deviation).
  const retriesEff = p.retries === UNLIMITED ? 3 : p.retries;
  const stalledShare = stalled ? Math.min(poisonLoad, mu) : 0;
  const walkS = C_eff * p.maxPollIntervalS;
  const lagBlipMsgs = detour ? L_rest * retriesEff : 0;
  const dlqRate = p.poison && p.dlq ? (isLog ? 1 : 0) : 0;
  const dlqCount = p.poison && p.dlq ? (isLog ? Math.round(K.HORIZON_S * dlqRate) : 1) : 0;

  // Step 2: throughput, lag, age
  const T_hot = Math.min(L_hot, mu);
  const T_rest = Math.min(L_rest, mu);
  const T0 = C_eff > 0 ? T_hot + (C_eff - 1) * T_rest : 0;
  const batchS = (p.maxPollRecords * p.costMs) / 1000;
  const loop = isLog && C_eff > 0 && R - T0 > 1e-9 && batchS > p.maxPollIntervalS;
  const T = loop ? 0 : Math.max(T0 - stalledShare, 0);
  const g = Math.max(R - T, 0);
  const lagMsgs = Math.min(g * K.HORIZON_S, K.LAG_MAX);
  let a: number;
  if (C_eff === 0 || loop || stalled) a = 1;
  else {
    const aHot = L_hot > 1e-9 ? Math.max(0, 1 - mu / L_hot) : 0;
    const aRest = L_rest > 1e-9 ? Math.max(0, 1 - mu / L_rest) : 0;
    a = clamp(Math.max(aHot, aRest), 0, 1);
  }
  const ageS = Math.min(a * K.HORIZON_S, K.TIME_MAX_S);
  const retentionS = isLog ? p.retentionH * 3600 : K.QUEUE_RETENTION_S;
  const cliffS = a > 1e-9 ? Math.min(retentionS / a, K.TIME_MAX_S) : null;
  const utilHot = Math.min(L_hot / mu, K.UTIL_MAX);

  // Step 4: consumer crash and rebalance
  const dRb = isLog
    ? Math.min(K.REBAL_BASE_S + K.REBAL_PER_MEMBER_S * (p.consumers + P), K.REBAL_MAX_S)
    : 0;
  const sF = 1 / Math.max(p.consumers, 1);
  const pauseFailed = isLog ? p.sessionS + dRb : K.QUEUE_VISIBILITY_S;
  const pauseOthers = isLog && p.rebalance === 'eager' ? dRb : 0;
  // Queue: other consumers keep pulling; only the crashed consumer's in-flight messages reappear after the visibility timeout.
  const backlogAdded = isLog ? R * sF * pauseFailed + R * (1 - sF) * pauseOthers : 0;
  const spare = C_eff * mu - R;
  const catchupS = spare > 1e-9 ? Math.min(backlogAdded / spare, K.TIME_MAX_S) : K.TIME_MAX_S;
  const perConsumer = C_eff > 1 ? L_rest : L_hot;
  const dupOrLoss = !isLog
    ? K.QUEUE_BATCH
    : p.commit === 'auto'
      ? Math.min(p.maxPollRecords, Math.round(perConsumer * 5))
      : p.maxPollRecords;

  // Step 5: producer durability
  const minIsr = Number(p.minIsr);
  const isr = Math.max(K.RF - p.outOfIsr, 1);
  const followerLagS = p.followerLagMs / 1000;
  const rejected = isLog && p.acks === 'all' && isr < minIsr;
  const accepted = !rejected;
  const exposureS =
    p.acks === '0'
      ? followerLagS + K.METADATA_S
      : p.acks === '1'
        ? isr >= 2
          ? followerLagS
          : K.LAG_TIMEOUT_S
        : isr >= 2
          ? 0
          : minIsr === 1
            ? K.LAG_TIMEOUT_S
            : 0;
  const atRiskPotential = isLog && accepted ? Math.min((R / p.brokers) * exposureS, K.LAG_MAX) : 0;
  const leaderCrash = isLog && brokersFailed;
  const atRiskMsgs = leaderCrash ? atRiskPotential : 0;
  const produceP99 =
    p.acks === '0' ? 2 : p.acks === '1' ? 6 : isr >= 2 ? 18 + p.followerLagMs : 8;
  const unavailableS = leaderCrash ? K.BROKER_DETECT_S + ((P / p.brokers) * K.ELECT_MS_PER_PART) / 1000 : 0;
  const partsPerBroker = (P * K.RF) / p.brokers;

  // Step 6: retention, storage, replay
  const bytesPerS = R * p.msgKB * 1024;
  const storageTB = Math.min(
    isLog ? (bytesPerS * K.RF * retentionS) / 1e12 : (bytesPerS * Math.min(a * K.HORIZON_S, K.QUEUE_RETENTION_S)) / 1e12,
    K.STORAGE_MAX_TB,
  );
  const replayS = isLog
    ? spare > 1e-9
      ? Math.min((R * retentionS) / spare, K.TIME_MAX_S)
      : K.TIME_MAX_S
    : null;

  const m: Model = {
    params: p, R, isLog, consumersFailed, brokersFailed, C_live, C_eff, mu, h, k, L_hot, L_rest, meanUtil, utilHot,
    T, g, loop, batchS, stalled, stalledShare, walkS, skipDrop, detour, retriesEff, lagBlipMsgs, dlqRate, dlqCount,
    a, ageS, lagMsgs, cliffS, dRb, pauseFailed, pauseOthers, backlogAdded, spare, catchupS, dupOrLoss,
    isr, rejected, exposureS, atRiskPotential, atRiskMsgs, produceP99, unavailableS, partsPerBroker,
    retentionS, storageTB, replayS, events: [],
  };
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events

export const commitLabel = (c: Commit) => (c === 'before' ? 'before processing' : c === 'after' ? 'after processing' : 'auto 5 s');

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const R = fmtRate(m.R);

  if (m.C_eff === 0) {
    ev.push(`No consumers: lag grows at ${R} msgs/s. Unread data is deleted in ${fmtDur(m.retentionS)}.`);
  }
  if (m.isLog && m.C_live > parts(m)) {
    ev.push(
      `${m.C_live - parts(m)} consumers idle: a partition has at most one consumer per group. Add partitions or switch to a per-message queue.`,
    );
  }
  if (m.isLog && m.utilHot >= 1 && m.meanUtil < 0.7 && !m.loop) {
    ev.push(
      `Hot partition: one consumer is at ${fmtUtil(m.utilHot)} while the group averages ${fmtUtil(m.meanUtil)}. Average utilisation hides the skew; alert on max per-partition lag.`,
    );
  }
  if (m.C_eff > 0 && m.g > 1e-9) {
    ev.push(
      `Consumption ${fmtRate(m.T)}/s < production ${R}/s: lag grows ${fmtRate(m.g)}/s. Unread data is deleted in ${m.cliffS === null ? 'never' : fmtDur(m.cliffS)}. Past that point a consumer resets by auto.offset.reset to duplicates or a gap.`,
    );
  }
  if (m.loop) {
    ev.push(
      `Batch of ${p.maxPollRecords} × ${p.costMs} ms = ${fmtDur(m.batchS)} exceeds max.poll.interval (${p.maxPollIntervalS} s): consumers are evicted before committing, the batch is redelivered, and throughput is 0. Lower max.poll.records or raise the interval.`,
    );
  }
  if (m.stalled) {
    ev.push(
      `Poison message on a partition: the consumer retries in place and never polls, so it is evicted after ${p.maxPollIntervalS} s and the message moves to the next consumer. The group is fully stalled in ~${fmtDur(m.walkS)}. A dead-letter topic or a retry cap breaks the chain.`,
    );
  }
  if (m.skipDrop) {
    ev.push(
      `Poison message dropped silently after ${p.retries} ${p.retries === 1 ? 'retry' : 'retries'}: with no dead-letter topic the consumer can only skip it (1 message lost, nothing to replay) or crash.`,
    );
  }
  if (m.detour) {
    ev.push(
      `Poison parked after ${m.retriesEff} retries${p.retries === UNLIMITED ? ' (unlimited retries never reach a DLQ, so 3 is assumed)' : ''}; the key's later messages overtook it (per-key order broken).`,
    );
  }
  if (!m.isLog && p.poison) {
    ev.push(
      p.dlq
        ? `Poison message is redelivered after the visibility timeout (${K.QUEUE_VISIBILITY_S} s), then moved to the DLQ after maxReceiveCount = ${K.QUEUE_MAX_RECEIVE}. Nothing else waits behind it.`
        : `Poison cycling: the message is redelivered every ${K.QUEUE_VISIBILITY_S} s forever (negligible load, no head-of-line blocking). Set maxReceiveCount and a DLQ so it stops.`,
    );
  }
  if (m.consumersFailed) {
    if (m.isLog) {
      const eagerNote =
        p.rebalance === 'eager'
          ? `Eager protocol revoked all ${parts(m)} partitions for ${fmtDur(m.dRb)}`
          : 'Cooperative: other consumers kept processing';
      ev.push(
        `Consumer crashed: its partitions are dead for ${p.sessionS} s (heartbeat detection) + ${fmtDur(m.dRb)} rebalance. ${eagerNote}.`,
      );
    } else {
      ev.push(
        `Consumer crashed: its in-flight messages reappear after the visibility timeout (${K.QUEUE_VISIBILITY_S} s) and go to other consumers. No rebalance; nobody else pauses.`,
      );
    }
    ev.push(
      p.commit === 'before' && m.isLog
        ? `Committed before processing: up to ${fmtRate(m.dupOrLoss)} messages are lost on crash (at-most-once).`
        : `Up to ${fmtRate(m.dupOrLoss)} messages are redelivered on crash (at-least-once): the consumer must be idempotent.`,
    );
  }
  if (m.rejected) {
    ev.push(
      `acks=all with ISR ${m.isr} < min.insync.replicas ${p.minIsr}: producers get NotEnoughReplicas. Writes stop; no data is lost. This is the durability-over-availability choice.`,
    );
  }
  if (m.atRiskMsgs > 0) {
    if (p.acks === 'all' && p.minIsr === '1' && m.isr === 1) {
      ev.push('acks=all degraded to acks=1 because the ISR shrank to the leader and min.insync.replicas=1 allowed it.');
    }
    ev.push(
      `${fmtRate(m.R / p.brokers)} msgs/s were led by the dead broker. Acked but not replicated for ${fmtDur(m.exposureS)}: up to ${fmtRate(m.atRiskMsgs)} acknowledged messages vanish. (Leader election itself: see ddia-05-replication.)`,
    );
  } else if (m.brokersFailed && m.isLog && !m.rejected) {
    ev.push(
      `A broker's leaders crashed: its partitions are unavailable for ~${fmtDur(m.unavailableS)} (detection + election), but every acknowledged message is on a second in-sync replica. (Election itself: see ddia-05-replication.)`,
    );
  }
  if (m.isLog && m.partsPerBroker > K.PART_SOFT_CAP) {
    ev.push(
      `${fmtRate(m.partsPerBroker)} partition replicas per broker: recovery and controller work scale with partition count (indicative soft cap ${fmtRate(K.PART_SOFT_CAP)}).`,
    );
  }
  if (m.isLog && m.replayS !== null && m.replayS > m.retentionS / 2) {
    ev.push(
      `Replaying the retained window takes ${fmtDur(m.replayS)} with all spare capacity; retention is also your outage budget (${fmtTB(m.storageTB)} stored across all replicas).`,
    );
  }
  if (!m.isLog) {
    ev.push(
      'Queue: consumers scale past P, no skew, no head-of-line blocking; you gave up per-key ordering, replay and multi-group fan-out.',
    );
  }
}

const parts = (m: Model) => m.params.partitions;

// ---------------------------------------------------------------------------
// Canvas wiring (spec §2.1–2.2)

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const log = m.isLog;
  return [
    {
      id: 'producers',
      label: 'Producers',
      kind: 'client',
      x: 6,
      y: 45,
      sublabel: log ? `${fmtRate(m.R)} msgs/s · acks=${p.acks}` : `${fmtRate(m.R)} msgs/s`,
      failable: false,
    },
    {
      id: 'brokers',
      label: log ? 'Broker cluster' : 'Managed queue',
      kind: 'queue',
      x: 32,
      y: 45,
      sublabel: log ? `${p.brokers} brokers · ISR ${m.isr}/3` : 'managed queue',
      failable: log,
    },
    {
      id: 'topic-log',
      label: log ? 'Partition logs' : 'Queue storage',
      kind: 'storage',
      x: 32,
      y: 82,
      sublabel: log ? `${p.partitions} partitions · ${fmtTB(m.storageTB)}` : 'no retention after ack',
      failable: false,
    },
    {
      id: 'consumers',
      label: 'Consumer group',
      kind: 'service',
      x: 60,
      y: 45,
      sublabel: `${m.C_live} consumers · ${m.C_eff} active`,
      failable: true,
    },
    { id: 'dlq', label: 'Dead-letter topic', kind: 'queue', x: 60, y: 85, sublabel: `${m.dlqCount} parked`, failable: false },
    { id: 'downstream', label: 'Downstream table', kind: 'db', x: 90, y: 45, sublabel: 'freshness = lag age', failable: false },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-pb', from: 'producers', to: 'brokers' },
    { id: 'e-bl', from: 'brokers', to: 'topic-log' },
    { id: 'e-bc', from: 'brokers', to: 'consumers' },
    { id: 'e-cb', from: 'consumers', to: 'brokers', async: true },
    { id: 'e-cd', from: 'consumers', to: 'dlq', async: true },
    { id: 'e-cs', from: 'consumers', to: 'downstream' },
  ];
}

export const lagTone = (ageS: number): MetricTone => tone(ageS, 10, 300);

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const log = m.isLog;
  const lagLabel = fmtDur(m.ageS);
  const lagHealth: NodeHealth = m.ageS < 10 ? 'healthy' : m.ageS < 300 ? 'degraded' : 'critical';

  const consumerHealth: NodeHealth =
    m.C_eff === 0
      ? 'down'
      : m.loop || m.utilHot > 1 + 1e-9 || m.stalled
        ? 'critical'
        : m.utilHot >= 0.8 || (log && m.C_live > p.partitions)
          ? 'degraded'
          : 'healthy';
  const consumerNote = m.loop
    ? 'evicted every batch'
    : m.stalled
      ? 'poison blocks a partition'
      : log && m.C_live > p.partitions
        ? `${m.C_live - p.partitions} idle (C > P)`
        : m.consumersFailed
          ? '1 consumer crashed'
          : undefined;

  const brokerHealth: NodeHealth = m.rejected
    ? 'critical'
    : m.isr < 3 || (log && m.partsPerBroker > K.PART_SOFT_CAP)
      ? 'degraded'
      : 'healthy';

  const nodes: Record<string, Partial<NodeStatus>> = {
    producers: {
      health: m.rejected ? 'critical' : 'healthy',
      note: m.rejected ? 'NotEnoughReplicas' : undefined,
    },
    brokers: {
      health: brokerHealth,
      note: m.rejected
        ? `ISR ${m.isr} < min ${p.minIsr}: writes rejected`
        : log && m.isr < 3
          ? `ISR shrunk to ${m.isr}`
          : undefined,
    },
    'topic-log': {
      health: m.cliffS !== null && m.cliffS < 86_400 ? 'critical' : m.cliffS !== null && m.cliffS < 7 * 86_400 ? 'degraded' : 'healthy',
      note: m.cliffS !== null ? `unread deleted in ${fmtDur(m.cliffS)}` : undefined,
    },
    consumers: { health: consumerHealth, utilization: finite(m.utilHot), note: consumerNote },
    dlq: { health: m.dlqCount > 0 ? 'degraded' : 'healthy' },
    downstream: { health: lagHealth, note: `${lagLabel} behind` },
  };

  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-pb': m.rejected
      ? { state: 'severed', label: 'NotEnoughReplicas' }
      : { state: 'active', label: log ? `${fmtRate(m.R)}/s · p99 ${m.produceP99.toFixed(0)} ms` : `${fmtRate(m.R)}/s` },
    'e-bl': { state: 'active', label: log ? 'replicate ×3' : 'managed (multi-AZ)' },
    'e-bc': { state: m.C_eff > 0 ? 'active' : 'idle', label: `pull · lag ${lagLabel}` },
    'e-cb': {
      state: m.C_eff > 0 ? 'active' : 'idle',
      label: log ? `commit ${p.commit === 'auto' ? 'auto 5 s' : p.commit}` : 'ack per msg',
    },
    'e-cd': p.poison && p.dlq ? { state: 'active', label: `${m.dlqRate}/s` } : { state: 'idle' },
    'e-cs': { state: m.T > 0 ? 'active' : 'idle', label: `${fmtRate(m.T)}/s consumed` },
  };

  const cliffLabel = m.cliffS === null ? 'never' : fmtDur(m.cliffS);
  const crashed = m.consumersFailed;
  const pauseLabel = fmtDur(m.pauseFailed);
  const metrics: CanvasMetric[] = [
    {
      label: 'Consumed / produced',
      value: `${fmtRate(m.T)} / ${fmtRate(m.R)} msgs/s`,
      tone: m.g <= 1e-9 ? 'ok' : m.T >= 0.5 * m.R ? 'warn' : 'bad',
      hint: 'Actual processing throughput vs. incoming traffic: sums each active consumer\'s min(assigned load, 1000 / cost ms), subtracting stalled or evicted consumers. Whenever Consumed < Produced, lag grows continuously.',
    },
    {
      label: 'Lag (oldest unread)',
      value: `${lagLabel} (${fmtMsgs(m.lagMsgs)} msgs)`,
      tone: lagTone(m.ageS),
      hint: 'How stale the oldest unread event is after 10 minutes of this workload (age = a × 600 s, where a = 1 − consumer capacity ÷ busiest consumer load). Message count is total backlog = (produced − consumed) × 600 s.',
    },
    {
      label: 'Retention cliff',
      value: cliffLabel,
      tone: m.cliffS === null ? 'ok' : m.cliffS < 86_400 ? 'bad' : m.cliffS < 7 * 86_400 ? 'warn' : 'ok',
      hint: log
        ? 'Hard deadline (retention ÷ lag growth rate a) until the broker deletes unread segments, forcing auto.offset.reset into either massive duplicates or a silent data gap.'
        : 'Queue mode: unacknowledged messages expire once they hit the queue\'s max retention (14 days assumed, matching SQS).',
    },
    {
      label: 'Busiest consumer',
      value: `${fmtUtil(m.utilHot)} · ${m.C_eff} of ${m.C_live} active`,
      tone: m.C_eff === 0 || m.utilHot > 1 + 1e-9 ? 'bad' : m.utilHot >= 0.7 ? 'warn' : 'ok',
      hint: 'Utilisation of the single busiest consumer (hot-partition traffic ÷ single-thread capacity 1000 / cost ms). Above 100% means that consumer falls behind even if group average CPU looks low; active < live means extra consumers sit idle because C > P.',
    },
    {
      label: 'Last rebalance',
      value: crashed
        ? log
          ? `${pauseLabel} paused · ${fmtMsgs(m.backlogAdded)} msgs · catch-up ${m.spare > 1e-9 ? fmtDur(m.catchupS) : 'never (no headroom)'}`
          : `no rebalance · in-flight redelivered after ${K.QUEUE_VISIBILITY_S} s`
        : 'none',
      tone: !crashed || !log ? 'neutral' : p.rebalance === 'eager' ? (p.consumers >= 50 ? 'bad' : 'warn') : 'ok',
      hint: 'Impact of crashing one consumer: its partitions sit unread for session.timeout.ms (missed heartbeats) plus rebalance duration. Eager rebalancing also freezes all healthy consumers during the rebalance; Cooperative leaves healthy partitions running.',
    },
    {
      label: 'Duplicates / loss window',
      value: log && p.commit === 'before' ? `≤${fmtRate(m.dupOrLoss)} lost` : `≤${fmtRate(m.dupOrLoss)} dup`,
      tone: log && p.commit === 'before' ? 'bad' : 'warn',
      hint: log
        ? 'Worst-case records affected when a consumer crashes mid-batch (up to max.poll.records, or ~5 s of load under auto-commit). Commit-before loses them (at-most-once); commit-after redelivers them (at-least-once, requiring idempotent writes).'
        : 'Queue mode: up to one receive batch (10 in-flight messages) reappears for another worker after the 30 s visibility timeout.',
    },
    {
      label: 'At risk if leader dies',
      value: !log ? '0 (managed)' : m.rejected ? 'writes rejected' : fmtMsgs(m.atRiskPotential),
      tone: m.rejected ? 'bad' : m.atRiskPotential > 0 ? 'bad' : 'ok',
      hint: log
        ? `Acknowledged messages sitting only on the leader that would vanish if one broker died right now: (produce rate ÷ brokers) × unreplicated window (${fmtDur(m.exposureS)}). Click Broker cluster to simulate a leader crash (~${fmtDur(K.BROKER_DETECT_S + ((p.partitions / p.brokers) * K.ELECT_MS_PER_PART) / 1000)} failover pause).`
        : 'Managed multi-AZ queue: messages are persisted across zones before ack, so there is no producer-visible loss window.',
    },
    {
      label: 'Replay full window',
      value: m.replayS === null ? 'not possible (consumed = deleted)' : `${fmtDur(m.replayS)} · ${fmtTB(m.storageTB)}`,
      tone: m.replayS !== null && m.replayS > m.retentionS / 2 ? 'warn' : 'neutral',
      hint: 'Wall-clock time to rewind and re-read the entire retention window while live traffic keeps arriving: (produce rate × retention) ÷ spare consumer capacity. Storage is total disk across all 3 replicas (rate × msg size × RF × retention).',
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

export interface AgePoint {
  t: number;
  age: number;
}
export function ageSeries(m: Model): AgePoint[] {
  const pts: AgePoint[] = [];
  for (let i = 0; i < 60; i++) {
    const t = Math.round((i * K.HORIZON_S) / 59);
    pts.push({ t, age: Math.min(m.a * t, m.retentionS) });
  }
  return pts;
}

export type BarKind = 'ok' | 'warn' | 'bad' | 'idle' | 'stalled';
export interface Bar {
  id: string;
  load: number; // % of μ
  kind: BarKind;
}
export interface Bars {
  bars: Bar[];
  more: number;
  idle: number;
}
export const MAX_BARS = 48;

export function consumerBars(m: Model): Bars {
  const out: Bar[] = [];
  const mu = Math.max(m.mu, 1e-9);
  const total = m.C_live;
  for (let i = 0; i < Math.min(total, MAX_BARS); i++) {
    const active = i < m.C_eff;
    if (!active) {
      out.push({ id: `c${i + 1}`, load: 0, kind: 'idle' });
      continue;
    }
    const L = i === 0 ? m.L_hot : m.L_rest;
    const util = Math.min(L / mu, K.UTIL_MAX);
    const isStalled = m.stalled && i === (m.C_eff > 1 ? 1 : 0);
    out.push({
      id: `c${i + 1}`,
      load: util * 100,
      kind: m.loop || isStalled ? 'stalled' : util > 1 + 1e-9 ? 'bad' : util >= 0.7 ? 'warn' : 'ok',
    });
  }
  return { bars: out, more: Math.max(total - MAX_BARS, 0), idle: Math.max(m.C_live - m.C_eff, 0) };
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
    id: 'rpc-handler',
    label: '1-second RPC handler',
    blurb: '12 partitions, 1 s per message: 12 msgs/s of capacity vs 1,000 produced. Switch Model to Queue, C = 1000.',
    incident:
      'Uber 2021: a 1 s RPC handler needs 1,000 partitions to serve 1,000 events/s, which is what pushed them to a consumer proxy.',
    // A 1 s handler also needs a small poll batch: 500 × 1 s would exceed max.poll.interval and mask the partition cap.
    params: { costMs: 1000, maxPollRecords: 10 },
    state: { qps: 1_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'poison-walk',
    label: 'Poison pill walks the group',
    blurb: 'Retry forever, no DLQ, 60 s poll interval. Turn the DLQ on.',
    incident: 'Interview trap: a blocking retry never polls, so the poison message is evicted from consumer to consumer.',
    params: { consumers: 6, costMs: 1, poison: true, dlq: false, retries: UNLIMITED, maxPollIntervalS: 60 },
    state: { qps: 5_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'max-poll',
    label: 'Max-poll eviction livelock',
    blurb: '1,000 × 500 ms batch vs a 300 s interval: throughput 0. Lower max.poll.records to 100.',
    incident:
      'Cloudflare 2023 and a common Kafka outage: a batch slower than max.poll.interval.ms evicts the consumer, and the batch is redelivered.',
    params: { partitions: 48, consumers: 48, costMs: 500, maxPollRecords: 1000, maxPollIntervalS: 300, rebalance: 'eager' },
    state: { qps: 100, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'acks-isr',
    label: 'acks=all, ISR shrunk, leader lost',
    blurb: 'acks=all with min.insync.replicas=1 and ISR=1: 300,000 acked messages at risk. Set minISR to 2.',
    incident: 'LinkedIn-style silent loss and the "we set acks=all" trap: acks=all only waits for the in-sync replicas.',
    params: {
      partitions: 192,
      consumers: 192,
      brokers: 6,
      acks: 'all',
      minIsr: '1',
      outOfIsr: 2,
    },
    state: { qps: 60_000, failedNodeIds: ['brokers'], partitioned: false },
  },
];
