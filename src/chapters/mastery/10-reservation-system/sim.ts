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
// On-Sale Lab: closed-form steady-state model of the on-sale peak (spec §2). No randomness.

export type Strategy = 'check' | 'version' | 'forupdate' | 'skip' | 'redis' | 'writer';
export type Selection = 'pick' | 'best';
export type Expiry = 'lazy' | 'sweeper' | 'ttl';
export type PartnerMode = 'none' | 'shared' | 'allot';

export interface SimParams {
  strategy: Strategy;
  selection: Selection;
  waitingRoom: boolean;
  ttlMin: number;
  N: number;
  hotPct: number;
  convPct: number;
  C: number;
  T: number;
  unique: boolean;
  lease: number;
  stall: number;
  idem: boolean;
  expiry: Expiry;
  sweepMin: number;
  W: number;
  partner: PartnerMode;
  L: number;
  buffer: number;
}

export const DEFAULT_PARAMS: SimParams = {
  strategy: 'version',
  selection: 'pick',
  waitingRoom: false,
  ttlMin: 10,
  N: 50_000,
  hotPct: 5,
  convPct: 60,
  C: 5_000,
  T: 50,
  unique: true,
  lease: 5_000,
  stall: 0,
  idem: true,
  expiry: 'lazy',
  sweepMin: 15,
  W: 2_000,
  partner: 'none',
  L: 60,
  buffer: 0,
};

export const QPS_CONTROL = { min: 100, max: 200_000, step: 100, initial: 5_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 5_000, failedNodeIds: [], partitioned: false };

export const TTL_STEPS = [2, 5, 10, 15, 30] as const;
export const N_STEPS = [5_000, 20_000, 50_000, 70_000] as const;
export const HOT_STEPS = [1, 5, 20, 100] as const;
export const CONV_STEPS = [20, 40, 60, 80, 95] as const;
export const C_STEPS = [1_000, 2_000, 5_000, 10_000, 20_000] as const;
export const T_STEPS = [5, 20, 50, 200, 1_000] as const;
export const LEASE_STEPS = [1_000, 5_000, 30_000] as const;
export const STALL_STEPS = [0, 500, 2_000, 8_000, 30_000] as const;
export const SWEEP_STEPS = [1, 5, 15, 60] as const;
export const W_STEPS = [100, 500, 1_000, 2_000, 5_000, 20_000] as const;
export const L_STEPS = [5, 60, 300, 900] as const;
export const BUF_STEPS = [0, 10, 50, 200] as const;

export const K = {
  BASE_DB_MS: 5,
  CLIENT_TIMEOUT_MS: 3000,
  R: 3,
  STALL_SHARE: 0.01,
  WRITER_CAP: 500,
  REDIS_MS: 1,
  BURST_S: 600,
  SALE_S: 3600,
  STORE_TTL_DELAY_S: 172_800,
  PARTNER_SHARE: 0.1,
  WAIT_CAP_MS: 5000,
  TIME_CAP_S: 172_800,
  AMP_CAP: 8,
  NO_CEIL: 1e12,
} as const;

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

export function fmtMs(ms: number, capped = false): string {
  const v = Math.max(0, finite(ms));
  if (capped || v >= K.WAIT_CAP_MS) return '>5 s (saturated)';
  if (v < 10) return `${v.toFixed(1)} ms`;
  return `${v.toFixed(0)} ms`;
}

export function fmtDur(s: number): string {
  const v = Math.max(0, finite(s));
  if (v >= K.TIME_CAP_S) return '>48 h';
  if (v < 1) return `${(v * 1000).toFixed(0)} ms`;
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} s`;
  if (v < 3600) return `${(v / 60).toFixed(v < 600 ? 1 : 0)} min`;
  return `${(v / 3600).toFixed(1)} h`;
}

const tone3 = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

export const STRATEGY_LABEL: Record<Strategy, string> = {
  check: 'Check then insert',
  version: 'Version check',
  forupdate: 'SELECT FOR UPDATE',
  skip: 'FOR UPDATE SKIP LOCKED',
  redis: 'Redis lock (lease)',
  writer: 'Single-writer queue',
};

// ---------------------------------------------------------------------------
// Model

export interface Model {
  params: SimParams;
  qps: number;
  roomFailed: boolean;
  lockFailed: boolean;
  dbDown: boolean;
  expirerFailed: boolean;
  lambdaIn: number;
  queued: number;
  queueWait: number;
  buyersNeeded: number;
  queuedForNothing: number;
  Kkeys: number;
  m: number;
  loss: number;
  amp: number;
  lambdaA: number;
  dbl: number;
  lateFail: number;
  pStall: number;
  attempts: number;
  dbIn: number;
  rho: number;
  served: number;
  dbLatMs: number;
  rhoRow: number;
  lockCeil: number;
  waitP99: number;
  waitCapped: boolean;
  rhoW: number;
  writerLagS: number;
  pTail: number;
  pTimeout: number;
  holdRate: number;
  ghost: number;
  dupHolds: number;
  dblRate: number;
  lateRate: number;
  paidRate: number;
  deadRate: number;
  delayS: number;
  resS: number;
  tFull: number;
  deadAtFull: number;
  waves: number;
  t99: number;
  doubleTotal: number;
  partnerRate: number;
  oversold: number;
  fenced: number;
  inCheckout: number;
  events: string[];
}

interface Eval {
  loss: number;
  lossRetry: number;
  m: number;
  amp: number;
  dbl: number;
  lateFail: number;
  pStall: number;
  attempts: number;
  dbIn: number;
  rho: number;
  served: number;
  dbLatMs: number;
  rhoRow: number;
  lockCeil: number;
  waitMean: number;
  waitP99: number;
  waitCapped: boolean;
  rhoW: number;
  pTail: number;
  pTimeout: number;
}

function evalAt(p: SimParams, lamA: number, Kkeys: number, lockFailed: boolean): Eval {
  const m = (lamA * (p.T / 1000)) / Kkeys;
  const s = m > 1e-9 ? (1 - Math.exp(-Math.min(m, 50))) / Math.min(m, 50) : 1;
  const bestFree = p.selection === 'best' && (p.strategy === 'skip' || p.strategy === 'writer');
  const loss = bestFree ? 0 : clamp(1 - s, 0, 1);
  // check-then-insert without a unique constraint: losers also "succeed" (double sale), so they never retry
  const lossRetry = p.strategy === 'check' && !p.unique ? 0 : loss;

  let dbl = 0;
  let lateFail = 0;
  let pStall = 0;
  if (p.strategy === 'check') dbl = p.unique ? 0 : loss;
  if (p.strategy === 'redis') {
    pStall = p.stall > p.lease ? K.STALL_SHARE * (1 - Math.exp(-Math.min((lamA * (p.stall - p.lease)) / 1000 / Kkeys, 50))) : 0;
    if (p.unique) lateFail = pStall;
    else dbl = pStall;
  }

  const attempts = Math.min(lamA, 1e9);
  const dbIn = p.strategy === 'writer' ? Math.min(attempts, K.WRITER_CAP) : attempts;
  const rho = dbIn / p.C;
  const served = rho > 1 ? 1 / rho : 1;
  const dbLatMs = rho < 1 ? Math.min(K.BASE_DB_MS / Math.max(1 - rho, 1e-9), K.WAIT_CAP_MS) : K.WAIT_CAP_MS;

  const rowLock = p.strategy === 'forupdate';
  const rhoRow = rowLock ? (lamA * (p.T / 1000)) / Kkeys : 0;
  const lockCeil = rowLock ? (Kkeys * 1000) / p.T : K.NO_CEIL;
  let waitMean = 0;
  let waitP99 = 0;
  let waitCapped = false;
  if (rowLock) {
    if (rhoRow < 1) {
      waitMean = (p.T * rhoRow) / Math.max(1 - rhoRow, 1e-9);
      waitP99 = Math.min(p.T + waitMean * Math.log(100), K.WAIT_CAP_MS);
      waitCapped = waitP99 >= K.WAIT_CAP_MS;
    } else {
      waitMean = K.WAIT_CAP_MS;
      waitP99 = K.WAIT_CAP_MS;
      waitCapped = true;
    }
  }
  const rhoW = p.strategy === 'writer' ? attempts / K.WRITER_CAP : 0;
  const latMean = dbLatMs + (rowLock ? waitMean : 0) + (p.strategy === 'redis' ? K.REDIS_MS : 0);
  const pTail = rho >= 1 || rhoRow >= 1 ? 0.5 : Math.min(Math.exp(-K.CLIENT_TIMEOUT_MS / Math.max(latMean, 1e-3)), 1);
  const lockLoss = rhoRow >= 1 ? 1 - Math.min(lockCeil / Math.max(lamA, 1e-9), 1) : 0;
  const pTimeoutRaw = Math.min(Math.max(1 - served, lockLoss) + pTail * (1 - (1 - served)), 1);
  const pTimeout = p.strategy === 'writer' || (p.strategy === 'redis' && lockFailed) ? 0 : pTimeoutRaw;

  const amp =
    lossRetry >= 1 - 1e-9
      ? K.R + 1
      : Math.min((1 - Math.pow(lossRetry, K.R + 1)) / Math.max(1 - lossRetry, 1e-9), K.AMP_CAP);

  return { loss, lossRetry, m, amp, dbl, lateFail, pStall, attempts, dbIn, rho, served, dbLatMs, rhoRow, lockCeil, waitMean, waitP99, waitCapped, rhoW, pTail, pTimeout };
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const qps = Math.max(0, s.qps);
  const roomFailed = s.failedNodeIds.includes('room');
  const lockFailed = s.failedNodeIds.includes('lock');
  const dbDown = s.failedNodeIds.includes('db');
  const expirerFailed = s.failedNodeIds.includes('expirer');

  // Step 1: admission
  const roomActive = p.waitingRoom && !roomFailed;
  const lambdaIn = roomActive ? Math.min(qps, p.W) : qps;
  const queued = roomActive && qps > p.W ? (qps - p.W) * K.BURST_S : 0;
  const queueWait = p.W > 0 ? Math.min(queued / p.W, K.TIME_CAP_S) : 0;
  const buyersNeeded = p.N / Math.max(p.convPct / 100, 0.01);
  const queuedForNothing = p.waitingRoom ? Math.max(qps * K.BURST_S - buyersNeeded, 0) : 0;

  // Step 2: contended keys, fixed point
  const c = p.convPct / 100;
  const Kkeys =
    p.selection === 'pick' ? Math.max((p.N * p.hotPct) / 100, 1) : p.strategy === 'skip' || p.strategy === 'writer' ? p.N : 1;
  let lamA = lambdaIn;
  let ev = evalAt(p, lamA, Kkeys, lockFailed);
  for (let i = 0; i < 3; i++) {
    const pt = i === 0 ? 0 : ev.pTimeout;
    lamA = Math.min(lambdaIn * ev.amp * (1 + pt), 1e9);
    ev = evalAt(p, lamA, Kkeys, lockFailed);
  }

  // Step 5: holds
  const redisDown = p.strategy === 'redis' && lockFailed;
  const winnersRaw = lambdaIn * (1 - Math.pow(ev.lossRetry, K.R + 1)) * ev.served;
  const writerCap = p.strategy === 'writer' ? K.WRITER_CAP : K.NO_CEIL;
  const holdRate = dbDown || redisDown ? 0 : Math.min(winnersRaw, ev.lockCeil, writerCap);
  const ghost = holdRate * ev.pTail;
  const dupHolds = p.idem ? 0 : ghost;
  const dblRate = holdRate * ev.dbl;
  const lateRate = holdRate * ev.lateFail;
  const paidRate = holdRate * c;
  const deadRate = holdRate * (1 - c) + dupHolds;
  const delayS =
    p.expiry === 'lazy'
      ? 0
      : expirerFailed
        ? K.SALE_S
        : p.expiry === 'sweeper'
          ? (p.sweepMin * 60) / 2
          : K.STORE_TTL_DELAY_S;
  const resS = p.ttlMin * 60 + delayS;
  const rate = holdRate + dupHolds;
  const tFull = rate > 1e-9 ? Math.min(p.N / rate, K.TIME_CAP_S) : K.TIME_CAP_S;
  const deadAtFull = Math.min(deadRate * Math.min(resS, tFull), p.N);
  const waves = Math.log(100) / Math.log(1 / Math.max(1 - c, 0.01));
  const t99 = Math.min(tFull + waves * resS, K.TIME_CAP_S);
  const doubleTotal = Math.min(dblRate * tFull, p.N);
  const inCheckout = Math.min(holdRate * c * Math.min(p.ttlMin * 60, tFull), p.N);

  // Step 6: partner
  const partnerRate = K.PARTNER_SHARE * paidRate;
  const oversold = p.partner === 'shared' ? Math.min(Math.max(partnerRate * p.L - p.buffer, 0), p.N) : 0;
  const fenced = p.partner === 'allot' ? 0.1 * p.N : 0;

  const writerLagS = ev.rhoW > 1 ? Math.min(((ev.attempts - K.WRITER_CAP) * K.BURST_S) / K.WRITER_CAP, K.TIME_CAP_S) : 0;

  const m: Model = {
    params: p, qps, roomFailed, lockFailed, dbDown, expirerFailed, lambdaIn, queued, queueWait, buyersNeeded, queuedForNothing,
    Kkeys, m: ev.m, loss: ev.loss, amp: ev.amp, lambdaA: lamA, dbl: ev.dbl, lateFail: ev.lateFail, pStall: ev.pStall,
    attempts: ev.attempts, dbIn: ev.dbIn, rho: ev.rho, served: ev.served, dbLatMs: ev.dbLatMs, rhoRow: ev.rhoRow,
    lockCeil: ev.lockCeil, waitP99: ev.waitP99, waitCapped: ev.waitCapped, rhoW: ev.rhoW, writerLagS, pTail: ev.pTail,
    pTimeout: ev.pTimeout, holdRate, ghost, dupHolds, dblRate, lateRate, paidRate, deadRate, delayS, resS, tFull,
    deadAtFull, waves, t99, doubleTotal, partnerRate, oversold, fenced, inCheckout, events: [],
  };
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const strat = p.strategy;
  if (m.dbDown) {
    ev.push('Inventory database is down: no reserve can commit.');
    return;
  }
  if (m.roomFailed && p.waitingRoom) {
    ev.push(`Waiting room down: it fails open, so the full ${fmtRate(m.qps)}/s reaches the reserve API.`);
  }
  if (strat === 'check' && !p.unique) {
    ev.push(
      `${fmtPct(m.loss)} of reserve attempts overlap another on the same seat within ${p.T} ms. Both read "open" and each inserted its own booking row, so no row lock or snapshot conflict fires (the phantom shape from M09): ${fmtRate(m.dblRate)} double bookings/s. Add a unique constraint on (event_id, seat_id) or write the seat row conditionally.`,
    );
  }
  if (strat === 'check' && p.unique) {
    ev.push(
      `The unique constraint rejects the second booking: ${fmtPct(m.loss)} of attempts fail with a unique violation and become "seat taken". Correct, but every loser did a full transaction first.`,
    );
  }
  if (p.selection === 'best' && strat !== 'skip' && strat !== 'writer') {
    ev.push(
      `Every buyer selects the same "next best" seat (ORDER BY rank LIMIT 1), so all ${fmtRate(m.lambdaIn)}/s contend on one row. ${strat === 'forupdate' ? 'They queue behind its lock; the winner commits, the rest re-check and find it held.' : 'All but one lose and retry.'} Ceiling ≈ ${fmtRate(1000 / p.T)} holds/s for ${fmtRate(p.N)} seats. Use FOR UPDATE SKIP LOCKED.`,
    );
  }
  if (p.selection === 'best' && strat === 'skip') {
    ev.push(
      `Each transaction skipped rows locked by others and took the next open seat: no waits, no conflicts, ${fmtRate(m.holdRate)} holds/s limited only by DB capacity.`,
    );
  }
  if (p.selection === 'pick' && m.loss > 0.05 && strat !== 'writer') {
    ev.push(
      `${p.hotPct}% of seats attract nearly all picks (K = ${fmtRate(m.Kkeys)}); at ${fmtRate(m.lambdaA)}/s each hot seat sees ${m.m.toFixed(2)} attempts per ${p.T} ms window: ${fmtPct(m.loss)} get "seat taken".`,
    );
  }
  if (strat === 'redis' && m.pStall > 0) {
    ev.push(
      `${K.STALL_SHARE * 100}% of lock holders stalled ${p.stall} ms, longer than the ${p.lease} ms lease. The key expired and a second buyer acquired the same seat's lock. ${p.unique ? `The unique constraint caught it: ${fmtRate(m.lateRate)}/s buyers lose the seat at payment.` : `${fmtRate(m.dblRate)} double bookings/s: the lock was the only guard.`} A lease lock is advisory without a fencing check at the database (M15).`,
    );
  }
  if (strat === 'redis' && m.lockFailed) {
    ev.push('Lock store down: every reserve that requires the lock fails, although the database is healthy. The lock added a failure domain without adding correctness.');
  }
  if (strat === 'writer') {
    ev.push(
      `One ordered consumer applies ${K.WRITER_CAP} commands/s for this event. ${m.rhoW > 1 ? `Offered ${fmtRate(m.attempts)}/s: backlog grows and buyers wait ${fmtDur(m.writerLagS)} for a "pending" reservation to resolve.` : 'No conflicts or locks; replies are asynchronous.'}`,
    );
  }
  if (strat === 'forupdate' && m.rhoRow >= 1) {
    ev.push(
      `Each contended seat row is locked ${p.T} ms per attempt and receives ${m.rhoRow.toFixed(1)} attempts per window: the lock queue never drains. Ceiling ${fmtRate(m.lockCeil)} holds/s.`,
    );
  }
  if (m.rho >= 1) {
    ev.push(
      `${fmtRate(m.attempts)}/s reserve attempts (×${m.amp.toFixed(1)} from seat-taken retries and timeouts) against ${fmtRate(p.C)}/s capacity: ${fmtPct(1 - m.served)} are never served and time out. Autoscaling the API adds contenders, not capacity.`,
    );
  }
  if (m.pTail > 0.001 && strat !== 'writer') {
    ev.push(
      p.idem
        ? "Timed-out retries return the original hold (idempotency key), so overload creates no duplicate holds."
        : `${fmtPct(m.pTail)} of reserves commit after the client's 3 s timeout. The client retries without an idempotency key and creates a second hold: ${fmtRate(m.dupHolds)}/s holds nobody will pay for.`,
    );
  }
  if (m.deadRate > 0) {
    ev.push(
      `${fmtRate(m.deadRate)}/s holds will never be paid (${((1 - p.convPct / 100) * 100).toFixed(0)}% abandonment${m.dupHolds > 0 ? ' plus duplicates' : ''}). They return after ${fmtDur(m.resS)}. At first sell-out ${fmtRate(m.deadAtFull)} seats (${fmtPct(m.deadAtFull / p.N)}) are in dead holds while fans see "sold out".`,
    );
  }
  if (p.expiry === 'sweeper') {
    ev.push(
      `Expired holds stay counted as unavailable until the sweeper deletes them: +${fmtDur(m.delayS)} per hold${m.expirerFailed ? ' (sweeper stopped)' : ''}. Put expires_at in the availability predicate (lazy expiry) and delete later.`,
    );
  }
  if (p.expiry === 'ttl') {
    ev.push('Expired holds stay counted as unavailable until the store deletes them. DynamoDB TTL deletes expired items "typically within a few days"; expired items still appear in reads until then.');
  }
  if (p.waitingRoom && !m.roomFailed) {
    ev.push(
      `Admitting ${fmtRate(p.W)}/s keeps the DB at ${fmtPct(m.rho)}. The burst queues ${fmtRate(m.queued)} people; the last waits ${fmtDur(m.queueWait)}.${m.queuedForNothing > 0 ? ` ${fmtRate(m.queuedForNothing)} people are queued beyond what the inventory can serve; tell them, or close the queue.` : ''}`,
    );
    if (p.W * m.amp > p.C) {
      ev.push(
        `The waiting room releases ${fmtRate(p.W)}/s, but with ×${m.amp.toFixed(1)} attempts per buyer the DB needs ${fmtRate(p.W * m.amp)}/s against ${fmtRate(p.C)}/s. Size W from the inventory write path, not web capacity.`,
      );
    }
  }
  if (p.partner === 'shared' && m.oversold > 0) {
    ev.push(
      `The partner sells from a copy that is ${p.L} s stale. At ${fmtRate(m.partnerRate)}/s partner sales, the last ${p.L} s before sell-out oversell ${fmtRate(m.oversold)} seats${p.buffer > 0 ? ` after a ${p.buffer}-seat stop-sell buffer` : ''}. Raise the buffer, shorten the sync, or switch to a fixed allotment.`,
    );
  }
  if (p.partner === 'allot') {
    ev.push(`A fixed allotment of ${fmtRate(m.fenced)} seats cannot oversell, but those seats are unavailable to direct buyers until the partner releases them at cut-off.`);
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring

export const GROUPS: CanvasGroup[] = [{ id: 'region', label: 'Single region', x: 30, y: 4, w: 66, h: 90 }];

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const expSub = p.expiry === 'lazy' ? 'lazy' : p.expiry === 'sweeper' ? `sweep every ${p.sweepMin} min` : 'store TTL (days)';
  const nodes: CanvasNode[] = [
    { id: 'fans', label: 'Fans + bots', kind: 'client', x: 5, y: 45, sublabel: `${fmtRate(m.qps)}/s at open`, failable: false },
    {
      id: 'room',
      label: 'Waiting room (edge)',
      kind: 'lb',
      x: 21,
      y: 45,
      sublabel: p.waitingRoom ? `release ${fmtRate(p.W)}/s` : 'off (pass-through)',
      failable: true,
    },
    { id: 'api', label: 'Reserve API', kind: 'service', x: 39, y: 45, sublabel: `${STRATEGY_LABEL[p.strategy]} · ${p.selection === 'pick' ? 'pick' : 'best available'}`, failable: false },
    {
      id: 'lock',
      label: 'Redis lock',
      kind: 'cache',
      x: 39,
      y: 14,
      sublabel: p.strategy === 'redis' ? `lease ${p.lease} ms` : 'idle (not Redis)',
      failable: true,
    },
    {
      id: 'writer',
      label: 'Single-writer queue',
      kind: 'queue',
      x: 39,
      y: 80,
      sublabel: p.strategy === 'writer' ? `≤ ${K.WRITER_CAP}/s per event` : 'idle (not writer)',
      failable: false,
    },
    { id: 'db', label: 'Inventory DB (primary)', kind: 'db', x: 62, y: 45, sublabel: `${fmtRate(p.N)} seats · ${fmtPct(m.rho)}`, failable: true },
    { id: 'expirer', label: 'Hold expiry', kind: 'service', x: 84, y: 80, sublabel: expSub, failable: true },
    { id: 'psp', label: 'Payment', kind: 'external', x: 84, y: 45, sublabel: `${p.convPct}% of holds pay`, failable: false },
  ];
  if (p.partner !== 'none') {
    nodes.push({
      id: 'partner',
      label: 'Partner channel (OTA)',
      kind: 'external',
      x: 84,
      y: 14,
      sublabel: p.partner === 'shared' ? `sync ${p.L} s` : 'allotment 10%',
      failable: false,
    });
  } else {
    nodes.push({ id: 'partner', label: 'Partner channel (OTA)', kind: 'external', x: 84, y: 14, sublabel: 'none', failable: false });
  }
  return nodes;
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-fr', from: 'fans', to: 'room' },
    { id: 'e-ra', from: 'room', to: 'api' },
    { id: 'e-al', from: 'api', to: 'lock' },
    { id: 'e-aw', from: 'api', to: 'writer', async: true },
    { id: 'e-ad', from: 'api', to: 'db' },
    { id: 'e-wd', from: 'writer', to: 'db' },
    { id: 'e-dp', from: 'db', to: 'psp' },
    { id: 'e-ed', from: 'expirer', to: 'db', async: true },
    { id: 'e-pd', from: 'partner', to: 'db', async: true },
  ];
}

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const writer = p.strategy === 'writer';
  const redis = p.strategy === 'redis';
  const dbH: NodeHealth = m.rho >= 1 ? 'critical' : m.rho > 0.8 ? 'degraded' : 'healthy';
  const nodes: Record<string, Partial<NodeStatus>> = {
    fans: { health: 'healthy' },
    room: { health: p.waitingRoom && m.queueWait > 3600 ? 'degraded' : 'healthy', note: m.roomFailed && p.waitingRoom ? 'failed open' : undefined },
    api: { health: m.dblRate > 0 || m.oversold > 0 ? 'critical' : m.pTimeout > 0.2 ? 'degraded' : 'healthy', note: m.dblRate > 0 ? 'double sales' : undefined },
    lock: { health: redis && m.pStall > 0 ? 'degraded' : 'healthy' },
    writer: { health: writer && m.rhoW > 1 ? 'degraded' : 'healthy', utilization: writer ? Math.min(m.rhoW, 10) : undefined },
    db: { health: dbH, utilization: Math.min(m.rho, 10) },
    expirer: { health: m.delayS > p.ttlMin * 60 ? 'degraded' : 'healthy' },
    psp: { health: 'healthy' },
    partner: { health: m.oversold > 0 ? 'critical' : 'healthy' },
  };
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-fr': { state: 'active', label: `${fmtRate(m.qps)}/s` },
    'e-ra': { state: 'active', label: `${fmtRate(m.lambdaIn)}/s admitted${p.waitingRoom ? ` (${fmtDur(m.queueWait)} wait)` : ''}` },
    'e-al': redis ? { state: 'active', label: `${fmtRate(m.attempts)}/s SET NX` } : { state: 'idle' },
    'e-aw': writer ? { state: 'active', label: `${fmtRate(m.attempts)}/s commands` } : { state: 'idle' },
    'e-ad': writer ? { state: 'idle' } : { state: 'active', label: `${fmtRate(m.attempts)}/s attempts${m.amp > 1.05 ? ` ×${m.amp.toFixed(1)}` : ''}` },
    'e-wd': writer ? { state: 'active', label: `${fmtRate(Math.min(m.attempts, K.WRITER_CAP))}/s` } : { state: 'idle' },
    'e-dp': { state: 'active', label: `${fmtRate(m.holdRate)}/s holds` },
    'e-ed': { state: 'active', label: `${fmtRate(m.deadRate)}/s dead holds · back after ${fmtDur(m.resS)}` },
    'e-pd': p.partner === 'none' ? { state: 'idle' } : { state: 'active', label: p.partner === 'shared' ? `sync every ${p.L} s` : 'allotment' },
  };

  const outcomeValue = `${fmtRate(m.holdRate)}/s held · ${fmtPct(m.loss)} seat-taken · ${fmtRate(m.lateRate)}/s lost at payment`;
  const lockValue = writer ? `${fmtDur(m.writerLagS)} pending` : p.strategy === 'forupdate' ? fmtMs(m.waitP99, m.waitCapped) : 'no locks';
  const lockTone: MetricTone = writer
    ? tone3(m.writerLagS, 1, 60)
    : p.strategy === 'forupdate'
      ? m.waitP99 < 100
        ? 'ok'
        : m.waitP99 < 1000
          ? 'warn'
          : 'bad'
      : 'ok';
  const dead = m.deadAtFull / Math.max(p.N, 1);
  const metrics: CanvasMetric[] = [
    {
      label: 'Double bookings',
      value: `${fmtRate(m.dblRate)}/s · ${fmtRate(m.doubleTotal)} by sell-out${m.oversold > 0 ? ` · ${fmtRate(m.oversold)} oversold via partner` : ''}`,
      tone: m.dblRate > 0 || m.oversold > 0 ? 'bad' : 'ok',
      hint: 'Seats sold to more than one buyer. Direct double sales = holds/s × P(double sale) when no DB guard blocks concurrent writes or Redis leases overrun; partner oversold = partner sales rate × sync lag − stop-sell buffer.',
    },
    { label: 'Reserve outcomes', value: outcomeValue, tone: m.loss < 0.05 ? 'ok' : m.loss < 0.5 ? 'warn' : 'bad', hint: 'Share of buyers who lose a race on a contended seat and see "seat taken" (plus buyers who lose a seat at payment after a Redis lease overrun caught by a DB unique index). Formula: loss = 1 − (1 − e^(−m))/m where m = λ·T/K is attempts per seat per transaction window.' },
    {
      label: 'DB load',
      value: `${fmtRate(m.attempts)}/s · ${m.rho >= 1 ? '>100% (saturated)' : fmtPct(m.rho)}${m.amp > 1.05 ? ` (×${m.amp.toFixed(1)})` : ''}`,
      tone: m.rho < 0.7 ? 'ok' : m.rho < 1 ? 'warn' : 'bad',
      hint: 'Total DB reserve transactions/s after seat-taken retries and 3 s timeout retries. Load = attempts ÷ DB capacity C; once ≥100%, requests queue and time out even if you add more API pods.',
    },
    { label: 'Lock wait p99 / queue lag', value: lockValue, tone: lockTone, hint: 'Time buyers wait behind other transactions on the same row (FOR UPDATE head-row convoy, modeled as M/M/1: T + wait·ln 100, capped at >5 s) or async "pending" backlog delay behind a single-writer queue (backlog ÷ 500 commands/s).' },
    {
      label: 'Client timeouts',
      value: `${fmtPct(m.pTimeout)} · ${fmtRate(m.dupHolds)}/s duplicate holds`,
      tone: m.pTimeout === 0 && m.dupHolds === 0 ? 'ok' : m.pTimeout < 0.01 && m.dupHolds === 0 ? 'warn' : 'bad',
      hint: 'Fraction of reserve calls slower than the 3 s client timeout that trigger an automatic retry. Without an API idempotency key, a late-committing first call plus its retry creates a ghost duplicate hold nobody pays for.',
    },
    {
      label: 'Dead holds at sell-out',
      value: m.dbDown ? 'n/a (DB down)' : `${fmtRate(m.deadAtFull)} seats (${fmtPct(dead)}) · back after ${fmtDur(m.resS)}`,
      tone: m.delayS > p.ttlMin * 60 ? 'bad' : m.delayS === 0 && dead < 0.2 ? 'ok' : 'warn',
      hint: 'Seats trapped in abandoned carts or duplicate holds when inventory first appears sold out. Formula: dead holds = hold rate × (1 − conversion c) × (TTL + expiry delay); lazy expiry makes expiry delay = 0.',
    },
    {
      label: 'Time to sell',
      value: m.dbDown ? 'n/a (DB down)' : `first sold-out ${fmtDur(m.tFull)} · 99% sold ${fmtDur(m.t99)}`,
      tone: m.t99 < 3600 ? 'ok' : m.t99 < 21_600 ? 'warn' : 'bad',
      hint: 'First sold-out = N ÷ hold rate (when all seats are initially held, including abandoned carts). Time to 99% actually sold adds k = ln 100 / ln(1/(1 − c)) release waves × (TTL + expiry delay) as abandoned holds return.',
    },
    {
      label: 'Waiting room',
      value: p.waitingRoom ? `wait ${fmtDur(m.queueWait)} · ${fmtRate(m.queuedForNothing)} queued past inventory` : 'off',
      tone: !p.waitingRoom ? 'neutral' : m.queueWait > 3600 || m.queuedForNothing > 10 * p.N ? 'bad' : m.queueWait > 900 ? 'warn' : 'ok',
      hint: 'Estimated queue wait for the last fan in the 10-min burst: (arrival λ − release W) × 600 s ÷ W. Queued past inventory = total burst arrivals − N ÷ c (people waiting for seats that cannot possibly reach them).'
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
// §2.7 Seat-state strip and sweep

export interface Strip {
  paid: number;
  dead: number;
  doubled: number;
  open: number;
}

export function strip(m: Model): Strip {
  const N = Math.max(m.params.N, 1);
  const paid = clamp(m.inCheckout, 0, N);
  const dead = clamp(m.deadAtFull, 0, N - paid);
  const doubled = clamp(m.doubleTotal + m.oversold, 0, N - paid - dead);
  const open = Math.max(N - paid - dead - doubled, 0);
  return { paid, dead, doubled, open };
}

export const SWEEP = [100, 500, 2_000, 5_000, 20_000, 50_000, 100_000, 200_000] as const;

export interface SweepPoint {
  qps: number;
  holds: number;
  doubles: number;
  dups: number;
  dbUtil: number;
}

export function sweep(p: SimParams, s: CanvasSimState): SweepPoint[] {
  return SWEEP.map((q) => {
    const m = compute(p, { ...s, qps: q });
    return {
      qps: q,
      holds: Math.max(0.01, finite(m.holdRate)),
      doubles: Math.max(0.01, finite(m.dblRate)),
      dups: Math.max(0.01, finite(m.dupHolds)),
      dbUtil: Math.max(0.01, Math.min(finite(m.rho) * 100, 1000)),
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
  params: Partial<SimParams>;
  state: CanvasSimState;
}

const st = (qps: number): CanvasSimState => ({ qps, failedNodeIds: [], partitioned: false });

export const PRESETS: FailurePreset[] = [
  {
    id: 'eras',
    label: 'Eras Tour on-sale without admission control',
    blurb: '100k buyers/s, FOR UPDATE, no idempotency key, no waiting room: DB saturated, dead holds. Turn the waiting room on, then ask who is queued for nothing.',
    incident: 'Ticketmaster, 15 Nov 2022: 3.5B system requests, 4× the previous peak, about 15% of interactions with issues.',
    params: { strategy: 'forupdate', selection: 'pick', waitingRoom: false, ttlMin: 10, N: 50_000, hotPct: 5, C: 5_000, idem: false },
    state: st(100_000),
  },
  {
    id: 'best-head-row',
    label: 'Best-available behind one row lock',
    blurb: 'ORDER BY rank LIMIT 1 FOR UPDATE: every buyer fights for one row. Switch to SKIP LOCKED.',
    incident: 'SaaS trap: best-available as a head-row convoy.',
    params: { strategy: 'forupdate', selection: 'best', waitingRoom: true, W: 2_000, T: 50 },
    state: st(50_000),
  },
  {
    id: 'redis-stall',
    label: 'Redis lock held across the payment call',
    blurb: 'Lease 5 s, holder stalls 8 s, no unique constraint: double sales. Turn the unique constraint on, then switch to Version check.',
    incident: 'Lease-lock trap (DDIA Ch 9 process pauses; fencing is M15).',
    params: { strategy: 'redis', selection: 'pick', waitingRoom: true, W: 2_000, lease: 5_000, stall: 8_000, unique: false },
    state: st(50_000),
  },
  {
    id: 'hourly-sweeper',
    label: 'Hourly hold sweeper',
    blurb: 'Availability = no hold row, hourly cron: abandoned holds strand seats. Switch expiry to Lazy.',
    incident: 'Hold lifecycle trap (RFC flaw hold-cleanup-cron).',
    params: { strategy: 'skip', selection: 'best', waitingRoom: true, W: 2_000, ttlMin: 10, convPct: 40, expiry: 'sweeper', sweepMin: 60 },
    state: st(20_000),
  },
];
