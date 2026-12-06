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
// Gossip Ring Lab: pure, closed-form model (spec §2). No randomness.

export type OnSuspicion = 'route' | 'evict';
export type Tokens = '1' | '16';
export type StreamPath = 'row' | 'zero';

export interface SimParams {
  // primary
  phi: number;
  onSuspicion: OnSuspicion;
  throttle: number; // MB/s per stream
  joining: boolean;
  // advanced
  ng: number; // gossip cluster size (math only)
  fanout: number;
  interval: number; // s
  jitterMs: number;
  pauseS: number;
  pauseRate: number; // per node-hour
  localHealth: boolean;
  tokens: Tokens;
  path: StreamPath;
  dataTB: number;
  capacity: number; // replica-ops/s
  ioBudget: number; // MB/s
  afr: number; // fraction per year
  merkleDepth: number;
  divergentKeys: number;
}

export const DEFAULT_PARAMS: SimParams = {
  phi: 8,
  onSuspicion: 'route',
  throttle: 25,
  joining: false,
  ng: 8,
  fanout: 1,
  interval: 1,
  jitterMs: 100,
  pauseS: 0,
  pauseRate: 2,
  localHealth: false,
  tokens: '16',
  path: 'row',
  dataTB: 2,
  capacity: 50_000,
  ioBudget: 500,
  afr: 0.05,
  merkleDepth: 15,
  divergentKeys: 1_000,
};

export const QPS_CONTROL = { min: 10_000, max: 600_000, step: 10_000, initial: 150_000 };
export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

export const THROTTLE_STEPS = [10, 25, 50, 100, 200, 400, 1000] as const;
export const NG_STEPS = [8, 16, 32, 64, 128, 256, 512, 1000, 2000, 5000] as const;
export const K_STEPS = [0, 10, 100, 1_000, 10_000, 100_000, 1_000_000] as const;

/** Indicative constants (spec §2.5). */
export const K = {
  RF: 3,
  OPS_PER_REQ: 2,
  BASE_MS: 0.5,
  P99_FACTOR: 4.6,
  RHO_CAP: 0.98,
  ROW_STREAM_CEIL: 50,
  PATH_COST: { row: 2.5, zero: 1.0 } as Record<StreamPath, number>,
  JOIN_INGEST_CAP: 1500,
  STATE_BYTES: 100,
  ROW_BYTES: 1_000,
  TIME_CEIL_S: 30 * 86_400,
  BYTES_CEIL_TB: 10_000,
  RATE_CEIL: 1_000_000,
  P99_CEIL_MS: 115,
} as const;

const LN10 = Math.LN10;

export const RING = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8'] as const;
export type RingId = (typeof RING)[number];
const AZ_A: readonly string[] = ['n1', 'n2', 'n3'];
export const azOf = (id: string) => (['n1', 'n2', 'n3'].includes(id) ? 'AZ-a' : ['n4', 'n5', 'n6'].includes(id) ? 'AZ-b' : 'AZ-c');

// ---------------------------------------------------------------------------
// Finite helpers and formatting

export function finite(x: number, fb = 0): number {
  return Number.isFinite(x) ? x : fb;
}
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** erfc via Abramowitz & Stegun 7.1.26. */
function erfc(z: number): number {
  if (z < 0) return 2 - erfc(-z);
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return poly * Math.exp(-z * z);
}
/** Upper tail of the standard normal. */
export function Q(x: number): number {
  if (x <= -8) return 1;
  if (x >= 8) return 0;
  return 0.5 * erfc(x / Math.SQRT2);
}

export function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}k`;
  return v.toFixed(0);
}

export function fmtDuration(s: number): string {
  const v = Math.max(0, finite(s, K.TIME_CEIL_S));
  if (v >= K.TIME_CEIL_S) return '>30 d';
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} s`;
  if (v < 3600) return `${Math.round(v / 60)} min`;
  if (v < 86_400) return `${(v / 3600).toFixed(1)} h`;
  return `${(v / 86_400).toFixed(1)} d`;
}

export function fmtTB(tb: number): string {
  const v = Math.max(0, finite(tb));
  if (v === 0) return '0 B';
  if (v >= 1000) return `${(v / 1000).toFixed(1)} PB`;
  if (v >= 1) return `${v < 10 ? v.toFixed(2) : v.toFixed(v < 100 ? 1 : 0)} TB`;
  const gb = v * 1000;
  if (gb >= 1) return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
  const mb = gb * 1000;
  if (mb >= 1) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${Math.round(mb * 1000)} KB`;
}

export function fmtPerHour(h: number, capped: boolean): string {
  if (capped) return '>1M/h';
  const v = Math.max(0, finite(h));
  if (v < 0.01) return v === 0 ? '0/h' : '<0.01/h';
  if (v < 10) return `${v.toFixed(2)}/h`;
  return `${fmtRate(v)}/h`;
}

export function fmtProb(p: number): string {
  const v = clamp(finite(p), 0, 1);
  if (v < 1e-12) return '0';
  if (v < 1e-3) return v.toExponential(1);
  return `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`;
}

export function fmtPct(f: number, digits = 0): string {
  return `${(Math.max(0, finite(f)) * 100).toFixed(digits)}%`;
}

/** Ratio to 2 significant figures with thousands separators: 19,982 → "20,000". */
export function fmtRatio(x: number): string {
  const v = Math.max(0, finite(x, 1));
  if (v < 10) return v.toFixed(1);
  return Number(v.toPrecision(2)).toLocaleString('en-US');
}

function fmtCount(n: number): string {
  if (n >= 1e6) return `${n / 1e6}M`;
  if (n >= 1e3) return `${n / 1e3}k`;
  return String(n);
}

const tone = (v: number, ok: number, warn: number): MetricTone => (v < ok ? 'ok' : v < warn ? 'warn' : 'bad');

// ---------------------------------------------------------------------------
// §2.5.1–2 Detection and gossip (independent of canvas state)

export interface Detection {
  T: number; // s of silence before conviction
  mu: number;
  pGap: number;
  jitterH: number;
  stall: boolean;
  targetH: number;
  observerH: number;
  falseH: number;
  falseCapped: boolean;
  rounds: number;
  convergeS: number;
  gossipKBs: number;
  allKnowS: number;
}

export function detection(p: SimParams): Detection {
  const mu = p.interval;
  const T = p.phi * mu * LN10;
  const sigmaS = Math.max(0.01, p.jitterMs / 1000);
  const pGap = Q((T - mu) / sigmaS);
  const N = p.ng;
  const jitterH = N * (N - 1) * (3600 / mu) * pGap;
  const stall = p.pauseS + mu > T;
  const targetH = stall ? N * p.pauseRate : 0;
  const observerH = stall && !p.localHealth ? N * p.pauseRate * (N - 1) : 0;
  const raw = finite(jitterH + targetH + observerH, K.RATE_CEIL);
  const falseH = Math.min(K.RATE_CEIL, raw);
  const lnN = Math.log(Math.max(2, N));
  const rounds = Math.ceil(lnN / Math.log(1 + p.fanout) + lnN / p.fanout);
  const convergeS = rounds * p.interval;
  const gossipKBs = (p.fanout * N * K.STATE_BYTES) / p.interval / 1000;
  return {
    T,
    mu,
    pGap,
    jitterH: finite(jitterH),
    stall,
    targetH,
    observerH,
    falseH,
    falseCapped: raw >= K.RATE_CEIL,
    rounds,
    convergeS,
    gossipKBs,
    allKnowS: T + convergeS,
  };
}

// ---------------------------------------------------------------------------
// §2.5.8 Merkle repair (independent of canvas state)

export interface Merkle {
  Dr: number;
  leaves: number;
  leafBytes: number;
  mismatched: number;
  streamedTB: number;
  overstream: number;
  treeMB: number;
}

export function merkle(p: SimParams): Merkle {
  const Dr = p.dataTB / K.RF;
  const leaves = 2 ** p.merkleDepth;
  const leafBytes = (Dr * 1e12) / leaves;
  const k = p.divergentKeys;
  const mismatched = k === 0 ? 0 : leaves * (1 - Math.exp(k * Math.log1p(-1 / leaves)));
  const streamedTB = Math.min(Dr, (mismatched * leafBytes) / 1e12);
  const overstream = k === 0 ? 1 : (streamedTB * 1e12) / (k * K.ROW_BYTES);
  return { Dr, leaves, leafBytes, mismatched, streamedTB, overstream: finite(overstream, 1), treeMB: (leaves * 32) / 1e6 };
}

// ---------------------------------------------------------------------------
// Full model for one canvas state

export interface NodeRow {
  id: RingId;
  az: string;
  failed: boolean;
  minority: boolean;
  serving: boolean;
  streamMBs: number; // MB/s this node sends (join + replacement donors)
  taxFrac: number;
  util: number;
  latMs: number;
  health: NodeHealth;
}

export interface Replace {
  node: string;
  donors: string[];
  ingest: number;
  windowS: number;
}

export interface Model {
  params: SimParams;
  qps: number;
  dead: boolean; // no reachable replica
  deadReason: string;
  det: Detection;
  merk: Merkle;
  rows: NodeRow[];
  alive: string[];
  serving: string[];
  minority: string[];
  shunnedFrac: number;
  nodeOps: number;
  perStream: number;
  // join
  joinDonors: string[];
  joinIngest: number;
  joinPerDonor: number;
  dataJoinTB: number;
  joinS: number;
  // replace
  replaces: Replace[];
  windowS: number;
  overlapSet: number;
  pSecond: number;
  // evict
  reReplTBday: number;
  reReplCapped: boolean;
  clusterStreamTBday: number;
  reReplSaturated: boolean;
  // partition + evict
  majorityReReplTB: number;
  minorityNeedsTB: number;
  minorityOverflow: boolean;
  // latency
  maxUtil: number;
  p99Ms: number;
  saturated: boolean;
  events: string[];
}

export function compute(p: SimParams, s: CanvasSimState): Model {
  const det = detection(p);
  const merk = merkle(p);
  const failed = new Set(s.failedNodeIds.filter((id) => (RING as readonly string[]).includes(id)));
  const alive = RING.filter((id) => !failed.has(id));
  const minority = s.partitioned ? alive.filter((id) => AZ_A.includes(id)) : [];
  const serving = alive.filter((id) => !minority.includes(id));
  const A = alive.length;
  const D = p.dataTB;
  const events: string[] = [];
  const qps = s.qps;
  const vnodes = p.tokens === '16';

  // §3 consequence of a suspicion. Shunning applies in both modes: an evicted node also stops serving.
  const avgSuspicionS = Math.max(p.interval, p.pauseS);
  const shunnedFrac = clamp((det.falseH * avgSuspicionS) / 3600 / p.ng, 0, 1);
  const rawRe = det.falseH * 24 * 2 * D;
  const reReplTBday = p.onSuspicion === 'evict' ? Math.min(K.BYTES_CEIL_TB, finite(rawRe, K.BYTES_CEIL_TB)) : 0;
  const reReplCapped = p.onSuspicion === 'evict' && rawRe >= K.BYTES_CEIL_TB;
  const clusterStreamTBday = (p.ng * p.ioBudget * 0.5 * 86_400) / 1e6;
  const reReplSaturated = p.onSuspicion === 'evict' && reReplTBday > clusterStreamTBday;

  // §4 streaming
  const perStreamCeil = p.path === 'zero' ? p.ioBudget : K.ROW_STREAM_CEIL;
  const perStream = Math.min(p.throttle, perStreamCeil);
  const stream: Record<string, number> = {};

  const joinDonors = p.joining ? (vnodes ? [...serving] : serving.slice(0, Math.min(K.RF, serving.length))) : [];
  const joinIngest = joinDonors.length === 0 ? 0 : Math.min(joinDonors.length * perStream, K.JOIN_INGEST_CAP);
  const joinPerDonor = joinDonors.length === 0 ? 0 : joinIngest / joinDonors.length;
  for (const d of joinDonors) stream[d] = (stream[d] ?? 0) + joinPerDonor;

  // §5 join
  const dataJoinTB = vnodes ? (A * D) / (A + 1) : D / 2;
  const joinS = !p.joining ? 0 : joinIngest === 0 ? K.TIME_CEIL_S : Math.min(K.TIME_CEIL_S, (dataJoinTB * 1e6) / joinIngest);

  // §6 replace: rebuilding starts as soon as a node is failed
  const replaces: Replace[] = [];
  for (const f of RING.filter((id) => failed.has(id))) {
    let donors: string[];
    if (vnodes) donors = [...serving];
    else {
      const i = RING.indexOf(f);
      const nb = [RING[(i + 7) % 8], RING[(i + 1) % 8]];
      donors = nb.filter((id) => serving.includes(id)).slice(0, K.RF - 1);
    }
    const ingest = donors.length === 0 ? 0 : Math.min(donors.length * perStream, K.JOIN_INGEST_CAP);
    const per = donors.length === 0 ? 0 : ingest / donors.length;
    for (const d of donors) stream[d] = (stream[d] ?? 0) + per;
    const windowS = ingest === 0 ? K.TIME_CEIL_S : Math.min(K.TIME_CEIL_S, (D * 1e6) / ingest);
    replaces.push({ node: f, donors, ingest, windowS });
  }
  const windowS = replaces.reduce((m, r) => Math.max(m, r.windowS), 0);
  // Deviation (spec §8): overlap counts every other alive node (A already excludes the dead one).
  const overlapSet = vnodes ? A : Math.min(2 * (K.RF - 1), A);
  const pSecond = replaces.length === 0 ? 0 : 1 - Math.exp(-overlapSet * (p.afr / 8760) * (windowS / 3600));

  // §7 partition + auto-evict
  const majorityReReplTB = minority.length * D;
  const minorityNeedsTB = serving.length * D;
  const minorityOverflow = minorityNeedsTB > minority.length * D;

  // §4 load
  const Aeff = Math.max(1, serving.length * (1 - shunnedFrac));
  const nodeOps = (qps * K.OPS_PER_REQ) / Aeff;
  const rows: NodeRow[] = RING.map((id) => {
    const isFailed = failed.has(id);
    const isMin = minority.includes(id);
    const isServing = serving.includes(id);
    const streamMBs = stream[id] ?? 0;
    const taxFrac = clamp((streamMBs * K.PATH_COST[p.path]) / p.ioBudget, 0, 0.9);
    const util = isServing ? nodeOps / (p.capacity * (1 - taxFrac)) : 0;
    const latMs = K.BASE_MS / (1 - Math.min(util, K.RHO_CAP));
    const health: NodeHealth = isFailed
      ? 'down'
      : isMin && s.partitioned && p.onSuspicion === 'evict'
        ? 'critical'
        : isMin
          ? 'degraded'
          : util >= 1
            ? 'critical'
            : util >= 0.8
              ? 'degraded'
              : 'healthy';
    return { id, az: azOf(id), failed: isFailed, minority: isMin, serving: isServing, streamMBs, taxFrac, util, latMs, health };
  });
  const servingRows = rows.filter((r) => r.serving);
  const maxUtil = servingRows.reduce((m, r) => Math.max(m, r.util), 0);
  const p99Ms = K.P99_FACTOR * servingRows.reduce<number>((m, r) => Math.max(m, r.latMs), K.BASE_MS);
  const saturated = maxUtil >= K.RHO_CAP;

  const dead = A === 0 || serving.length === 0;
  const deadReason =
    A === 0
      ? 'All nodes down: no replica owns any range.'
      : 'The coordinator can reach no replica: every alive node is on the far side of the partition.';

  const m: Model = {
    params: p,
    qps,
    dead,
    deadReason,
    det,
    merk,
    rows,
    alive: [...alive],
    serving,
    minority,
    shunnedFrac,
    nodeOps,
    perStream,
    joinDonors,
    joinIngest,
    joinPerDonor,
    dataJoinTB,
    joinS,
    replaces,
    windowS,
    overlapSet,
    pSecond,
    reReplTBday,
    reReplCapped,
    clusterStreamTBday,
    reReplSaturated,
    majorityReReplTB,
    minorityNeedsTB,
    minorityOverflow,
    maxUtil,
    p99Ms,
    saturated,
    events,
  };
  buildEvents(m);
  return m;
}

// ---------------------------------------------------------------------------
// §2.8 Events: each failure says what happened and why

function buildEvents(m: Model) {
  const p = m.params;
  const d = m.det;
  const ev = m.events;
  if (m.dead) {
    ev.push(m.deadReason);
    return;
  }
  const T = d.T.toFixed(1);

  if (d.stall && p.pauseRate > 0) {
    ev.push(
      `Φ=${p.phi} convicts after ${T}s of silence. A ${p.pauseS}s pause plus the ${p.interval}s interval exceeds it, so every pause is a false suspicion.`,
    );
    if (!p.localHealth) {
      ev.push(
        `Each paused observer resumes, sees every peer as late and convicts ${p.ng - 1} healthy nodes. Local health awareness (Lifeguard) or a local-pause guard suppresses this.`,
      );
    } else {
      ev.push(
        'Local health awareness is on: observer-side convictions are zero. Real Cassandra also skips convictions right after a long local pause; Lifeguard (HashiCorp memberlist) scales the observer’s own timeouts by its local health.',
      );
    }
  }
  if (d.jitterH >= 0.01) {
    ev.push(
      `Heartbeat jitter σ=${p.jitterMs}ms against a ${T}s threshold: P(late heartbeat)=${fmtProb(d.pGap)}, i.e. ${fmtPerHour(d.jitterH, d.jitterH >= K.RATE_CEIL)} false suspicions across ${p.ng} nodes.`,
    );
  }
  if (p.onSuspicion === 'evict' && d.falseH > 0) {
    ev.push(
      `Auto-evict turned ${fmtPerHour(d.falseH, d.falseCapped)} false suspicions into ${m.reReplCapped ? '>10 PB' : fmtTB(m.reReplTBday)}/day of re-replication. Suspicion should only change routing; ownership changes should be explicit and slow.`,
    );
    if (m.reReplSaturated) {
      ev.push(
        `Re-replication demand (${m.reReplCapped ? '>10 PB' : fmtTB(m.reReplTBday)}/day) exceeds what the cluster can stream (${fmtTB(m.clusterStreamTBday)}/day): the cluster will never finish rebalancing.`,
      );
    }
  }
  if (m.shunnedFrac >= 0.01) {
    ev.push(
      `Suspected nodes are skipped ${fmtPct(m.shunnedFrac, 1)} of the time; their share of replica traffic moves to the other replicas.`,
    );
  }

  const streaming = m.joinDonors.length > 0 || m.replaces.some((r) => r.donors.length > 0);
  if (p.joining) {
    const tax = m.rows.find((r) => m.joinDonors.includes(r.id))?.taxFrac ?? 0;
    ev.push(
      m.joinDonors.length === 0
        ? 'n9 is joining but no donor is reachable: it can’t receive any data.'
        : `n9 is joining: ${fmtTB(m.dataJoinTB)} from ${m.joinDonors.length} donors at ${m.perStream.toFixed(0)} MB/s each. ETA ${fmtDuration(m.joinS)}. Donors spend ${fmtPct(tax)} of capacity streaming.`,
    );
    if (p.tokens === '1') {
      ev.push(
        `With 1 token per node, n9 takes half of one neighbour’s range and only ${K.RF} nodes can donate. vnodes spread both the data and the streaming.`,
      );
    }
  }
  if (streaming && p.path === 'row') {
    ev.push(
      `Row-by-row streaming caps each stream at ${K.ROW_STREAM_CEIL} MB/s and costs 2.5× per MB on the donor. Zero-copy streams whole SSTables at disk/network speed.`,
    );
  }
  const donorSet = new Set([...m.joinDonors, ...m.replaces.flatMap((r) => r.donors)]);
  const overloadedPlain: string[] = [];
  const donorGroups = new Map<string, string[]>(); // same util + tax → one event
  for (const r of m.rows) {
    if (!r.serving || r.util < 1) continue;
    if (donorSet.has(r.id) && r.taxFrac > 0) {
      const key = `${fmtPct(r.util)}|${fmtPct(r.taxFrac)}`;
      donorGroups.set(key, [...(donorGroups.get(key) ?? []), r.id]);
    } else overloadedPlain.push(r.id);
  }
  for (const [key, ids] of donorGroups) {
    const [util, tax] = key.split('|');
    const one = ids.length === 1;
    ev.push(
      `Donor${one ? '' : 's'} ${ids.join(', ')} ${one ? 'is' : 'are'} at ${util}: streaming tax (${tax}) on top of ${fmtRate(m.nodeOps)} ops/s pushed ${one ? 'it' : 'them'} past capacity. Lower the throttle or join off-peak.`,
    );
  }
  if (overloadedPlain.length > 0) {
    ev.push(
      `${overloadedPlain.join(', ')} ${overloadedPlain.length === 1 ? 'is' : 'are'} past capacity: ${fmtRate(m.qps)} ops/s × ${K.OPS_PER_REQ} replicas over ${m.serving.length} reachable nodes is ${fmtRate(m.nodeOps)} replica-ops/s each, above C = ${fmtRate(p.capacity)}.`,
    );
  }

  for (const r of m.replaces) {
    ev.push(
      `${r.node} is down. Rebuilding its ${fmtTB(p.dataTB)} takes ${fmtDuration(r.windowS)}; during that time some ranges have 2 of 3 copies and QUORUM has no slack. P(another overlapping node fails meanwhile) ≈ ${fmtProb(m.pSecond)}.`,
    );
  }
  if (m.replaces.length > 0 && p.tokens === '16') {
    ev.push(
      `vnodes: ${m.serving.length} donors make the rebuild fast, but any of the other ${m.overlapSet} nodes failing now leaves some range at 1 copy.`,
    );
  }

  // Not in the spec's list: with one replica per AZ, two unreachable AZs means some ranges lose QUORUM.
  const lostAZ = new Set(m.rows.filter((r) => !r.serving).map((r) => r.az));
  if (lostAZ.size >= 2) {
    ev.push(
      `Replicas are unreachable in ${[...lostAZ].sort().join(' and ')}: with one replica per AZ, ranges replicated on those nodes have 1 of 3 reachable copies and QUORUM fails for their keys (B2).`,
    );
  }

  if (m.minority.length > 0) {
    if (p.onSuspicion === 'route') {
      ev.push(
        'AZ-a is partitioned: the coordinator still has 2 of 3 replicas for every range, so QUORUM succeeds; writes for AZ-a replicas become hints (B2).',
      );
    } else {
      ev.push(
        `Partition + auto-evict: the majority evicts ${m.minority.join(', ')} and starts re-creating ${fmtTB(m.majorityReReplTB)}; the minority evicts the other ${m.serving.length} and tries to re-create ${fmtTB(m.minorityNeedsTB)} on ${m.minority.length} nodes${m.minorityOverflow ? ', which overflows their disks' : ''}. When the partition heals, two rings disagree about ownership.`,
      );
    }
  }

  ev.push(
    `Gossip at ${p.ng} nodes with fan-out ${p.fanout}: ${d.rounds} rounds (${d.convergeS.toFixed(1)}s) before every node agrees; ${d.gossipKBs < 10 ? d.gossipKBs.toFixed(1) : Math.round(d.gossipKBs).toLocaleString('en-US')} KB/s per node in digests.`,
  );
  const mk = m.merk;
  ev.push(
    p.divergentKeys === 0
      ? `Merkle depth ${p.merkleDepth} over ${fmtTB(mk.Dr)}: each leaf covers ${fmtTB(mk.leafBytes / 1e12)}. No divergent keys, nothing streams.`
      : `Merkle depth ${p.merkleDepth} over ${fmtTB(mk.Dr)}: each leaf covers ${fmtTB(mk.leafBytes / 1e12)}. ${fmtCount(p.divergentKeys)} divergent keys hit ${fmtRate(mk.mismatched)} leaves and stream ${fmtTB(mk.streamedTB)} (${fmtRatio(mk.overstream)}× the real difference).`,
  );
}

// ---------------------------------------------------------------------------
// Canvas wiring (spec §2.1–2.2). Node and edge lists are derived from the model.

const ringPos = (i: number) => {
  const th = ((-90 + (i - 1) * 45) * Math.PI) / 180;
  return { x: Math.round((60 + 30 * Math.cos(th)) * 10) / 10, y: Math.round((50 + 40 * Math.sin(th)) * 10) / 10 };
};

export function nodesFor(m: Model): CanvasNode[] {
  const p = m.params;
  const nodes: CanvasNode[] = [
    { id: 'client', label: 'Clients', kind: 'client', x: 5, y: 30, sublabel: `${fmtRate(m.qps)} ops/s`, failable: false },
    { id: 'coord', label: 'Coordinator', kind: 'lb', x: 14, y: 50, sublabel: 'token-aware · QUORUM', failable: false },
  ];
  RING.forEach((id, k) => {
    const { x, y } = ringPos(k + 1);
    nodes.push({ id, label: id, kind: 'db', x, y, sublabel: `${azOf(id)} · ${fmtTB(p.dataTB)}`, failable: true });
  });
  if (p.joining) {
    // Deviation (spec §8): drawn at (62, 61), off the coordinator→n3 line that crosses the ring centre.
    nodes.push({
      id: 'n9',
      label: 'n9 (joining)',
      kind: 'db',
      x: 62,
      y: 61,
      sublabel: `AZ-c · ETA ${m.dead ? '—' : fmtDuration(m.joinS)}`,
      failable: false,
    });
  }
  return nodes;
}

export function edgesFor(m: Model): CanvasEdge[] {
  const p = m.params;
  const edges: CanvasEdge[] = [{ id: 'e-client', from: 'client', to: 'coord' }];
  RING.forEach((id) => edges.push({ id: `e-c-${id}`, from: 'coord', to: id }));
  RING.forEach((id, k) => edges.push({ id: `g-${k + 1}`, from: id, to: RING[(k + 1) % 8], async: true }));
  if (p.joining) {
    const from = p.tokens === '16' ? [...RING] : m.joinDonors;
    for (const id of from) edges.push({ id: `s-${id.slice(1)}`, from: id, to: 'n9', async: true });
  }
  return edges;
}

export const PARTITION = {
  label: 'Partition AZ-a from the rest',
  severs: ['e-c-n1', 'e-c-n2', 'e-c-n3', 'g-3', 'g-8', 's-1', 's-2', 's-3'],
};

export function toResult(m: Model): SimulationResult {
  const p = m.params;
  const nodes: Record<string, Partial<NodeStatus>> = {
    client: { health: 'healthy' },
    coord: {
      health: m.dead ? 'critical' : 'healthy',
      note: m.dead ? 'no reachable replica' : m.minority.length ? 'hinting AZ-a writes' : undefined,
    },
  };
  const edges: Record<string, Partial<EdgeStatus>> = {
    'e-client': { state: m.qps > 0 ? 'active' : 'idle', label: `${fmtRate(m.qps)}/s` },
  };
  const donorSet = new Set([...m.joinDonors, ...m.replaces.flatMap((r) => r.donors)]);

  for (const r of m.rows) {
    if (r.failed) {
      nodes[r.id] = { health: 'down' };
      continue;
    }
    if (r.minority) {
      nodes[r.id] = {
        health: r.health,
        note: p.onSuspicion === 'evict' ? 'evicting the majority' : 'unreachable from coordinator',
      };
      continue;
    }
    nodes[r.id] = {
      health: m.dead ? 'healthy' : r.health,
      utilization: finite(r.util),
      note: donorSet.has(r.id) && r.streamMBs > 0 ? `streaming ${r.streamMBs.toFixed(0)} MB/s` : undefined,
    };
    edges[`e-c-${r.id}`] = { state: m.nodeOps > 0 ? 'active' : 'idle', label: `${fmtRate(m.nodeOps)}/s` };
  }
  RING.forEach((_, k) => {
    edges[`g-${k + 1}`] = { state: 'active', label: k === 0 ? `gossip f=${p.fanout} · ${p.interval}s` : undefined };
  });
  if (p.joining) {
    nodes.n9 = { health: 'degraded', note: `receiving ${m.joinIngest.toFixed(0)} MB/s` };
    for (const id of RING) {
      const isDonor = m.joinDonors.includes(id);
      edges[`s-${id.slice(1)}`] = isDonor
        ? { state: 'active', label: `${m.joinPerDonor.toFixed(0)} MB/s` }
        : { state: 'idle' };
    }
  }

  if (m.dead) {
    const dash: CanvasMetric[] = [
      'Detection time',
      'False suspicions',
      'Re-replication',
      'Gossip',
      'Time to join n9',
      'Replace window',
    ].map((label) => ({ label, value: '—', tone: 'neutral' as const }));
    dash.push({ label: 'Client p99', value: 'unavailable', tone: 'bad' });
    dash.push({ label: 'Repair transfer', value: '—', tone: 'neutral' });
    return { nodes, edges, metrics: dash, events: m.events };
  }

  const d = m.det;
  const mk = m.merk;
  const metrics: CanvasMetric[] = [
    {
      label: 'Detection time',
      value: `${d.T.toFixed(1)} s + ${d.convergeS.toFixed(d.convergeS < 10 ? 1 : 0)} s gossip`,
      tone: d.allKnowS <= 30 ? 'ok' : d.allKnowS <= 120 ? 'warn' : 'bad',
      hint: 'Silence needed to cross Φ (T = Φ · I · ln 10) plus gossip rounds for every node in N_g to learn the verdict.',
    },
    {
      label: 'False suspicions',
      value: fmtPerHour(d.falseH, d.falseCapped),
      tone: d.falseH < 0.01 ? 'ok' : d.falseH < 1 ? 'warn' : 'bad',
      hint: `Healthy nodes wrongly marked dead per hour across N_g: network jitter (${fmtPerHour(d.jitterH, false)}) + paused target hosts (${fmtPerHour(d.targetH, false)}) + paused observers accusing healthy peers (${fmtPerHour(d.observerH, false)}).`,
    },
    {
      label: 'Re-replication',
      value:
        m.reReplTBday === 0
          ? '0 TB/day'
          : `${m.reReplCapped ? '>10 PB' : fmtTB(m.reReplTBday)}/day${m.reReplSaturated ? ' (saturated)' : ''}`,
      tone: m.reReplTBday === 0 ? 'ok' : m.reReplTBday < 1 ? 'warn' : 'bad',
      hint: 'Auto-evict mode only: total terabytes needlessly copied per day when false suspicions trigger ownership handoff and later rejoin churn.',
    },
    {
      label: 'Gossip',
      value: `${d.rounds} rounds · ${d.gossipKBs < 10 ? d.gossipKBs.toFixed(1) : Math.round(d.gossipKBs)} KB/s`,
      tone: d.rounds <= 10 ? 'ok' : d.rounds <= 20 ? 'warn' : 'bad',
      hint: 'Convergence rounds (log_{1+f} N + ln N / f) and per-node digest traffic using cluster size N_g from Advanced (100 B full-state entry per peer).',
    },
    {
      label: 'Time to join n9',
      value: p.joining ? fmtDuration(m.joinS) : '—',
      tone: !p.joining ? 'neutral' : m.joinS < 6 * 3600 ? 'ok' : m.joinS < 86_400 ? 'warn' : 'bad',
      hint: 'Time for n9 to receive its token ranges: dataJoin ÷ min(donors × effective per-stream rate, 1,500 MB/s ingest cap).',
    },
    {
      label: 'Replace window',
      value: m.replaces.length === 0 ? '—' : `${fmtDuration(m.windowS)} · P(2nd) ${fmtProb(m.pSecond)}`,
      tone: m.replaces.length === 0 ? 'neutral' : m.windowS < 6 * 3600 ? 'ok' : m.windowS < 86_400 ? 'warn' : 'bad',
      hint: 'How long a dead node’s ranges run at 2 of 3 copies (zero QUORUM slack) until rebuild finishes, plus probability another overlapping replica fails during that window.',
    },
    {
      label: 'Client p99',
      value: m.saturated ? '>100 ms (saturated)' : `${m.p99Ms.toFixed(1)} ms`,
      tone: m.saturated ? 'bad' : tone(m.p99Ms, 10, 25),
      hint: 'Worst-case serving replica tail latency (4.6 × M/M/1 mean) after subtracting donor streaming tax from node capacity; clamped at 115 ms (>100 ms saturated).',
    },
    {
      label: 'Repair transfer',
      value:
        p.divergentKeys === 0
          ? '0 B (no divergence)'
          : `${fmtTB(mk.streamedTB)} for ${fmtCount(p.divergentKeys)} keys (${fmtRatio(mk.overstream)}×)`,
      tone: tone(mk.overstream, 10, 1000),
      hint: 'Bytes transferred during one range repair: leaf size (primary range ÷ 2^d) × mismatched leaves. Multiplier shows how much extra clean data rides along per divergent key.',
    },
  ];
  return { nodes, edges, metrics, events: m.events };
}

/** Factory memoized on params; caches the last state's model so canvas and panel share one computation. */
export function makeModel(p: SimParams): (s: CanvasSimState) => Model {
  let lastKey = '';
  let last: Model | null = null;
  return (s) => {
    const key = `${s.qps}|${s.partitioned}|${[...s.failedNodeIds].sort().join(',')}`;
    if (last && key === lastKey) return last;
    last = compute(p, s);
    lastKey = key;
    return last;
  };
}

// ---------------------------------------------------------------------------
// §2.7 Frontier sweeps

export interface DetectorPoint {
  phi: number;
  allKnow: number;
  falseH: number;
}
export function detectorFrontier(p: SimParams): DetectorPoint[] {
  const out: DetectorPoint[] = [];
  for (let phi = 1; phi <= 16; phi += 0.5) {
    const d = detection({ ...p, phi });
    out.push({ phi, allKnow: finite(d.allKnowS), falseH: Math.max(0.01, finite(d.falseH, K.RATE_CEIL)) });
  }
  return out;
}

export interface ThrottlePoint {
  throttle: string;
  hours: number;
  p99: number;
}
export function throttleFrontier(p: SimParams, s: CanvasSimState): { points: ThrottlePoint[]; hypothetical: boolean; what: string } {
  const failed = s.failedNodeIds.some((id) => (RING as readonly string[]).includes(id));
  const hypothetical = !p.joining && !failed;
  const base = hypothetical ? { ...p, joining: true } : p;
  const points = THROTTLE_STEPS.map((t) => {
    const m = compute({ ...base, throttle: t }, s);
    const secs = failed ? m.windowS : m.joinS;
    return {
      throttle: String(t),
      hours: m.dead ? 720 : Math.min(720, finite(secs, K.TIME_CEIL_S) / 3600),
      p99: m.dead ? K.P99_CEIL_MS : Math.min(K.P99_CEIL_MS, finite(m.p99Ms, K.P99_CEIL_MS)),
    };
  });
  return { points, hypothetical, what: failed ? 'replace' : 'join' };
}

// ---------------------------------------------------------------------------
// §2.9 Failure presets

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  params: Partial<SimParams>;
  state: CanvasSimState;
}

export const PRESETS: FailurePreset[] = [
  {
    id: 'gc-pause',
    label: '12-second GC pause',
    blurb: 'Φ 5, 12 s pauses, auto-evict: 128 false suspicions/h. Then switch to Route around, raise Φ, or turn on local health.',
    params: { phi: 5, pauseS: 12, pauseRate: 2, onSuspicion: 'evict', localHealth: false, ng: 8 },
    state: { qps: 150_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'unthrottled',
    label: 'Unthrottled bootstrap',
    blurb: 'Add n9 at 1,000 MB/s zero-copy: joins in ≈20 min, donors saturate. Drag the throttle to 25.',
    params: { joining: true, throttle: 1000, path: 'zero', dataTB: 2 },
    state: { qps: 150_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'replace-16tb',
    label: 'Replace a 16 TB node',
    blurb: '1 token, 25 MB/s, row-by-row: 2 donors, ≈3.7 d at RF−1. Try 16 vnodes, then zero-copy at 200 MB/s.',
    params: { dataTB: 16, tokens: '1', throttle: 25, path: 'row' },
    state: { qps: 150_000, failedNodeIds: ['n3'], partitioned: false },
  },
  {
    id: 'az-split',
    label: 'AZ split with auto-evict',
    blurb: 'Both sides evict each other; the minority tries to re-create 10 TB on 3 nodes. Switch to Route around.',
    params: { onSuspicion: 'evict', phi: 8, dataTB: 2 },
    state: { qps: 150_000, failedNodeIds: [], partitioned: true },
  },
];
