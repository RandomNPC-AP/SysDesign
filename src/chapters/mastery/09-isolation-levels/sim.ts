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
// Isolation Lab: closed-form steady-state model with a Poisson conflict approximation (spec §2). No randomness.

export type Engine = 'postgres' | 'mysql' | 'oracle' | 'crdb';
export type Workload = 'counter' | 'roster' | 'quota';
export type Level = 'rc' | 'si' | '2pl' | 'ssi';
export type Guard = 'none' | 'forupdate' | 'version' | 'atomic';
export type Detect = 'immediate' | '1s';
export type Horizon = 'none' | '1h' | '6h' | '24h' | '7d';

export interface SimParams {
  engine: Engine;
  workload: Workload;
  level: Level; // requested; coerced per engine in compute()
  guard: Guard;
  K: number;
  T: number;
  R: number;
  f: number; // percent
  predIndex: boolean;
  C: number;
  detect: Detect;
  horizon: Horizon;
  rowBytes: number;
  xidStartM: number;
}

export const DEFAULT_PARAMS: SimParams = {
  engine: 'postgres',
  workload: 'counter',
  level: 'rc',
  guard: 'none',
  K: 1_000,
  T: 50,
  R: 5,
  f: 30,
  predIndex: true,
  C: 10_000,
  detect: '1s',
  horizon: 'none',
  rowBytes: 200,
  xidStartM: 200,
};

export const QPS_STEPS = [10, 50, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000] as const;
export const QPS_CONTROL = { min: 10, max: 20_000, initial: 500 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 500, failedNodeIds: [], partitioned: false };

export const K_STEPS = [1, 10, 100, 1_000, 10_000] as const;
export const T_STEPS = [5, 20, 50, 200, 1_000, 5_000] as const;
export const R_STEPS = [0, 1, 3, 5, 10] as const;
export const F_STEPS = [5, 10, 30, 60, 100] as const;
export const C_STEPS = [1_000, 5_000, 10_000, 30_000] as const;
export const ROW_STEPS = [100, 200, 500, 2_000] as const;
export const XID_STEPS = [0, 100, 200, 1_000] as const;

export const K_CONST = {
  STMT_MS: 1,
  VISIT_US: 0.5,
  BASE_READ_MS: 0.2,
  WAIT_CAP_MS: 5_000,
  XID_LIMIT: 2_147_483_648,
  XID_STOP_MARGIN: 3_000_000,
  RHO_CAP: 0.999,
  AMP_CAP: 11,
  BLOAT_CAP_GB: 1e6,
  NO_CEIL: 1e12,
} as const;

const HORIZON_S: Record<Horizon, number> = { none: 0, '1h': 3600, '6h': 21_600, '24h': 86_400, '7d': 604_800 };
export const HORIZON_LABEL: Record<Horizon, string> = {
  none: 'None',
  '1h': '1 h report',
  '6h': '6 h export',
  '24h': '24 h',
  '7d': '7 d (idle in txn)',
};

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
  if (v >= 1000) return '>1000%';
  return `${v.toFixed(0)}%`;
}

export function fmtMs(ms: number, capped = false): string {
  const v = Math.max(0, finite(ms));
  if (capped || v >= 5000) return '>5 s (saturated)';
  if (v < 10) return `${v.toFixed(1)} ms`;
  return `${v.toFixed(0)} ms`;
}

export function fmtBytesGB(gb: number): string {
  const v = Math.max(0, finite(gb));
  if (v >= 1e6) return '>1 PB';
  if (v >= 1000) return `${(v / 1000).toFixed(1)} TB`;
  if (v >= 1) return `${v.toFixed(1)} GB`;
  return `${(v * 1000).toFixed(0)} MB`;
}

const tone3 = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// §2.5 step 1: engine mapping and coercion

export const ENGINE_LABEL: Record<Engine, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL InnoDB',
  oracle: 'Oracle',
  crdb: 'CockroachDB',
};

export const LEVEL_LABEL: Record<Level, string> = {
  rc: 'Read committed',
  si: 'Snapshot / RR',
  '2pl': 'Serializable (2PL)',
  ssi: 'Serializable (SSI)',
};

export function defaultLevel(e: Engine): Level {
  return e === 'mysql' ? 'si' : e === 'crdb' ? 'ssi' : 'rc';
}
export function defaultDetect(e: Engine): Detect {
  return e === 'postgres' ? '1s' : 'immediate';
}

export function coerce(engine: Engine, level: Level): { level: Level; event?: string } {
  if (level === 'rc') return { level };
  if (engine === 'postgres') {
    if (level === '2pl') return { level: 'ssi', event: 'PostgreSQL has no Serializable (2PL); using Serializable (SSI).' };
    return { level };
  }
  if (engine === 'mysql') {
    if (level === 'ssi') return { level: '2pl', event: 'MySQL InnoDB has no Serializable (SSI); using Serializable (2PL).' };
    return { level };
  }
  if (engine === 'oracle') {
    if (level === 'si') return { level };
    return { level: 'si', event: "Oracle's SERIALIZABLE is snapshot isolation and allows write skew." };
  }
  // crdb
  if (level === 'ssi') return { level };
  return { level: 'ssi', event: 'CockroachDB has no Snapshot / RR below Serializable; using Serializable (SSI).' };
}

export function levelName(engine: Engine, level: Level): string {
  if (level === 'rc') return 'READ COMMITTED';
  if (engine === 'postgres') return level === 'si' ? 'REPEATABLE READ = SI' : 'SERIALIZABLE (SSI)';
  if (engine === 'mysql') return level === 'si' ? 'REPEATABLE READ' : 'SERIALIZABLE (2PL)';
  if (engine === 'oracle') return 'SERIALIZABLE = SI';
  return 'SERIALIZABLE';
}

export const abortCode = (e: Engine) => (e === 'oracle' ? 'ORA-08177' : e === 'mysql' ? 'deadlock 1213' : e === 'crdb' ? '40001 retry' : '40001');

// ---------------------------------------------------------------------------
// §2.5 step 3: outcome table

export type Tag =
  | 'lost'
  | 'snapabort'
  | 'twopl'
  | 'ssi'
  | 'forupdate'
  | 'vcheck'
  | 'atomic'
  | 'skew'
  | 'phantom'
  | 'gap'
  | 'foraborts';

export interface Cell {
  anom: number;
  r: number;
  lock: 'none' | 'row' | 'range';
  h: number;
  dl: number;
  tag: Tag;
}

export function outcome(p: SimParams, level: Level, pc: number): Cell {
  const w = p.workload;
  const g = p.guard;
  const f = p.f / 100;
  const T = p.T;
  const mysql = p.engine === 'mysql';
  const snapLost = mysql;
  const none: Cell = { anom: 0, r: 0, lock: 'none', h: 0, dl: 0, tag: 'vcheck' };

  if (g === 'atomic') return { ...none, lock: 'row', h: K_CONST.STMT_MS, tag: 'atomic' };

  if (w === 'counter') {
    if (g === 'forupdate') return { ...none, lock: 'row', h: T, tag: 'forupdate' };
    if (g === 'version') return { ...none, r: pc, tag: 'vcheck' };
    if (level === 'rc') return { ...none, anom: pc, tag: 'lost' };
    if (level === 'si') return snapLost ? { ...none, anom: pc, tag: 'lost' } : { ...none, r: pc, tag: 'snapabort' };
    if (level === '2pl') return { ...none, lock: 'row', h: T, dl: pc / 2, tag: 'twopl' };
    return { ...none, r: pc, tag: 'ssi' };
  }

  if (w === 'roster') {
    if (g === 'forupdate') {
      const abort = level === 'si' && (p.engine === 'postgres' || p.engine === 'oracle') ? pc : 0;
      return { ...none, r: abort, lock: 'row', h: T, tag: abort > 0 ? 'foraborts' : 'forupdate' };
    }
    if (level === 'rc' || level === 'si') return { ...none, anom: pc * f, tag: g === 'version' ? 'vcheck' : 'skew' };
    if (level === '2pl') return { ...none, lock: 'row', h: T, dl: pc / 2, tag: 'twopl' };
    return { ...none, r: pc, tag: 'ssi' };
  }

  // quota
  if (level === 'ssi') return { ...none, r: pc, tag: 'ssi' };
  if (level === '2pl') return { ...none, lock: 'range', h: T, dl: pc / 2, tag: 'gap' };
  if (g === 'forupdate') {
    if (mysql && level === 'si') return { ...none, lock: 'range', h: T, dl: pc / 2, tag: 'gap' };
    return { ...none, anom: pc * f, lock: 'row', h: T, tag: 'phantom' };
  }
  return { ...none, anom: pc * f, tag: g === 'version' ? 'vcheck' : 'skew' };
}

// ---------------------------------------------------------------------------
// Model

export interface Model {
  params: SimParams;
  qps: number;
  level: Level;
  coerceEvent?: string;
  dbDown: boolean;
  vacuumFailed: boolean;
  reportKilled: boolean;
  cell: Cell;
  Kp: number;
  m: number;
  pc: number;
  amp: number;
  rTotal: number;
  dl: number;
  rhoRow: number;
  lockCeil: number;
  optCeil: number;
  waitP99: number;
  waitCapped: boolean;
  dlDelay: number;
  committed: number;
  failedToUser: number;
  attempts: number;
  dbUtil: number;
  wasted: number;
  anomaliesPerS: number;
  Hs: number;
  pinned: boolean;
  windowS: number;
  deadVers: number;
  bloatGB: number;
  chainL: number;
  hotReadMs: number;
  xidAge: number;
  etaDays: number;
  etaFreshDays: number;
  shutdown: boolean;
  events: string[];
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const qps = Math.max(0, s.qps);
  const dbDown = s.failedNodeIds.includes('db');
  const vacuumFailed = s.failedNodeIds.includes('vacuum');
  const reportKilled = s.failedNodeIds.includes('report');
  const co = coerce(p.engine, p.level);
  const level = co.level;
  const K = Math.max(p.K, 1);

  // Step 2: fixed point over retries
  const Kp = level === 'ssi' && p.engine === 'postgres' && !p.predIndex && p.workload !== 'counter' ? 1 : K;
  const pOf = (lam: number) => 1 - Math.exp(-Math.min((lam * (p.T / 1000)) / Math.max(Kp, 1), 50));
  const rOf = (pp: number) => {
    const c = outcome(p, level, pp);
    return Math.min(c.r + c.dl, 1);
  };
  const ampOf = (r: number) => (r >= 1 - 1e-9 ? p.R + 1 : Math.min((1 - Math.pow(r, p.R + 1)) / Math.max(1 - r, 1e-9), K_CONST.AMP_CAP));
  let lamA = qps;
  let amp = 1;
  for (let i = 0; i < 3; i++) {
    amp = ampOf(rOf(pOf(lamA)));
    lamA = qps * amp;
  }
  const pc = pOf(lamA);
  const m = Math.min((lamA * (p.T / 1000)) / Math.max(Kp, 1), 50);
  const cell = outcome(p, level, pc);
  const rTotal = Math.min(cell.r + cell.dl, 1);

  // Step 4
  const rhoRow = cell.lock === 'none' ? 0 : (qps * (cell.h / 1000)) / K;
  const lockCeil = cell.lock === 'none' ? K_CONST.NO_CEIL : (K * 1000) / Math.max(cell.h, 1e-9);
  let waitP99 = 0;
  let waitCapped = false;
  if (cell.lock !== 'none') {
    if (rhoRow < 1) {
      const waitMean = (cell.h * rhoRow) / Math.max(1 - rhoRow, 1e-9);
      waitP99 = Math.min(cell.h + waitMean * Math.log(100), K_CONST.WAIT_CAP_MS);
      waitCapped = waitP99 >= K_CONST.WAIT_CAP_MS;
    } else {
      waitP99 = K_CONST.WAIT_CAP_MS;
      waitCapped = true;
    }
  }
  const dlDelay = p.detect === 'immediate' ? 0 : 1000;
  const optCeil = rTotal > 0 ? (K * 1000) / Math.max(p.T, 1) : K_CONST.NO_CEIL;
  // One winner per key per window always commits: floor the raw figure at that (spec deviation).
  const committedRaw = rTotal > 0 ? Math.max(qps * (1 - Math.pow(rTotal, p.R + 1)), Math.min(qps, optCeil)) : qps;
  const committed = dbDown ? 0 : Math.min(committedRaw, lockCeil, optCeil, p.C);
  const failedToUser = Math.max(qps - committed, 0);
  const attempts = dbDown ? 0 : Math.min(qps * amp, 1e9);
  const dbUtil = Math.min(attempts / p.C, 10);
  const wasted = attempts > 0 ? clamp((attempts - committed) / attempts, 0, 1) : 0;
  const anomaliesPerS = committed * cell.anom;

  // Step 5
  const Hs = reportKilled ? 0 : HORIZON_S[p.horizon];
  const pinned = Hs > 0 || vacuumFailed;
  const windowS = Hs > 0 ? Hs : vacuumFailed ? 86_400 : 60;
  const deadVers = committed * windowS;
  const bloatGB = Math.min((deadVers * p.rowBytes) / 1e9, K_CONST.BLOAT_CAP_GB);
  const chainL = deadVers / K;
  const hotReadMs = Math.min(K_CONST.BASE_READ_MS + (chainL * K_CONST.VISIT_US) / 1000, K_CONST.WAIT_CAP_MS);
  const xidStart = p.xidStartM * 1e6;
  const xidAge = xidStart + committed * windowS;
  const limit = K_CONST.XID_LIMIT - K_CONST.XID_STOP_MARGIN;
  const etaDays = committed > 0 ? Math.min(Math.max(limit - xidAge, 0) / committed / 86_400, 1e6) : 1e6;
  const etaFreshDays = committed > 0 ? Math.min(Math.max(limit - xidStart, 0) / committed / 86_400, 1e6) : 1e6;
  const shutdown = p.engine === 'postgres' && pinned && xidAge >= limit && committed > 0;

  const mdl: Model = {
    params: p, qps, level, coerceEvent: co.event, dbDown, vacuumFailed, reportKilled, cell, Kp, m, pc, amp, rTotal, dl: cell.dl,
    rhoRow, lockCeil, optCeil, waitP99, waitCapped, dlDelay, committed, failedToUser, attempts, dbUtil, wasted, anomaliesPerS,
    Hs, pinned, windowS, deadVers, bloatGB, chainL, hotReadMs, xidAge, etaDays, etaFreshDays, shutdown, events: [],
  };
  buildEvents(mdl);
  return mdl;
}

// ---------------------------------------------------------------------------
// §2.8 Events

const WL_ANOM: Record<Workload, string> = { counter: 'lost updates', roster: 'invariant breaches', quota: 'over-quota inserts' };
const WL_SET: Record<Workload, string> = { counter: 'row', roster: 'on-call rows of the shift', quota: "tenant's project rows" };

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const c = m.cell;
  if (m.dbDown) {
    ev.push('Primary is down: no transaction can run.');
  }
  if (m.coerceEvent) ev.push(m.coerceEvent);
  if (m.dbDown) return;

  if (p.workload === 'counter' && c.tag === 'lost') {
    ev.push(
      `${fmtPct(m.pc)} of read-modify-write transactions overlap another on the same row within ${p.T} ms. Both read the same balance and the later write overwrites the earlier one: ${fmtRate(m.anomaliesPerS)} lost updates/s, no error anywhere. Use an atomic UPDATE, FOR UPDATE, or a version check.`,
    );
    if (p.engine === 'mysql' && m.level === 'si') {
      ev.push(
        'InnoDB REPEATABLE READ reads from a snapshot, but UPDATE uses the latest committed row and does not abort on a concurrent update. "Repeatable read" here still loses updates (Hermitage).',
      );
    }
  }
  if (p.workload === 'counter' && c.tag === 'snapabort') {
    ev.push(
      `Snapshot isolation aborts the second updater of a row (first-updater-wins): ${fmtPct(m.rTotal)} of attempts fail with a serialization error and must be retried from BEGIN. No updates are lost.`,
    );
  }
  if (p.workload !== 'counter' && c.anom > 0 && (c.tag === 'skew' || c.tag === 'vcheck')) {
    ev.push(
      `Write skew: both transactions read the same ${WL_SET[p.workload]} and each wrote a different row, so first-updater-wins never fires. ${fmtRate(m.anomaliesPerS)} ${WL_ANOM[p.workload]}/s (${p.f}% of overlapping requests were at the edge).`,
    );
    if (p.guard === 'version') {
      ev.push('The version check guards the row you write, but the conflict is on the rows you read. Breaches unchanged.');
    }
  }
  if (c.tag === 'phantom') {
    ev.push(
      `FOR UPDATE locked the tenant's existing projects, but the new project row did not exist yet: a phantom. Transactions now wait ${fmtMs(m.waitP99, m.waitCapped)} and still exceed the quota. Materialize the conflict on the tenant row or use SERIALIZABLE.`,
    );
  }
  if (c.tag === 'gap') {
    ev.push(
      `InnoDB locked the index gap, so the competing INSERT blocks. Gap locks don't conflict with each other, so two txns each hold the gap and then both try to insert: ${fmtPct(m.dl)} deadlock.`,
    );
  }
  if (c.tag === 'ssi') {
    ev.push(
      `SSI detected read/write dependency cycles and aborted ${fmtPct(m.rTotal)} of attempts.${p.workload !== 'counter' ? ` Only ${fmtPct(m.pc * (p.f / 100))} would actually have broken the invariant: SSI aborts on dangerous structures, not on values.` : ''}`,
    );
    if (p.engine === 'postgres' && !p.predIndex && p.workload !== 'counter') {
      ev.push(
        'No index on the predicate column: the scan took a relation-level SIREAD lock, so every concurrent writer to the table conflicts (effective K = 1).',
      );
    }
  }
  if (c.tag === 'twopl') {
    ev.push(
      `Serializable 2PL: both transactions took shared locks on read and then needed exclusive locks to write. ${fmtPct(m.dl)} deadlock; the victim waits ${m.dlDelay} ms for detection and retries.`,
    );
  }
  if (c.tag === 'foraborts') {
    ev.push(
      `FOR UPDATE serialized the pair, but under snapshot isolation the second locker finds the row changed after its wait and gets a serialization error: ${fmtPct(m.rTotal)} of attempts abort after waiting ${fmtMs(m.waitP99, m.waitCapped)}.`,
    );
  }
  if (m.rTotal > 0.5) {
    ev.push(
      `${p.K} hot row(s) and a ${p.T} ms window allow about ${fmtRate(m.optCeil)} winners/s. Retries multiply load ×${m.amp.toFixed(1)} and ${fmtRate(m.failedToUser)}/s requests still fail after ${p.R} retries. Stronger isolation can't fix this: shrink T or remove the hot row (atomic increment, split the counter).`,
    );
  }
  if (c.lock !== 'none' && m.rhoRow >= 1) {
    ev.push(
      `Each row is locked for ${c.h} ms per transaction and receives ${fmtRate(m.qps / Math.max(p.K, 1))}/s: the lock queue never drains. Ceiling ${fmtRate(m.lockCeil)} commits/s.`,
    );
  }
  if (p.T >= 1000) {
    ev.push(
      `The transaction is held open for ${p.T} ms (e.g. across an HTTP or LLM call). Contention and lock hold time scale with T; move the slow call outside the transaction.`,
    );
  }
  if (m.Hs > 0) {
    ev.push(
      `A snapshot opened ${HORIZON_LABEL[p.horizon]} ago is still open. Vacuum/purge cannot remove any version newer than it: ${fmtRate(m.deadVers)} dead versions (${fmtBytesGB(m.bloatGB)}); each hot row has ~${fmtRate(m.chainL)} versions and hot reads take ${fmtMs(m.hotReadMs)}.`,
    );
  }
  if (p.engine === 'postgres' && m.pinned && m.committed > 0 && !m.shutdown) {
    ev.push(
      `The oldest XID cannot be frozen while the snapshot is open. At ${fmtRate(m.committed)} write txns/s the database reaches wraparound protection in ${m.etaDays >= 1e6 ? 'n/a' : m.etaDays.toFixed(1)} days and then refuses writes (Sentry, July 2015).`,
    );
  }
  if (m.shutdown) {
    ev.push(
      `XID age reached the protection threshold: Postgres refuses new write transactions until a (single-user) vacuum completes. From a fresh snapshot the same write rate would take ${m.etaFreshDays.toFixed(1)} days.`,
    );
  }
  if (m.vacuumFailed) {
    ev.push('Autovacuum is disabled or cannot keep up: dead versions accumulate even without a long snapshot.');
  }
  if (m.dbUtil >= 1) {
    ev.push(`Retries pushed executions to ${fmtRate(m.attempts)}/s against a capacity of ${fmtRate(p.C)}/s.`);
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring (spec §2.1–2.2)

export const GROUPS: CanvasGroup[] = [{ id: 'primary', label: 'Database primary', x: 40, y: 4, w: 54, h: 90 }];

const lockLabel = (m: Model) =>
  m.cell.lock === 'none' ? (m.level === 'ssi' && m.params.engine !== 'mysql' ? 'SIREAD' : 'none') : m.cell.lock === 'range' ? 'next-key' : 'row locks';

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const horizonAge = m.pinned ? (m.Hs > 0 ? HORIZON_LABEL[p.horizon] : 'stalled') : '~1 min';
  return [
    { id: 'clients', label: 'Clients', kind: 'client', x: 6, y: 45, sublabel: `${fmtRate(m.qps)} txn/s`, failable: false },
    {
      id: 'app',
      label: 'App workers',
      kind: 'service',
      x: 24,
      y: 45,
      sublabel: `${p.guard === 'none' ? 'no guard' : p.guard === 'forupdate' ? 'FOR UPDATE' : p.guard === 'version' ? 'version check' : 'atomic'} · retries ≤ ${p.R}`,
      failable: false,
    },
    { id: 'db', label: `Primary (${ENGINE_LABEL[p.engine]})`, kind: 'db', x: 50, y: 45, sublabel: levelName(p.engine, m.level), failable: true },
    {
      id: 'locks',
      label: m.level === 'ssi' ? 'SSI tracker' : 'Lock manager',
      kind: 'service',
      x: 50,
      y: 14,
      sublabel: `${m.cell.lock === 'none' ? 'no' : fmtMs(m.waitP99, m.waitCapped)} wait · ${(m.rTotal * 100).toFixed(0)}% abort`,
      failable: false,
    },
    { id: 'rows', label: 'Hot rows', kind: 'storage', x: 80, y: 45, sublabel: `K = ${fmtRate(p.K)} · chain ${fmtRate(m.chainL)} versions`, failable: false },
    { id: 'vacuum', label: 'Autovacuum / purge', kind: 'service', x: 80, y: 80, sublabel: `horizon ${horizonAge}`, failable: true },
    {
      id: 'report',
      label: 'Analytics session',
      kind: 'client',
      x: 24,
      y: 82,
      sublabel: m.Hs > 0 ? `snapshot open ${HORIZON_LABEL[p.horizon]}` : 'none',
      failable: true,
    },
  ];
}

export function edgesFor(): CanvasEdge[] {
  return [
    { id: 'e-ca', from: 'clients', to: 'app' },
    { id: 'e-ad', from: 'app', to: 'db' },
    { id: 'e-dl', from: 'db', to: 'locks' },
    { id: 'e-dr', from: 'db', to: 'rows' },
    { id: 'e-vr', from: 'vacuum', to: 'rows', async: true },
    { id: 'e-rd', from: 'report', to: 'db' },
  ];
}

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const abortRate = m.rTotal;
  const locksH: NodeHealth = abortRate > 0.8 || m.rhoRow >= 1 ? 'critical' : abortRate > 0.2 || m.rhoRow > 0.8 ? 'degraded' : 'healthy';
  const dbH: NodeHealth = m.dbUtil >= 1 || m.shutdown ? 'critical' : m.dbUtil > 0.8 ? 'degraded' : 'healthy';
  const vacH: NodeHealth =
    m.pinned && p.engine === 'postgres' && m.etaDays < 7 ? 'critical' : m.pinned ? 'degraded' : 'healthy';
  const nodes: Record<string, Partial<NodeStatus>> = {
    clients: { health: m.failedToUser > 0 && !m.dbDown ? 'degraded' : 'healthy' },
    app: { health: m.amp > 1.05 ? 'degraded' : 'healthy' },
    db: { health: dbH, utilization: m.dbUtil, note: m.shutdown ? 'writes refused' : undefined },
    locks: { health: locksH, utilization: Math.min(Math.max(m.rhoRow, abortRate), 10) },
    rows: { health: m.anomaliesPerS > 0 ? 'critical' : m.hotReadMs > 10 ? 'degraded' : 'healthy', note: m.anomaliesPerS > 0 ? 'silently wrong' : undefined },
    vacuum: { health: vacH },
    report: { health: m.Hs > 0 ? 'degraded' : 'healthy' },
  };
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-ca': { state: 'active', label: `${fmtRate(m.qps)}/s` },
    'e-ad': { state: 'active', label: `${fmtRate(m.attempts)}/s attempts${m.amp > 1.05 ? ` ×${m.amp.toFixed(1)}` : ''}` },
    'e-dl': { state: 'active', label: lockLabel(m) },
    'e-dr': { state: 'active', label: `${fmtRate(m.committed)}/s commits · ${fmtRate(m.anomaliesPerS)}/s anomalies` },
    'e-vr': { state: 'active', label: m.pinned ? 'blocked by snapshot' : 'removing ≤ horizon' },
    'e-rd': m.Hs > 0 ? { state: 'active', label: `snapshot age ${HORIZON_LABEL[p.horizon]}` } : { state: 'idle' },
  };

  const perDay = m.anomaliesPerS * 86_400;
  const xidTone: MetricTone = p.engine !== 'postgres' ? 'neutral' : m.shutdown || m.etaDays < 7 ? (m.pinned ? 'bad' : 'ok') : m.etaDays < 30 ? (m.pinned ? 'warn' : 'ok') : 'ok';
  const xidValue =
    p.engine === 'postgres'
      ? m.shutdown
        ? `writes refused (fresh pin: ${m.etaFreshDays.toFixed(1)} d)`
        : m.pinned
          ? `age ${(m.xidAge / 1e6).toFixed(0)}M · shutdown in ${m.etaDays >= 1e6 ? 'n/a' : `${m.etaDays.toFixed(1)} d`}`
          : 'ok'
      : p.engine === 'mysql'
        ? 'n/a (no XID wraparound)'
        : p.engine === 'oracle'
          ? 'n/a'
          : 'n/a';
  const chainLabel =
    p.engine === 'mysql'
      ? 'undo history list'
      : p.engine === 'oracle'
        ? 'undo retention: long query risks ORA-01555'
        : p.engine === 'crdb'
          ? 'MVCC garbage until GC TTL; long txns hit retries'
          : 'versions';

  const metrics: CanvasMetric[] = [
    {
      label: 'Silent anomalies',
      value: `${fmtRate(m.anomaliesPerS)}/s · ${fmtRate(perDay)}/day (${WL_ANOM[p.workload]})`,
      tone: m.anomaliesPerS > 0 ? 'bad' : 'ok',
      hint: 'Corrupted writes that commit silently with zero errors (committed/s × per-txn anomaly probability). Each one breaks a balance, shift, or quota invariant.',
    },
    {
      label: 'Abort / retry rate',
      value: `${fmtPct(m.rTotal)} per attempt (incl. ${fmtPct(m.dl)} deadlocks)`,
      tone: tone3(m.rTotal, 0.05, 0.3),
      hint: 'Share of attempts rejected by conflict or deadlock: overlap p = 1 − e^(−λ·T/K), total abort rate r = min(abort + deadlock, 1). Retrying must re-run from BEGIN.',
    },
    {
      label: 'Committed',
      value: `${fmtRate(m.committed)}/s of ${fmtRate(m.qps)} · ${fmtRate(m.failedToUser)}/s failed`,
      tone: m.failedToUser === 0 ? 'ok' : m.failedToUser < 0.01 * m.qps ? 'warn' : 'bad',
      hint: 'Transactions that actually succeed per second, bounded by retry exhaustion qps·(1 − r^(R+1)), row-lock ceiling (K/h), optimistic window ceiling (K/T), and DB capacity C.',
    },
    {
      label: 'Lock wait p99',
      value: m.cell.lock === 'none' ? 'no locks' : fmtMs(m.waitP99, m.waitCapped),
      tone: m.cell.lock === 'none' ? 'ok' : m.waitP99 < 20 ? 'ok' : m.waitP99 < 200 ? 'warn' : 'bad',
      hint: 'Tail time a transaction waits behind other row/gap lockers (M/M/1 queue per hot row: h + h·ρ/(1−ρ)·ln 100 where ρ = qps·h/K, capped at 5 s when saturated).',
    },
    {
      label: 'DB load',
      value: `${fmtRate(m.attempts)}/s · ${m.dbUtil >= 1 ? '>100% (saturated)' : fmtPct(m.dbUtil)}${m.amp > 1.05 ? ` (×${m.amp.toFixed(1)})` : ''}`,
      tone: m.dbUtil < 0.7 ? 'ok' : m.dbUtil < 1 ? 'warn' : 'bad',
      hint: 'Total DB executions/s including retries vs capacity C. Each abort multiplies work by retry amplification (1 − r^(R+1)) / (1 − r).',
    },
    {
      label: 'Wasted work',
      value: `${fmtPct(m.wasted)} of executions`,
      tone: tone3(m.wasted, 0.05, 0.3),
      hint: 'Percentage of database executions thrown away on aborts or deadlocks: (attempts − commits) / attempts. High wasted work burns CPU without moving throughput.',
    },
    {
      label: 'Hot-row versions',
      value: `${fmtRate(m.chainL)} per row · ${fmtBytesGB(m.bloatGB)} dead · read ${fmtMs(m.hotReadMs)}`,
      tone: m.hotReadMs > 10 ? 'bad' : m.pinned ? 'warn' : 'ok',
      hint: `${chainLabel}: old row versions pinned behind the oldest snapshot (commits/s × window). Readers walk this chain, adding 0.5 µs per dead version on top of a 0.2 ms base read.`,
    },
    {
      label: p.engine === 'postgres' ? 'XID horizon (Postgres)' : 'XID horizon',
      value: xidValue,
      tone: xidTone,
      hint: 'Days before Postgres hits its 32-bit transaction-ID wraparound safety stop ((2^31 − 3M margin − current XID age) ÷ write rate) and refuses all writes. Postgres only.',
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
// §2.7 Timeline (static lookup from the outcome cell) and chart

export type StepTone = 'sky' | 'amber' | 'rose' | 'emerald';
export interface Step {
  text: string;
  tone: StepTone;
}
export interface Timeline {
  lanes: { name: string; steps: Step[] }[];
  caption: string;
}

export function timeline(m: Model): Timeline {
  const p = m.params;
  const code = abortCode(p.engine);
  const s = (text: string, tone: StepTone): Step => ({ text, tone });
  const wl = p.workload;
  const read = wl === 'counter' ? 'read balance = 100' : wl === 'roster' ? 'count on-call = 2' : 'count projects = 9';
  const write1 = wl === 'counter' ? 'write 90' : wl === 'roster' ? 'doctor A off call' : 'insert project #10';
  const write2 = wl === 'counter' ? 'write 90' : wl === 'roster' ? 'doctor B off call' : 'insert project #10';
  const tag = m.cell.tag;
  const plain = (n: string, a: Step[], b: Step[], caption: string): Timeline => ({
    lanes: [
      { name: 'T1', steps: a },
      { name: 'T2', steps: b },
    ],
    caption: `${n}: ${caption}`,
  });
  switch (tag) {
    case 'lost':
      return plain(
        'Lost update',
        [s(read, 'sky'), s('compute 90', 'sky'), s(write1, 'sky'), s('commit', 'emerald')],
        [s(read, 'sky'), s('compute 90', 'sky'), s('write 90 overwrites T1', 'rose'), s('commit: one decrement lost', 'rose')],
        'both read 100; two decrements of 10 leave 90, not 80',
      );
    case 'snapabort':
      return plain(
        'First updater wins',
        [s(read, 'sky'), s('compute 90', 'sky'), s(write1, 'sky'), s('commit', 'emerald')],
        [s(read, 'sky'), s('compute 90', 'sky'), s(`write fails: ${code}`, 'rose'), s('retry whole txn', 'amber')],
        'the second updater aborts and re-runs from BEGIN; nothing is lost',
      );
    case 'twopl':
      return plain(
        '2PL upgrade deadlock',
        [s('shared lock + read', 'sky'), s('wait: T2 holds shared', 'amber'), s('deadlock detected', 'rose'), s('victim retries', 'amber')],
        [s('shared lock + read', 'sky'), s('wait: T1 holds shared', 'amber'), s('write (exclusive)', 'sky'), s('commit', 'emerald')],
        `both want to upgrade; detection costs ${m.dlDelay} ms`,
      );
    case 'ssi':
      return plain(
        'SSI',
        [s(read, 'sky'), s(write1, 'sky'), s('commit', 'emerald'), s('', 'sky')],
        [s(read, 'sky'), s(write2, 'sky'), s(`commit fails: ${code}`, 'rose'), s('retry whole txn', 'amber')],
        'read/write dependency cycle: one of the pair is aborted at commit',
      );
    case 'forupdate':
      return plain(
        'FOR UPDATE',
        [s('lock row + read', 'sky'), s('compute', 'sky'), s(write1, 'sky'), s('commit, unlock', 'emerald')],
        [s('wait for row lock', 'amber'), s('read fresh value', 'sky'), s(write2, 'sky'), s('commit', 'emerald')],
        'T2 queues behind T1 for the whole window; nothing lost',
      );
    case 'foraborts':
      return plain(
        'FOR UPDATE under snapshot',
        [s('lock rows + read', 'sky'), s(write1, 'sky'), s('commit, unlock', 'emerald'), s('', 'sky')],
        [s('wait for row lock', 'amber'), s('row changed after snapshot', 'rose'), s(`abort: ${code}`, 'rose'), s('retry whole txn', 'amber')],
        'the second locker waits, then fails because its snapshot is stale',
      );
    case 'atomic':
      return plain(
        'Atomic statement',
        [s('UPDATE … WHERE guard', 'sky'), s('row lock ~1 ms', 'sky'), s('commit', 'emerald'), s('', 'sky')],
        [s('UPDATE … WHERE guard', 'sky'), s('wait ~1 ms', 'amber'), s('re-check guard, apply', 'sky'), s('commit', 'emerald')],
        'read and write happen in one statement under the row lock',
      );
    case 'phantom':
      return plain(
        'Phantom',
        [s('FOR UPDATE on 9 projects', 'sky'), s(write1, 'sky'), s('commit', 'emerald'), s('', 'sky')],
        [s('FOR UPDATE on 9 projects', 'sky'), s('no new row to lock', 'amber'), s('insert project #11', 'rose'), s('commit: over quota', 'rose')],
        'FOR UPDATE cannot lock a row that does not exist yet',
      );
    case 'gap':
      return plain(
        'Next-key gap lock',
        [s('gap lock on index range', 'sky'), s('insert waits for T2 gap', 'amber'), s('deadlock detected', 'rose'), s('victim retries', 'amber')],
        [s('gap lock on index range', 'sky'), s('insert waits for T1 gap', 'amber'), s('insert after T1 aborts', 'sky'), s('commit', 'emerald')],
        'gap locks do not conflict with each other, so both then block on insert',
      );
    case 'skew':
    case 'vcheck':
    default:
      if (m.cell.anom > 0 && wl !== 'counter') {
        return plain(
          'Write skew',
          [s(read, 'sky'), s(write1, 'sky'), s('commit', 'emerald'), s('', 'sky')],
          [s(read, 'sky'), s(write2, 'sky'), s('different row: no conflict', 'rose'), s('commit: invariant broken', 'rose')],
          p.guard === 'version' ? 'the version check is on the row written, not the rows read' : 'each writes a different row, so first-updater-wins never fires',
        );
      }
      return plain(
        'Version check',
        [s(read, 'sky'), s('compute', 'sky'), s('UPDATE … WHERE version = v', 'sky'), s('commit', 'emerald')],
        [s(read, 'sky'), s('compute', 'sky'), s('0 rows updated', m.rTotal > 0 ? 'rose' : 'sky'), s(m.rTotal > 0 ? 'retry whole txn' : 'commit', m.rTotal > 0 ? 'amber' : 'emerald')],
        'a stale version updates nothing; the app re-reads and retries',
      );
  }
}

export const SWEEP = [10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000] as const;

export interface SweepPoint {
  qps: number;
  anomalies: number;
  aborts: number;
  committed: number;
}

export function sweep(p: SimParams, s: CanvasSimState): SweepPoint[] {
  return SWEEP.map((q) => {
    const m = compute(p, { ...s, qps: q });
    return {
      qps: q,
      anomalies: Math.max(0.01, finite(m.anomaliesPerS)),
      aborts: Math.max(0.01, finite(q * m.rTotal)),
      committed: Math.max(0.01, finite(m.committed)),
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
    id: 'orm-rc',
    label: 'ORM read-modify-write on Read Committed',
    blurb: '500 txn/s on 100 rows, 50 ms window: lost updates with zero errors. Try Atomic, FOR UPDATE, Version check, or MySQL + Snapshot.',
    incident: 'SaaS default trap; ACIDRain-class gift-card and voucher overspend.',
    params: { engine: 'postgres', workload: 'counter', level: 'rc', guard: 'none', K: 100, T: 50 },
    state: st(500),
  },
  {
    id: 'oncall-si',
    label: 'On-call doctors under snapshot isolation',
    blurb: 'Version checks and REPEATABLE READ still let shifts go uncovered. Try SSI, FOR UPDATE, then Atomic.',
    incident: 'DDIA Ch 8 write skew: "we use REPEATABLE READ, so it is safe".',
    params: { engine: 'postgres', workload: 'roster', level: 'si', guard: 'version', K: 10, T: 200, f: 30 },
    state: st(20),
  },
  {
    id: 'serializable-hot',
    label: 'SERIALIZABLE on one hot row',
    blurb: 'A global counter at SSI: abort storm, about 50 commits/s. Try Atomic, then K = 100.',
    incident: '"Serializable everywhere" meets a single hot row.',
    params: { engine: 'postgres', workload: 'counter', level: 'ssi', guard: 'none', K: 1, T: 20, R: 5 },
    state: st(800),
  },
  {
    id: 'idle-in-txn',
    label: 'Forgotten idle-in-transaction',
    blurb: 'A 7-day snapshot pins the horizon: bloat, slow hot reads, XID wraparound. Click the analytics session to kill it.',
    incident: 'Sentry XID wraparound, July 2015.',
    params: { engine: 'postgres', workload: 'counter', level: 'rc', guard: 'atomic', K: 10_000, horizon: '7d', xidStartM: 200 },
    state: st(5_000),
  },
];
