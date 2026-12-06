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
// ID Lab: closed-form model of one steady state plus one clock event (spec §2). No randomness.

export type Scheme = 'snowflake' | 'uuidv4' | 'uuidv7' | 'sequence' | 'hlc';
export type ClockEvent = 'none' | 'stepBack' | 'leap' | 'jump';
export type Rollback = 'trust' | 'wait' | 'refuse' | 'logical';
export type Assignment = 'static' | 'lease' | 'random' | 'cloned';
export type DurationClock = 'monotonic' | 'wall';
export type TimeSource = 'ntp' | 'smeared' | 'mixed';

export interface SimParams {
  scheme: Scheme;
  skewMs: number;
  event: ClockEvent;
  rollback: Rollback;
  // generators
  N: number;
  assignment: Assignment;
  workerBits: number;
  seqBits: number;
  v7Counter: boolean;
  durationClock: DurationClock;
  // clocks & ordering
  timeSource: TimeSource;
  gapMs: number;
  propagate: boolean;
  guardMs: number; // 0 = none
  // sequence & index
  rttMs: number;
  block: number;
  pool: number;
  rows: number;
  bufferGB: number;
}

export const DEFAULT_PARAMS: SimParams = {
  scheme: 'snowflake',
  skewMs: 10,
  event: 'none',
  rollback: 'wait',
  N: 3,
  assignment: 'lease',
  workerBits: 10,
  seqBits: 12,
  v7Counter: true,
  durationClock: 'monotonic',
  timeSource: 'ntp',
  gapMs: 20,
  propagate: true,
  guardMs: 500,
  rttMs: 0.5,
  block: 1,
  pool: 32,
  rows: 100_000_000,
  bufferGB: 8,
};

export const QPS_STEPS = [100, 1_000, 5_000, 20_000, 100_000, 500_000, 2_000_000] as const;
export const QPS_CONTROL = { min: 100, max: 2_000_000, step: 100, initial: 20_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: 20_000, failedNodeIds: [], partitioned: false };

export const SKEW_STEPS = [0, 1, 10, 50, 250, 1_000, 60_000] as const;
export const N_STEPS = [3, 10, 30, 120, 500, 1024] as const;
export const WORKER_BITS_STEPS = [5, 8, 10, 13] as const;
export const SEQ_BITS_STEPS = [8, 10, 12, 16] as const;
export const GAP_STEPS = [1, 5, 20, 100, 1_000] as const;
export const GUARD_STEPS = [0, 250, 500] as const;
export const RTT_STEPS = [0.5, 2, 20, 80] as const;
export const BLOCK_STEPS = [1, 10, 100, 1_000, 10_000] as const;
export const POOL_STEPS = [8, 32, 128] as const;
export const ROWS_STEPS = [1e6, 1e7, 1e8, 1e9, 2e9, 1e10] as const;
export const BUFFER_STEPS = [1, 4, 8, 32, 128] as const;

/** Indicative constants (spec §2.5). */
export const K = {
  PAGE_B: 8192,
  CHECKPOINT_S: 300,
  ENTRY_OVH_B: 12,
  FILL_SEQ: 0.9,
  FILL_RAND: 0.69,
  SEQ_MAX_NEXTVAL: 200_000,
  DB_SERVICE_MS: 0.1,
  REQ_LATENCY_S: 0.05,
  STEP_BACK_S: 2,
  LEAP_S: 1,
  JUMP_S: 3600,
  JUMP_RUN_S: 600,
  HLC_LOGICAL_MAX: 65_535,
  DUP_MAX: 1e12,
  TIME_MAX_S: 2_592_000,
  EPS: 1e-9,
  READ_MAX: 1e8,
  WRITE_MAX: 1e6,
} as const;

// ---------------------------------------------------------------------------
// Helpers

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e12) return `${(v / 1e12).toFixed(1)}T`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  if (v >= 10) return v.toFixed(0);
  return v === 0 ? '0' : v.toFixed(1);
}

export function fmtCount(n: number): string {
  const v = Math.max(0, finite(n, K.DUP_MAX));
  if (v >= K.DUP_MAX) return '>1T (saturated)';
  return fmtRate(v);
}

export function fmtDur(s: number): string {
  const v = Math.max(0, finite(s, K.TIME_MAX_S));
  if (v >= K.TIME_MAX_S) return '>30 d (saturated)';
  if (v === 0) return '0 s';
  if (v < 1) return `${(v * 1000).toFixed(0)} ms`;
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} s`;
  if (v < 3600) return `${(v / 60).toFixed(1)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}

export function fmtMs(ms: number): string {
  const v = Math.max(0, finite(ms));
  if (v >= 1000) return fmtDur(v / 1000);
  if (v >= 10) return `${v.toFixed(0)} ms`;
  return `${v.toFixed(v < 1 ? 2 : 1)} ms`;
}

export function fmtPct(f: number): string {
  const v = clamp(finite(f), 0, 1) * 100;
  if (v === 0) return '0%';
  if (v < 0.01) return '<0.01%';
  if (v < 1) return `${v.toFixed(2)}%`;
  if (v < 10) return `${v.toFixed(1)}%`;
  return `${v.toFixed(0)}%`;
}

export const fmtGB = (gb: number) => (gb >= 100 ? gb.toFixed(0) : gb.toFixed(1));
export const fmtRows = (n: number) => (n >= 1e9 ? `${n / 1e9}B` : `${n / 1e6}M`);

export const SCHEME_NAME: Record<Scheme, string> = {
  snowflake: 'Snowflake',
  uuidv4: 'UUIDv4',
  uuidv7: 'UUIDv7',
  sequence: 'DB sequence',
  hlc: 'HLC',
};
const SCHEMES: Scheme[] = ['snowflake', 'uuidv4', 'uuidv7', 'sequence', 'hlc'];

// ---------------------------------------------------------------------------
// Index locality (spec step 6), reusable per scheme for chart 2

export interface IndexCost {
  keyB: number;
  entryB: number;
  fill: number;
  indexB: number;
  indexGB: number;
  pages: number;
  missRate: number;
  readIOPS: number;
  writeMBs: number;
  fpwMBs: number;
  ioAmp: number;
}

export function indexCost(p: SimParams, qps: number, scheme: Scheme): IndexCost {
  const keyB = scheme === 'uuidv4' || scheme === 'uuidv7' || scheme === 'hlc' ? 16 : 8;
  const entryB = keyB + K.ENTRY_OVH_B;
  const random = scheme === 'uuidv4';
  const fill = random ? K.FILL_RAND : K.FILL_SEQ;
  const indexB = (p.rows * entryB) / fill;
  const pages = indexB / K.PAGE_B;
  const missRate = random ? Math.max(0, 1 - (p.bufferGB * 2 ** 30) / Math.max(indexB, 1)) : 0;
  const readIOPS = Math.min(qps * missRate, K.READ_MAX);
  const dirtied = random
    ? Math.min(pages, qps * K.CHECKPOINT_S)
    : (qps * K.CHECKPOINT_S * entryB) / (K.PAGE_B * fill);
  const writeMBs = Math.min((dirtied * K.PAGE_B) / K.CHECKPOINT_S / 1e6, K.WRITE_MAX);
  const fpwMBs = writeMBs;
  const ioAmp = writeMBs / Math.max((qps * entryB) / 1e6, K.EPS);
  return { keyB, entryB, fill, indexB, indexGB: indexB / 1e9, pages, missRate, readIOPS, writeMBs, fpwMBs, ioAmp };
}

// ---------------------------------------------------------------------------
// Model

export interface Model {
  params: SimParams;
  qps: number;
  failedGens: number;
  seqDown: boolean;
  Nlive: number;
  rNode: number;
  k: number;
  // capacity
  ceiling: number;
  ceilingLabel: string;
  util: number;
  throttled: number;
  p99Ms: number;
  gapsOnCrash: number;
  surviveS: number;
  blockLifeMs: number;
  // worker ids
  collProb: number;
  dupWorkerS: number;
  staticOverflow: boolean;
  // clock event
  D: number;
  affected: number;
  skewExtra: number;
  dupClock: number;
  stallS: number;
  idsDelayed: number;
  idsFailed: number;
  idsOutOfOrder: number;
  aheadBy: number;
  cPeak: number;
  hlcOverflow: boolean;
  hlcEjected: boolean;
  negDurations: number;
  hugeDurations: number;
  // ordering
  pInv: number;
  window: number; // ms
  // index
  idx: IndexCost;
  seqWriteMBs: number;
  events: string[];
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const qps = Math.max(0, s.qps);
  const EPS = K.EPS;
  const failedGens = ['gen-a', 'gen-b', 'gen-c'].filter((id) => s.failedNodeIds.includes(id)).length;
  const seqDown = s.failedNodeIds.includes('seq');
  const Nlive = Math.max(Math.round(p.N - (failedGens * p.N) / 3), 0);
  const rNode = Nlive > 0 ? qps / Nlive : 0;
  const k = rNode / 1000;
  const scheme = p.scheme;

  // Step 2: capacity and latency
  const seqCap = 2 ** p.seqBits * 1000;
  let ceiling: number;
  let ceilingLabel: string;
  let p99Ms = 0.01;
  let gapsOnCrash = 0;
  let surviveS = 0;
  if (scheme === 'snowflake' || scheme === 'hlc') {
    ceiling = Nlive * (scheme === 'hlc' ? (K.HLC_LOGICAL_MAX + 1) * 1000 : seqCap);
    ceilingLabel = `${fmtRate(ceiling)}/s`;
  } else if (scheme === 'uuidv4' || scheme === 'uuidv7') {
    ceiling = Nlive > 0 ? 1e12 : 0;
    ceilingLabel = 'no coordination limit';
  } else {
    const callsPerS = Math.min((p.pool * 1000) / (p.rttMs + K.DB_SERVICE_MS), K.SEQ_MAX_NEXTVAL);
    ceiling = callsPerS * p.block;
    ceilingLabel = `${fmtRate(ceiling)}/s`;
    p99Ms = 1 / p.block >= 0.01 ? p.rttMs + K.DB_SERVICE_MS : 0.01;
    gapsOnCrash = p.N * p.block;
    surviveS = seqDown ? (p.block > 1 ? Math.min(p.block / 2 / Math.max(rNode, EPS), K.TIME_MAX_S) : 0) : 0;
    if (seqDown && p.block === 1) {
      ceiling = 0;
      ceilingLabel = '0/s (sequence down)';
    }
  }
  const util = Math.min(qps / Math.max(ceiling, EPS), 10);
  const throttled = Math.max(qps - ceiling, 0);
  const blockLifeMs = scheme === 'sequence' && p.block > 1 ? (p.block / Math.max(rNode, EPS)) * 1000 : 0;

  // Step 3: worker-id duplicates
  const W = 2 ** p.workerBits;
  const usesWorker = scheme === 'snowflake' || scheme === 'hlc';
  const staticOverflow = usesWorker && p.assignment === 'static' && p.N > W;
  const collProb = !usesWorker
    ? 0
    : p.assignment === 'random'
      ? 1 - Math.exp(-(p.N * (p.N - 1)) / (2 * W))
      : p.assignment === 'cloned'
        ? 1
        : staticOverflow
          ? 1
          : 0;
  const pairDupPerMs = k >= 1 ? k : (1 - Math.exp(-k)) ** 2;
  const dupWorkerS = Math.min(collProb * pairDupPerMs * 1000, K.DUP_MAX);

  // Step 4: clock events
  let D = p.event === 'stepBack' ? K.STEP_BACK_S : p.event === 'leap' ? K.LEAP_S : p.event === 'jump' ? K.JUMP_RUN_S : 0;
  let affected = p.event === 'leap' ? Nlive : p.event === 'none' ? 0 : Math.max(Nlive / 3, 1);
  let skewExtra = 0;
  if (p.event === 'leap' && p.timeSource === 'smeared') {
    D = 0;
  } else if (p.event === 'leap' && p.timeSource === 'mixed') {
    affected = Nlive / 2; // only the non-smearing half steps
    skewExtra = 500;
  }
  if (Nlive === 0) affected = 0;

  const eventOn = p.event !== 'none' && D > 0;
  const jump = p.event === 'jump';
  let dupClock = 0;
  let stallS = 0;
  let idsDelayed = 0;
  let idsFailed = 0;
  let idsOutOfOrder = 0;
  let aheadBy = 0;
  let cPeak = 0;
  let hlcOverflow = false;
  let hlcEjected = false;
  if (eventOn) {
    const stall = jump ? K.JUMP_S : D;
    if (scheme === 'snowflake' || scheme === 'uuidv7') {
      if (p.rollback === 'trust') {
        // reissued (ts, seq) pairs: each id issued in the window collides with one already issued
        // (spec's pairDupPerMs formula is the worker-collision term and under-counts here; see deviations)
        if (scheme === 'snowflake') dupClock = affected * rNode * D;
        if (scheme === 'uuidv7' && !p.v7Counter && !jump) idsOutOfOrder = affected * rNode * D;
        if (jump && scheme === 'snowflake') aheadBy = K.JUMP_S;
      } else if (p.rollback === 'wait') {
        stallS = stall;
        idsDelayed = affected * rNode * stall;
      } else if (p.rollback === 'refuse') {
        stallS = stall;
        idsFailed = affected * rNode * stall;
      } else {
        aheadBy = stall;
      }
    } else if (scheme === 'hlc') {
      cPeak = rNode * D;
      if (!jump) {
        hlcOverflow = cPeak > K.HLC_LOGICAL_MAX;
      } else if (p.guardMs === 0) {
        aheadBy = K.JUMP_S;
      } else {
        hlcEjected = true;
      }
    }
  }
  const wall = p.durationClock === 'wall';
  const negDurations =
    wall && (p.event === 'stepBack' || p.event === 'leap') && D > 0 ? affected * rNode * K.REQ_LATENCY_S : 0;
  const hugeDurations = wall && jump ? affected * rNode * K.REQ_LATENCY_S : 0;
  dupClock = Math.min(dupClock, K.DUP_MAX);

  // HLC ejection removes a third of capacity
  if (hlcEjected && Nlive > 0) {
    ceiling *= Math.max(Nlive - affected, 0) / Nlive;
  }
  const utilFinal = Math.min(qps / Math.max(ceiling, EPS), 10);

  // Step 5: causal inversions
  const sMs = p.skewMs + skewExtra;
  const P = (d: number) => 1 - Math.exp(-Math.max(d, 0) / p.gapMs);
  const timeOrdered = (): number => {
    let v = (2 * P(sMs / 2) + P(sMs)) / 9;
    if (aheadBy > 0) v += (2 / 9) * P(aheadBy * 1000);
    return v;
  };
  let pInv = 0;
  let window = sMs;
  if (scheme === 'uuidv4') pInv = 0.5;
  else if (scheme === 'sequence') {
    pInv = p.block === 1 ? 0 : (2 / 3) * 0.5 * P(blockLifeMs);
    window = blockLifeMs;
  } else if (scheme === 'hlc') pInv = p.propagate ? 0 : timeOrdered();
  else pInv = timeOrdered();
  pInv = clamp(finite(pInv), 0, 0.5);

  // Step 6: index
  const idx = indexCost(p, qps, scheme);
  const seqWriteMBs = indexCost(p, qps, 'snowflake').writeMBs + indexCost(p, qps, 'snowflake').fpwMBs;

  const m: Model = {
    params: p, qps, failedGens, seqDown, Nlive, rNode, k, ceiling, ceilingLabel, util: utilFinal, throttled, p99Ms,
    gapsOnCrash, surviveS, blockLifeMs, collProb, dupWorkerS, staticOverflow, D, affected, skewExtra, dupClock, stallS,
    idsDelayed, idsFailed, idsOutOfOrder, aheadBy, cPeak, hlcOverflow, hlcEjected, negDurations, hugeDurations, pInv,
    window, idx, seqWriteMBs, events: [],
  };
  void util;
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events

function buildEvents(m: Model) {
  const p = m.params;
  const ev = m.events;
  const sch = p.scheme;
  const guard = p.guardMs === 0 ? 'none' : `${p.guardMs} ms`;

  if (m.Nlive === 0) ev.push('No generators: every id request fails.');

  if (sch === 'snowflake' && p.rollback === 'trust' && m.dupClock > 0 && p.event !== 'jump') {
    ev.push(
      `B’s clock went back ${fmtDur(m.D)} and the generator trusted it: it reissued timestamps it had already used, and with the sequence restarting at 0 each ms, ${fmtCount(m.dupClock)} ids collide. Use a rollback policy: wait (short steps) or refuse.`,
    );
  }
  if (sch === 'snowflake' && p.rollback === 'wait' && p.event === 'jump') {
    ev.push(
      'B ran 1 h fast for 10 min, then NTP corrected it. “Wait until the clock passes the last timestamp” now means waiting 1 h: B issues nothing and its requests queue. Wait is safe only when steps are small; cap it and fail over.',
    );
  }
  if (sch === 'snowflake' && p.rollback === 'trust' && p.event === 'jump') {
    ev.push(
      `B issued ids up to 1 h in the future. No collision now; in 1 h real time reaches those timestamps and ${fmtCount(m.dupClock)} ids collide, long after anyone remembers the incident.`,
    );
  }
  if ((sch === 'snowflake' || sch === 'uuidv7') && p.rollback === 'refuse' && m.idsFailed > 0) {
    ev.push(
      `Generator refused ${fmtCount(m.idsFailed)} ids for ${fmtDur(m.stallS)}: correct and loud. Callers need retries to another generator.`,
    );
  }
  if ((sch === 'snowflake' || sch === 'uuidv7') && p.rollback === 'logical' && m.aheadBy > 0) {
    ev.push(
      `B issues max(last, now): no duplicates and no stall, but its ids sort ${fmtDur(m.aheadBy)} ahead of A and C, so order across nodes is wrong until real time catches up.`,
    );
  }
  if ((sch === 'snowflake' || sch === 'uuidv7') && p.rollback === 'wait' && m.idsDelayed > 0 && p.event !== 'jump') {
    ev.push(
      `Generator waited ${fmtDur(m.stallS)} for its clock to pass the last timestamp: ${fmtCount(m.idsDelayed)} ids delayed, requests queue behind it. Fine for a short step; cap the wait and fail over.`,
    );
  }
  if (m.collProb > 0 && (sch === 'snowflake' || sch === 'hlc')) {
    if (m.staticOverflow) {
      ev.push(`N = ${p.N} exceeds 2^${p.workerBits} = ${2 ** p.workerBits}: ids cannot be unique.`);
    } else if (p.assignment === 'cloned') {
      ev.push(
        `Two nodes booted from one image with the same static worker id: they duplicate ~${fmtRate(m.dupWorkerS)} ids/s whenever both issue in the same ms.`,
      );
    } else {
      ev.push(
        `${p.N} generators chose random ${p.workerBits}-bit ids: P(two share one) = ${fmtPct(m.collProb)}. A sharing pair duplicates ~${fmtRate(m.dupWorkerS)} ids/s whenever both issue in the same ms. Lease worker ids (etcd/ZooKeeper/DB row) and release them on shutdown.`,
      );
    }
  }
  if (m.pInv >= 0.01 && sch !== 'uuidv4') {
    ev.push(
      `${fmtPct(m.pInv)} of causally related events on different nodes get ids in the wrong order: clocks differ by up to ${fmtMs(m.params.skewMs + m.skewExtra)} and follow-ups arrive after ~${fmtMs(p.gapMs)}. Ids are unique, not causal. Carry a Lamport/HLC timestamp or a per-entity version.`,
    );
  }
  if (sch === 'hlc' && p.propagate) {
    ev.push(
      'HLC: each message carries max(local, received) clock, so a reply always sorts after what it answers. Physical skew no longer inverts causal pairs.',
    );
  }
  if (sch === 'hlc' && p.event === 'jump' && p.guardMs === 0) {
    ev.push(
      'B’s clock ran 1 h fast. HLC takes the max of what it hears, so every node’s timestamps are now 1 h ahead and stay there until real time catches up. Add a max-offset guard.',
    );
  }
  if (sch === 'hlc' && p.event === 'jump' && p.guardMs > 0) {
    ev.push(
      `B’s offset exceeded the ${guard} max-offset guard; B shut itself down rather than poison the cluster’s clocks (CockroachDB does this).`,
    );
  }
  if (sch === 'hlc' && m.hlcOverflow) {
    ev.push(
      `B’s physical clock stood still for ${fmtDur(m.D)} while ${fmtCount(m.cPeak)} ids were issued: the 16-bit logical counter overflowed and HLC had to run ahead of real time.`,
    );
  }
  if (sch === 'uuidv7' && !p.v7Counter && m.idsOutOfOrder > 0) {
    ev.push(
      `UUIDv7 with random low bits: after the step, B’s ids sort before ids it issued ${fmtDur(m.D)} ago. Unique, but no longer monotonic per node. Use the RFC 9562 monotonic counter.`,
    );
  }
  if (sch === 'uuidv4' && m.idx.missRate > 0.2) {
    const ratio = m.idx.indexB / (p.bufferGB * 2 ** 30);
    ev.push(
      `UUIDv4 keys land on random leaves. The ${fmtGB(m.idx.indexGB)} GB index is ${ratio.toFixed(1)}× the buffer pool, so ${fmtPct(m.idx.missRate)} of inserts read a page from disk, and each insert dirties a different page: ${fmtRate(m.idx.writeMBs)} MB/s of page writes plus the same again as WAL full-page images. A time-ordered key writes ${fmtRate(m.seqWriteMBs)} MB/s.`,
    );
  }
  if (sch === 'sequence' && m.util >= 1 && !m.seqDown) {
    ev.push(
      `Each nextval is a ${fmtMs(p.rttMs)} round trip; ${p.pool} connections cap the sequence at ${fmtRate(m.ceiling)}/s. Allocate blocks (B ids per call) or generate ids locally.`,
    );
  }
  if (sch === 'sequence' && p.block > 1) {
    ev.push(
      `Block allocation: one round trip per ${p.block.toLocaleString()} ids, but up to ${fmtCount(m.gapsOnCrash)} ids are burned on a crash and ids from different generators interleave out of order for ~${fmtMs(m.blockLifeMs)}.`,
    );
  }
  if (sch === 'sequence' && m.seqDown) {
    ev.push(
      p.block === 1
        ? 'Central sequence down: every id request fails. It was a single point of failure on the write path.'
        : `Sequence down: generators survive ~${fmtDur(m.surviveS)} on their cached blocks.`,
    );
  }
  if (m.negDurations > 0) {
    ev.push(
      `${fmtCount(m.negDurations)} in-flight requests measured a negative duration because elapsed time used the wall clock. Cloudflare’s DNS fed one into rand.Int63n and panicked on 1 Jan 2017. Use the monotonic clock for durations.`,
    );
  }
  if (m.hugeDurations > 0) {
    ev.push(`${fmtCount(m.hugeDurations)} in-flight requests measured +3600 s and hit their timeouts at once.`);
  }
  if (p.event === 'leap' && p.timeSource === 'smeared') {
    ev.push(
      'Leap second smeared over 24 h (≈11.6 ppm): no step, no duplicates. Smeared clocks are up to 0.5 s off true UTC mid-smear, which is fine only if every node smears the same way.',
    );
  }
  if (p.event === 'leap' && p.timeSource === 'mixed') {
    ev.push('Half the fleet smears and half steps: for hours the halves disagree by up to 0.5 s, inflating every inversion window.');
  }
}

// ---------------------------------------------------------------------------
// Canvas wiring (spec §2.1–2.2)

export const GROUPS: CanvasGroup[] = [{ id: 'fleet', label: 'Generator fleet', x: 36, y: 20, w: 20, h: 60 }];

const EVENT_TAG: Record<ClockEvent, string> = {
  none: '',
  stepBack: 'stepped −2 s',
  leap: 'leap second',
  jump: '+1 h',
};
const SOURCE_NAME: Record<TimeSource, string> = { ntp: 'NTP pool (steps)', smeared: 'leap-smeared', mixed: 'mixed fleet' };

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const half = p.skewMs / 2;
  const seqUsed = p.scheme === 'sequence';
  const tag = EVENT_TAG[p.event];
  return [
    { id: 'clients', label: 'Clients', kind: 'client', x: 6, y: 50, sublabel: `${fmtRate(m.qps)} ids/s`, failable: false },
    { id: 'lb', label: 'Load balancer', kind: 'lb', x: 20, y: 50, sublabel: `N = ${p.N.toLocaleString()} generators`, failable: false },
    { id: 'time', label: 'Time source', kind: 'external', x: 46, y: 8, sublabel: SOURCE_NAME[p.timeSource], failable: false },
    { id: 'gen-a', label: 'Generator A', kind: 'service', x: 46, y: 30, sublabel: `offset 0 ms · ${fmtRate(m.rNode)}/s`, failable: true },
    {
      id: 'gen-b',
      label: 'Generator B',
      kind: 'service',
      x: 46,
      y: 50,
      sublabel: `offset +${fmtMs(half)}${tag ? ` · ${tag}` : ''}`,
      failable: true,
    },
    { id: 'gen-c', label: 'Generator C', kind: 'service', x: 46, y: 70, sublabel: `offset −${fmtMs(half)}`, failable: true },
    {
      id: 'seq',
      label: 'Central sequence',
      kind: 'db',
      x: 46,
      y: 92,
      sublabel: seqUsed ? `RTT ${fmtMs(p.rttMs)} · block ${p.block.toLocaleString()}` : 'unused',
      failable: true,
    },
    {
      id: 'index',
      label: 'PK B-tree index',
      kind: 'db',
      x: 78,
      y: 35,
      sublabel: `${fmtGB(m.idx.indexGB)} GB · fill ${(m.idx.fill * 100).toFixed(0)}%`,
      failable: false,
    },
    { id: 'consumer', label: 'Event consumer', kind: 'service', x: 78, y: 70, sublabel: 'orders by id', failable: false },
  ];
}

export function edgesFor(): CanvasEdge[] {
  const e: CanvasEdge[] = [
    { id: 'e-cl', from: 'clients', to: 'lb' },
    { id: 'e-la', from: 'lb', to: 'gen-a' },
    { id: 'e-lb', from: 'lb', to: 'gen-b' },
    { id: 'e-lc', from: 'lb', to: 'gen-c' },
  ];
  for (const g of ['a', 'b', 'c']) e.push({ id: `e-t${g}`, from: 'time', to: `gen-${g}`, async: true });
  for (const g of ['a', 'b', 'c']) e.push({ id: `e-${g}s`, from: `gen-${g}`, to: 'seq' });
  for (const g of ['a', 'b', 'c']) e.push({ id: `e-${g}i`, from: `gen-${g}`, to: 'index' });
  e.push({ id: 'e-ic', from: 'index', to: 'consumer', async: true });
  return e;
}

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const sch = p.scheme;
  const seqUsed = sch === 'sequence';
  const dupTotal = m.dupWorkerS + m.dupClock;
  const stalled = m.stallS > 0 && m.params.event !== 'none';
  void stalled;

  const ioMBs = m.idx.writeMBs + m.idx.fpwMBs;
  const idxH: NodeHealth = ioMBs > 200 ? 'critical' : ioMBs > 50 || m.idx.missRate > 0.5 ? 'degraded' : 'healthy';
  const consH: NodeHealth = m.pInv >= 0.05 && sch !== 'uuidv4' ? 'critical' : m.pInv >= 0.01 ? 'degraded' : 'healthy';
  const bAffected = p.event !== 'none' && m.D > 0;
  const bH: NodeHealth = m.hlcEjected
    ? 'down'
    : m.dupClock > 0 || (m.collProb > 0 && sch !== 'uuidv4')
      ? 'critical'
      : bAffected && (m.idsDelayed > 0 || m.idsFailed > 0 || m.aheadBy > 0 || m.idsOutOfOrder > 0)
        ? 'degraded'
        : 'healthy';
  const genH: NodeHealth = m.collProb > 0 && (sch === 'snowflake' || sch === 'hlc') ? 'critical' : m.dupClock > 0 && p.event === 'leap' ? 'critical' : 'healthy';

  const nodes: Record<string, Partial<NodeStatus>> = {
    clients: { health: 'healthy' },
    lb: { health: 'healthy' },
    time: {
      health: p.timeSource === 'mixed' || p.event !== 'none' ? 'degraded' : 'healthy',
      note: p.timeSource === 'mixed' ? 'smear and step sources mixed' : undefined,
    },
    'gen-a': { health: genH },
    'gen-b': {
      health: bH,
      note:
        m.hlcEjected
          ? 'self-terminated: offset over guard'
          : m.dupClock > 0
            ? `${fmtCount(m.dupClock)} duplicate ids`
            : m.stallS > 0
              ? `stalled ${fmtDur(m.stallS)}`
              : m.aheadBy > 0
                ? `ids ${fmtDur(m.aheadBy)} ahead`
                : undefined,
    },
    'gen-c': { health: genH },
    seq: seqUsed
      ? {
          health: m.util >= 1 ? 'critical' : m.util >= 0.7 ? 'degraded' : 'healthy',
          utilization: finite(m.util),
          note: m.util >= 1 ? 'saturated: ids throttled' : undefined,
        }
      : { health: 'healthy' },
    index: {
      health: idxH,
      note: m.idx.missRate > 0.2 ? `${fmtPct(m.idx.missRate)} inserts miss the buffer pool` : undefined,
    },
    consumer: {
      health: consH,
      note: m.pInv >= 0.01 && sch !== 'uuidv4' ? `${fmtPct(m.pInv)} causal pairs inverted` : undefined,
    },
  };

  const timeIdle = p.event === 'none' && p.timeSource !== 'mixed';
  const rate = `${fmtRate(m.rNode)}/s`;
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-cl': { state: 'active', label: `${fmtRate(m.qps)}/s` },
    'e-la': { state: 'active', label: rate },
    'e-lb': { state: 'active', label: rate },
    'e-lc': { state: 'active', label: rate },
    'e-ic': { state: 'active', label: `ordered by id · ${fmtPct(m.pInv)} inverted` },
  };
  for (const g of ['a', 'b', 'c']) {
    const tl = g === 'b' && p.event === 'stepBack' ? 'step −2 s' : p.timeSource === 'smeared' ? 'smear' : 'NTP';
    edges[`e-t${g}`] = timeIdle ? { state: 'idle' } : { state: 'active', label: tl };
    edges[`e-${g}s`] = seqUsed ? { state: 'active', label: `nextval · ${fmtMs(p.rttMs)}` } : { state: 'idle' };
    edges[`e-${g}i`] = {
      state: 'active',
      label: g === 'b' && dupTotal > 0 ? `insert · ${fmtRate(dupTotal)} dup` : 'insert',
    };
  }

  const dupTone: MetricTone = dupTotal > 0 ? 'bad' : 'ok';
  const dupValue = `${fmtRate(m.dupWorkerS)}/s${m.dupClock > 0 ? ` + ${fmtCount(m.dupClock)} in event` : ' · 0 in event'}`;
  const invTone: MetricTone = sch === 'uuidv4' ? 'neutral' : m.pInv === 0 ? 'ok' : m.pInv < 0.05 ? 'warn' : 'bad';
  const invValue =
    sch === 'uuidv4'
      ? 'random (no time order)'
      : `${fmtPct(m.pInv)} · window ${sch === 'sequence' ? fmtMs(m.blockLifeMs) : fmtMs(m.params.skewMs + m.skewExtra)}`;
  const utilPct = m.util >= 10 ? '>1000%' : `${(m.util * 100).toFixed(0)}%`;
  const stallCount = m.idsDelayed > 0 ? m.idsDelayed : m.idsFailed;
  const seqFailed = seqUsed && m.seqDown && p.block === 1;
  const stallTone: MetricTone = seqFailed || m.Nlive === 0 ? 'bad' : stallCount === 0 ? 'ok' : m.stallS < 10 ? 'warn' : 'bad';
  const lat = m.p99Ms;
  const hitPct = (1 - m.idx.missRate) * 100;
  const clockBad = m.aheadBy > 0 || m.negDurations > 0 || m.hugeDurations > 0;

  const metrics: CanvasMetric[] = [
    {
      label: 'Duplicate ids',
      value: dupValue,
      tone: dupTone,
      hint: 'Total duplicate IDs from two sources: pods sharing a worker ID and minting in the same ms (birthday collisions or cloned images), plus IDs reissued when a generator trusts a backward clock step and restarts seq=0.',
    },
    {
      label: 'Causal pairs inverted',
      value: invValue,
      tone: invTone,
      hint: 'Share of cause-and-effect pairs (e.g., create then pay, spaced by mean gap G ms) that get inverted IDs because the second node’s wall clock lags behind the first by more than the gap, or because cached sequence blocks interleave.',
    },
    {
      label: 'Throughput ceiling',
      value: `${m.ceilingLabel} · ${utilPct}`,
      tone: m.util < 0.7 ? 'ok' : m.util < 1 ? 'warn' : 'bad',
      hint: 'Maximum fleet ID throughput before throttling. Local Snowflake scales linearly (N × 2^seqBits × 1,000/s); UUIDs have no coordination cap; a central DB sequence is capped by min(pool × 1,000 / RTT, 200k nextval/s) × block size.',
    },
    {
      label: 'Id latency p99',
      value: lat < 0.01 || (lat === 0.01 && !seqUsed) ? '<0.01 ms' : fmtMs(lat),
      tone: lat < 1 ? 'ok' : lat < 20 ? 'warn' : 'bad',
      hint: 'Tail time spent just minting an ID. Local generators (Snowflake, UUID, HLC) run in RAM in <0.01 ms; a central sequence pays DB RTT + server time whenever a node fetches a fresh ID or refills its block.',
    },
    {
      label: 'Stalled / failed ids',
      value: seqFailed || m.Nlive === 0 ? `all ids fail` : stallCount > 0 ? `${fmtCount(stallCount)} · ${fmtDur(m.stallS)}` : '0',
      tone: stallTone,
      hint: 'IDs blocked or rejected during a clock rollback (or a central sequence outage). Wait pauses callers until the clock catches up; Refuse fails fast so callers can retry on another healthy pod (affected pods × per-node rate × stall duration).',
    },
    {
      label: 'Index I/O',
      value: `${fmtRate(m.idx.readIOPS)} reads/s · ${fmtRate(ioMBs)} MB/s`,
      tone: ioMBs > 200 ? 'bad' : ioMBs > 50 ? 'warn' : 'ok',
      hint: 'Storage cost of inserting these IDs into a B-tree primary key. Random keys miss RAM (reads = qps × miss rate) and dirty many distinct 8 KB pages per 5-min checkpoint; Postgres logs an 8 KB full-page image to WAL on each page’s first touch, doubling write MB/s.',
    },
    {
      label: 'Index size',
      value: `${fmtGB(m.idx.indexGB)} GB · fill ${(m.idx.fill * 100).toFixed(0)}% · hit ${hitPct.toFixed(0)}%`,
      tone: m.idx.missRate > 0.5 ? 'warn' : 'neutral',
      hint: 'Primary-key B-tree footprint: rows × (key bytes + 12 B overhead) ÷ page fill. Append-only keys pack to ~90% and stay cached on the rightmost leaf; random keys split 50/50 (~69% fill) and miss RAM once the index outgrows the buffer pool.',
    },
    {
      label: 'Clock trust',
      value: m.aheadBy > 0 ? `ahead ${fmtDur(m.aheadBy)}` : m.negDurations > 0 ? `neg. durations ${fmtCount(m.negDurations)}` : m.hugeDurations > 0 ? `+3600 s durations ${fmtCount(m.hugeDurations)}` : 'ok',
      tone: clockBad ? 'bad' : 'ok',
      hint: 'Flags silent wall-clock hazards: IDs running ahead of real time (Logical rollback mode or an unguarded HLC dragged forward by a fast pod), plus in-flight requests that computed negative or +1 h durations by subtracting wall-clock timestamps.',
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

export interface TsPoint {
  t: number;
  a: number | null;
  b: number | null;
  c: number | null;
}

export const TS_CAP = 3;
export const EVENT_AT = 4;
export const WINDOW_S = 12;

/** Id timestamp minus real time (s) for A, B, C over a 12 s window; the event fires at t = 4 s. */
export function tsSeries(m: Model): { points: TsPoint[]; clipped: boolean; reissued: [number, number] | null } {
  const p = m.params;
  const hasTs = p.scheme !== 'uuidv4' && p.scheme !== 'sequence';
  const half = p.skewMs / 2000;
  let clipped = false;
  const cap = (v: number) => {
    if (v > TS_CAP) {
      clipped = true;
      return TS_CAP;
    }
    if (v < -TS_CAP) {
      clipped = true;
      return -TS_CAP;
    }
    return v;
  };
  const pts: TsPoint[] = [];
  const D = m.D;
  const event = p.event !== 'none' && D > 0 && hasTs;
  const jump = p.event === 'jump';
  const leap = p.event === 'leap';
  const stall = jump ? K.JUMP_S : D;
  const policy: Rollback = p.scheme === 'hlc' ? 'logical' : p.rollback;
  const hlcTrustJump = p.scheme === 'hlc' && jump;
  for (let i = 0; i < 120; i++) {
    const t = (i * WINDOW_S) / 119;
    const base = { a: 0, b: half, c: -half };
    const out: TsPoint = { t, a: base.a, b: base.b, c: base.c };
    if (hasTs && event && t >= EVENT_AT) {
      const dt = t - EVENT_AT;
      const apply = (key: 'a' | 'b' | 'c') => {
        const off = base[key];
        if (jump) {
          if (hlcTrustJump) {
            if (m.hlcEjected) out[key] = key === 'b' ? null : off;
            else out[key] = cap(off + K.JUMP_S); // everyone dragged ahead
          } else if (key === 'b') out[key] = cap(off + K.JUMP_S);
          return;
        }
        if (policy === 'trust') out[key] = off - D;
        else if (policy === 'wait') out[key] = dt < stall ? null : off;
        else if (policy === 'refuse') out[key] = dt < stall ? null : off;
        else out[key] = dt < D ? off - dt : off; // logical: ts frozen at last value until real time catches up
      };
      if (leap && p.timeSource === 'ntp') {
        apply('a');
        apply('b');
        apply('c');
      } else {
        apply('b');
      }
    }
    pts.push(out);
  }
  const reissued: [number, number] | null =
    event && policy === 'trust' && !jump ? [EVENT_AT, Math.min(EVENT_AT + D, WINDOW_S)] : null;
  return { points: pts, clipped, reissued };
}

export interface SchemeBar {
  scheme: string;
  id: Scheme;
  io: number;
  reads: number;
}

export function indexByScheme(p: SimParams, qps: number): SchemeBar[] {
  return SCHEMES.map((id) => {
    const c = indexCost(p, qps, id);
    return { scheme: SCHEME_NAME[id], id, io: finite(c.writeMBs + c.fpwMBs), reads: finite(c.readIOPS / 1000) };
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
    id: 'leap-wall',
    label: 'Leap second, wall-clock durations',
    blurb: '100k ids/s over 30 nodes, Trust clock, leap second: ~100k reissued ids and 5,000 negative durations.',
    incident: 'Cloudflare DNS, 1 Jan 2017: a negative time.Now() difference panicked rand.Int63n.',
    params: { scheme: 'snowflake', rollback: 'trust', event: 'leap', timeSource: 'ntp', durationClock: 'wall', N: 30 },
    state: st(100_000),
  },
  {
    id: 'random-worker',
    label: 'Random worker ids on autoscale',
    blurb: '120 pods pick random 10-bit worker ids: P(collision) > 99.9%, re-rolled on every deploy. Switch to Lease.',
    incident: 'Interview trap: “Snowflake needs no coordination.”',
    params: { scheme: 'snowflake', N: 120, assignment: 'random', workerBits: 10 },
    state: st(20_000),
  },
  {
    id: 'clock-1h',
    label: 'Clock 1 h fast, then corrected',
    blurb: 'Wait policy: B stalls for 3,600 s. Try Logical, then HLC with guard None, then guard 500 ms.',
    incident: 'VM restored from a snapshot or a bad NTP source; the “wait for the clock” trap.',
    params: { scheme: 'snowflake', rollback: 'wait', event: 'jump' },
    state: st(20_000),
  },
  {
    id: 'uuidv4-pk',
    label: 'UUIDv4 primary key at 2B rows',
    blurb: '81 GB index, ~90% insert misses, ~160 MB/s page writes plus the same in WAL. Switch to UUIDv7 or Snowflake.',
    incident: 'Common SaaS regression: random primary keys outgrow RAM.',
    params: { scheme: 'uuidv4', rows: 2_000_000_000, bufferGB: 8 },
    state: st(20_000),
  },
];
