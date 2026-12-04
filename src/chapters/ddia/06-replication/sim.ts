/**
 * "Topology Switchboard" model (spec §2). Pure and deterministic: the same params + canvas state
 * always produce the same output (seeded Monte Carlo for leaderless latency).
 *
 * Invariant: nothing returned from here contains Infinity or NaN. Lag is clamped at LAG_CEILING_MS
 * and every number that reaches a label, metric or chart goes through `finite()`.
 */
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasMetric,
  CanvasNode,
  CanvasSimState,
  EdgeStatus,
  MetricTone,
  NodeStatus,
  SimulationResult,
} from '@/components/lab';

// ---------------------------------------------------------------------------
// Parameters

export type Topology = 'sl' | 'ml' | 'll';
export type Arbiter = 'quorum' | 'naive';
export type Resolution = 'lww' | 'siblings' | 'crdt';
export type QuorumScope = 'global' | 'local';
export type ReplicaId = 'r1' | 'r2' | 'r3' | 'r4' | 'r5';

export interface SimParams {
  topology: Topology;
  /** 0.05–0.8 */
  writeFraction: number;
  /** Cross-region round trip, ms. 20–250 */
  rttMs: number;
  /** Fraction of writes on one hot key. 0–0.2 */
  hotKeyShare: number;
  /** 5–600 s */
  partitionDurationS: number;
  /** Failure-detection timeout T_d, s. 1–60 */
  detectionTimeoutS: number;
  semiSync: boolean;
  arbiter: Arbiter;
  resolution: Resolution;
  /** Clock skew between regions, ms. 0–500 */
  clockSkewMs: number;
  sticky: boolean;
  w: number;
  r: number;
  scope: QuorumScope;
  sloppy: boolean;
  slowReplica: ReplicaId | null;
  antiEntropy: boolean;
}

export const DEFAULT_PARAMS: SimParams = {
  topology: 'll',
  writeFraction: 0.3,
  rttMs: 75,
  hotKeyShare: 0.01,
  partitionDurationS: 60,
  detectionTimeoutS: 10,
  semiSync: false,
  arbiter: 'quorum',
  resolution: 'lww',
  clockSkewMs: 20,
  sticky: true,
  w: 3,
  r: 3,
  scope: 'global',
  sloppy: false,
  slowReplica: null,
  antiEntropy: true,
};

export const QPS_CONTROL = { min: 0, max: 200_000, step: 5_000, initial: 60_000 };

export const INITIAL_CANVAS: CanvasSimState = { qps: QPS_CONTROL.initial, failedNodeIds: [], partitioned: false };

// ---------------------------------------------------------------------------
// Constants (spec §2.4, indicative)

export const K = {
  LOCAL_RTT_MS: 1.0,
  SERVICE_MS: 1.0,
  TAIL_MEAN_MS: 2.0,
  SLOW_TAIL_MEAN_MS: 40.0,
  APPLY_CAP_WPS: 25_000,
  ELECTION_MS: 5_000,
  DNS_CLIENT_STALE_S: 60,
  EU_SHARE: 0.4,
  KEY_SPACE: 1_000_000,
  LAG_CEILING_MS: 5_000,
  PAUSES_PER_DAY: 50,
  PAUSE_SCALE_S: 0.8,
  ROAM_FRACTION: 0.3,
  MC_SAMPLES: 4_000,
  MC_SEED: 42,
} as const;

const US: ReplicaId[] = ['r1', 'r2', 'r3'];
const EU: ReplicaId[] = ['r4', 'r5'];
const ALL: ReplicaId[] = [...US, ...EU];
type Region = 'us' | 'eu';
const REGION_OF: Record<ReplicaId, Region> = { r1: 'us', r2: 'us', r3: 'us', r4: 'eu', r5: 'eu' };
const REGION_NAME: Record<Region, string> = { us: 'us-east-1', eu: 'eu-west-1' };

// ---------------------------------------------------------------------------
// Finite-value helpers

export function finite(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}

/** M/M/1-style apply-queue wait, clamped to a finite saturation ceiling. */
export function lagApply(writesPerSec: number): { ms: number; saturated: boolean } {
  const w = finite(writesPerSec);
  if (w >= K.APPLY_CAP_WPS) return { ms: K.LAG_CEILING_MS, saturated: true };
  const ms = Math.min(K.LAG_CEILING_MS, (1 / (K.APPLY_CAP_WPS - w)) * 1000);
  return { ms, saturated: ms >= K.LAG_CEILING_MS };
}

const SATURATED = '>5s (saturated)';

export function fmtMs(ms: number): string {
  const v = finite(ms, K.LAG_CEILING_MS);
  if (v >= K.LAG_CEILING_MS) return SATURATED;
  if (v < 1) return `${v.toFixed(2)} ms`;
  if (v < 10) return `${v.toFixed(1)} ms`;
  if (v < 1000) return `${Math.round(v)} ms`;
  return `${(v / 1000).toFixed(1)} s`;
}

/** Lag-derived durations: saturated apply queues show the ceiling label, not a number. */
function fmtLag(ms: number, saturated: boolean): string {
  return saturated ? SATURATED : fmtMs(ms);
}

export function fmtCount(n: number): string {
  const v = Math.max(0, finite(n));
  if (v < 10) return v.toFixed(v === 0 || Number.isInteger(v) ? 0 : 1);
  if (v < 1_000) return Math.round(v).toString();
  if (v < 1_000_000) return `${+(v / 1_000).toFixed(1)}k`;
  if (v < 1_000_000_000) return `${+(v / 1_000_000).toFixed(1)}M`;
  return `${+(v / 1_000_000_000).toFixed(1)}B`;
}

function fmtRate(n: number): string {
  const v = Math.max(0, finite(n));
  if (v === 0) return '0/s';
  if (v < 0.01) return '<0.01/s';
  if (v < 10) return `${v.toFixed(2)}/s`;
  return `${fmtCount(v)}/s`;
}

export function fmtPct(p: number): string {
  const v = Math.min(1, Math.max(0, finite(p)));
  if (v === 0) return '0%';
  if (v < 0.0001) return '<0.01%';
  if (v < 0.1) return `${(v * 100).toFixed(2)}%`;
  return `${(v * 100).toFixed(1)}%`;
}

// ---------------------------------------------------------------------------
// Layout (spec §2.1). r2, r3, r5 are nudged from the spec's coordinates so that no
// edge passes underneath an unrelated node box (r1→r4 would otherwise cross r3).

const REPLICA_SUBLABEL: Record<Topology, Record<ReplicaId, string>> = {
  sl: { r1: 'LEADER us-east-1a', r2: 'us-east-1b', r3: 'us-east-1c', r4: 'follower eu-west-1a', r5: 'eu-west-1b' },
  ml: { r1: 'LEADER (US) 1a', r2: 'us-east-1b', r3: 'us-east-1c', r4: 'LEADER (EU) 1a', r5: 'eu-west-1b' },
  ll: { r1: 'replica 1a', r2: 'us-east-1b', r3: 'us-east-1c', r4: 'replica 1a', r5: 'eu-west-1b' },
};

const REPLICA_POS: Record<ReplicaId, [number, number]> = {
  r1: [55, 12],
  r2: [80, 24],
  r3: [66, 46],
  r4: [55, 72],
  r5: [80, 86],
};

export function nodesFor(topology: Topology): CanvasNode[] {
  return [
    { id: 'cli-us', label: 'US clients', kind: 'client', x: 6, y: 30, sublabel: '60% of traffic', failable: false },
    { id: 'cli-eu', label: 'EU clients', kind: 'client', x: 6, y: 75, sublabel: '40% of traffic', failable: false },
    { id: 'co-us', label: 'US coordinator', kind: 'service', x: 26, y: 30, sublabel: 'api / coordinator' },
    { id: 'co-eu', label: 'EU coordinator', kind: 'service', x: 26, y: 75, sublabel: 'api / coordinator' },
    ...ALL.map((id) => ({
      id,
      label: id,
      kind: 'db' as const,
      x: REPLICA_POS[id][0],
      y: REPLICA_POS[id][1],
      sublabel: REPLICA_SUBLABEL[topology][id],
    })),
  ];
}

export const GROUPS: CanvasGroup[] = [
  { id: 'us', label: 'us-east-1', x: 45, y: 2, w: 44, h: 52 },
  { id: 'eu', label: 'eu-west-1', x: 45, y: 62, w: 44, h: 35 },
];

interface ModeEdges {
  edges: CanvasEdge[];
  /** Edge ids severed by the region partition: every cross-region edge. */
  crossRegion: string[];
}

export function edgesFor(topology: Topology): ModeEdges {
  const common: CanvasEdge[] = [
    { id: 'c-us', from: 'cli-us', to: 'co-us' },
    { id: 'c-eu', from: 'cli-eu', to: 'co-eu' },
  ];
  if (topology === 'sl') {
    return {
      edges: [
        ...common,
        { id: 'w-us', from: 'co-us', to: 'r1', label: 'writes' },
        { id: 'w-eu', from: 'co-eu', to: 'r1', label: 'writes' },
        { id: 'rd-us', from: 'co-us', to: 'r2', label: 'reads' },
        { id: 'rd-eu', from: 'co-eu', to: 'r4', label: 'reads' },
        { id: 'rep-12', from: 'r1', to: 'r2', async: true },
        { id: 'rep-13', from: 'r1', to: 'r3', async: true },
        { id: 'rep-14', from: 'r1', to: 'r4', async: true },
        { id: 'rep-45', from: 'r4', to: 'r5', async: true, label: 'cascading' },
      ],
      crossRegion: ['w-eu', 'rep-14'],
    };
  }
  if (topology === 'ml') {
    return {
      edges: [
        ...common,
        { id: 'ml-us', from: 'co-us', to: 'r1', label: 'writes + reads' },
        { id: 'ml-eu', from: 'co-eu', to: 'r4', label: 'writes + reads' },
        { id: 'rep-12', from: 'r1', to: 'r2', async: true },
        { id: 'rep-13', from: 'r1', to: 'r3', async: true },
        { id: 'rep-45', from: 'r4', to: 'r5', async: true },
        { id: 'x-14', from: 'r1', to: 'r4', async: true },
        { id: 'x-41', from: 'r4', to: 'r1', async: true },
      ],
      crossRegion: ['x-14', 'x-41'],
    };
  }
  const ll: CanvasEdge[] = [];
  const crossRegion: string[] = [];
  for (const co of ['us', 'eu'] as const) {
    for (const r of ALL) {
      const id = `ll-${co}-${r}`;
      ll.push({ id, from: `co-${co}`, to: r });
      if (REGION_OF[r] !== co) crossRegion.push(id);
    }
  }
  return { edges: [...common, ...ll], crossRegion };
}

// ---------------------------------------------------------------------------
// Shared derivations (spec §2.4)

interface Derived {
  writes: number;
  reads: number;
  writesUS: number;
  writesEU: number;
  lag: { ms: number; saturated: boolean };
  /** Cross-region replication window Δ, ms. */
  deltaMs: number;
  /** In-region replication window, ms. */
  deltaLocalMs: number;
}

function derive(qps: number, p: SimParams): Derived {
  const writes = finite(qps) * p.writeFraction;
  const lag = lagApply(writes);
  return {
    writes,
    reads: finite(qps) - writes,
    writesUS: writes * (1 - K.EU_SHARE),
    writesEU: writes * K.EU_SHARE,
    lag,
    deltaMs: p.rttMs / 2 + lag.ms,
    deltaLocalMs: K.LOCAL_RTT_MS / 2 + lag.ms,
  };
}

/** Concurrent-write rate for one key written at λA and λB within window Δc (seconds). */
export function conflictRate(la: number, lb: number, dcS: number): number {
  return finite(la * (1 - Math.exp(-lb * dcS)) + lb * (1 - Math.exp(-la * dcS)));
}

function tone(bad: boolean, warn = false): MetricTone {
  return bad ? 'bad' : warn ? 'warn' : 'ok';
}

interface Builder {
  nodes: Record<string, Partial<NodeStatus>>;
  edges: Record<string, Partial<EdgeStatus>>;
  metrics: CanvasMetric[];
  events: string[];
}

function newBuilder(): Builder {
  return { nodes: {}, edges: {}, metrics: [], events: [] };
}

function commonEvents(b: Builder, d: Derived, down: (id: string) => boolean) {
  if (d.lag.saturated) {
    b.events.push(
      `Apply queue saturated: ${fmtCount(d.writes)} writes/s exceeds one replica's apply capacity (25k/s). Lag is shown at the 5 s ceiling (${SATURATED}) and is still growing in reality.`,
    );
    // More specific states set earlier (2nd LEADER, GC pause) win over the generic saturation marker.
    for (const r of ALL) if (!down(r)) b.nodes[r] = { health: 'degraded', note: 'apply saturated', ...b.nodes[r] };
  }
  for (const co of ['us', 'eu'] as const) {
    if (down(`co-${co}`)) {
      b.events.push(
        `${co.toUpperCase()} coordinator down: ${co.toUpperCase()} clients can neither read nor write (no client-side failover modelled).`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// A. Single-leader

function simulateSL(s: CanvasSimState, p: SimParams): SimulationResult {
  const b = newBuilder();
  const d = derive(s.qps, p);
  const down = (id: string) => s.failedNodeIds.includes(id);
  const part = s.partitioned;
  const T = p.partitionDurationS;
  const Td = p.detectionTimeoutS;
  const outageS = Td + K.ELECTION_MS / 1000;

  // Who leads after failures. The quorum arbiter (3 US + 2 EU voters) can only elect on the US side
  // during a partition, because the EU side has 2 of 5 votes.
  let leader: ReplicaId | null = 'r1';
  let lostOnFailover = 0;
  if (down('r1')) {
    const usFollowers = (['r2', 'r3'] as const).filter((r) => !down(r));
    if (p.semiSync && !down('r2')) {
      leader = 'r2';
      lostOnFailover = 0;
    } else if (usFollowers.length > 0) {
      leader = usFollowers[0];
      lostOnFailover = d.writes * (d.deltaLocalMs / 1000);
    } else if (!down('r4') && !(part && p.arbiter === 'quorum')) {
      leader = 'r4';
      lostOnFailover = d.writes * (d.deltaMs / 1000);
    } else {
      leader = null;
    }
  }

  // Naive per-region heartbeat: the EU side promotes r4 once the partition outlasts T_d.
  const splitBrain = part && p.arbiter === 'naive' && T > Td && !down('r4') && leader !== 'r4' && leader !== null;
  const divergent = splitBrain ? d.writesEU * Math.max(0, T - Td) : 0;
  const leaderRegion: Region | null = leader ? REGION_OF[leader] : null;

  // Availability per region.
  const usAvail = !down('co-us') && leader !== null && !(part && leaderRegion === 'eu');
  const euAvail = !down('co-eu') && (splitBrain || (leader !== null && !(part && leaderRegion === 'us')));

  // Latency.
  const semi = p.semiSync && !down('r2') && leaderRegion === 'us' ? K.LOCAL_RTT_MS : 0;
  const local = K.LOCAL_RTT_MS + K.SERVICE_MS + semi;
  const remote = p.rttMs + K.SERVICE_MS + semi;
  const usP50 = leaderRegion === 'eu' ? remote : local;
  const euP50 = splitBrain || leaderRegion === 'eu' ? K.LOCAL_RTT_MS + K.SERVICE_MS : remote;

  // Nodes.
  if (leader && leader !== 'r1') b.nodes[leader] = { note: 'LEADER (promoted)' };
  if (splitBrain) b.nodes.r4 = { health: 'critical', note: '2nd LEADER' };
  if (down('r4') && !down('r5')) b.nodes.r5 = { health: 'degraded', note: 'stalled (r4 down)' };

  // Edges.
  const lagLocal = fmtLag(d.deltaLocalMs, d.lag.saturated);
  const lagRemote = fmtLag(d.deltaMs, d.lag.saturated);
  b.edges['w-us'] = { label: `writes · ${fmtMs(usP50)}` };
  b.edges['w-eu'] = { label: `writes · ${fmtMs(remote)}` };
  b.edges['rep-12'] = { label: lagLocal };
  b.edges['rep-13'] = { label: lagLocal };
  b.edges['rep-14'] = { label: part ? 'partitioned' : lagRemote };
  b.edges['rep-45'] = { label: `cascading · ${fmtLag(d.deltaMs + d.deltaLocalMs, d.lag.saturated)}` };

  // Metrics (spec §2.6: availability · EU p50 · EU lag · outage · data at risk).
  const euAvailText = !euAvail ? '0%' : splitBrain ? '100% (split brain)' : '100%';
  b.metrics.push({
    label: 'Write availability US / EU',
    value: `${usAvail ? '100%' : '0%'} / ${euAvailText}`,
    tone: tone(!usAvail || !euAvail || splitBrain),
  });
  b.metrics.push({
    label: 'EU write p50',
    value: euAvail ? fmtMs(euP50) : 'n/a (unavailable)',
    tone: !euAvail ? 'bad' : euP50 > 100 ? 'warn' : 'neutral',
  });
  b.metrics.push({
    label: 'Replication lag (EU)',
    value: part ? `${T} s (partitioned)` : down('r4') ? 'r4 down' : lagRemote,
    tone: tone(part || d.lag.saturated || d.deltaMs > 1000, d.deltaMs > 200),
  });
  b.metrics.push({
    label: 'Write outage on failover',
    value: `${outageS.toFixed(0)} s`,
    tone: down('r1') ? 'bad' : 'neutral',
    hint: `T_d (${Td} s) + election (${K.ELECTION_MS / 1000} s)`,
  });
  const atRisk = p.semiSync && !down('r2') ? 0 : d.writes * (d.deltaLocalMs / 1000);
  b.metrics.push(
    down('r1')
      ? { label: 'Lost on this failover', value: `${fmtCount(lostOnFailover)} writes`, tone: tone(lostOnFailover > 0) }
      : {
          label: 'Data at risk',
          value: atRisk === 0 ? '0 writes (semi-sync)' : `${fmtCount(atRisk)} writes`,
          tone: atRisk === 0 ? 'ok' : 'neutral',
          hint: 'Acknowledged writes lost if the leader dies now: writes × in-region lag',
        },
  );
  if (Td < 2) {
    const pPause = Math.exp(-Td / K.PAUSE_SCALE_S);
    const pFalse = 1 - Math.exp(-K.PAUSES_PER_DAY * pPause);
    b.metrics.push({
      label: 'False failover risk',
      value: `high · ${fmtPct(pFalse)}/day`,
      tone: 'bad',
      hint: 'P ≈ 1 − exp(−pauses/day × P(pause > T_d)), 50 pauses/day, P(pause > t) = exp(−t / 0.8 s)',
    });
  }

  // Events: why.
  commonEvents(b, d, down);
  if (down('r1')) {
    if (leader === null) {
      b.events.push(
        part && p.arbiter === 'quorum'
          ? 'Leader r1 down and no live US follower: the EU side holds only 2 of 5 arbiter votes, so nobody can be elected. Writes are unavailable everywhere.'
          : 'Leader r1 down and no eligible follower alive: writes are unavailable.',
      );
    } else {
      b.events.push(
        `Leader r1 down: writes fail for T_d + election ≈ ${outageS.toFixed(0)} s, then ${leader} is promoted${
          leader === 'r2' && p.semiSync ? ' (semi-sync follower: it has every acknowledged commit)' : ' (lowest-lag live follower)'
        }.`,
      );
      b.events.push(
        lostOnFailover > 0
          ? `Async replication: ${fmtCount(lostOnFailover)} acknowledged writes (writes × ${leader === 'r4' ? 'Δ' : 'Δ_local'}) never reached ${leader} and are lost.`
          : 'Semi-sync follower promoted: no acknowledged writes are lost.',
      );
    }
    b.events.push(
      "Old leader must be fenced (STONITH / epoch token) before it rejoins, or its un-replicated writes come back as conflicts.",
    );
  }
  if (Td < 2) {
    b.events.push(
      `T_d = ${Td} s: a 2 s GC pause or gray network failure now triggers failover. Each failover itself loses writes × Δ ≈ ${fmtCount(
        d.writes * (d.deltaLocalMs / 1000),
      )} writes.`,
    );
  }
  if (part) {
    if (p.arbiter === 'quorum') {
      b.events.push(
        `Partition, quorum arbiter: us-east-1 holds 3 of 5 votes, so r1 keeps leadership. EU writes fail (0%). EU reads continue from r4/r5 but are stale by up to the partition duration (${T} s).`,
      );
    } else if (splitBrain) {
      b.events.push(
        `Partition, naive per-region heartbeat: after T_d = ${Td} s the EU side promoted r4. r1 and r4 both accept writes: split brain. Divergent writes = writesEU × (${T} − ${Td}) s ≈ ${fmtCount(divergent)}.`,
      );
      b.events.push(
        'This is GitHub, 21 Oct 2018: 43 s of lost connectivity, Orchestrator promoted cross-country primaries, 954 un-replicated writes on one cluster and 24h11m of degraded service.',
      );
    } else if (p.arbiter === 'naive') {
      b.events.push(
        `Partition shorter than T_d (${T} s ≤ ${Td} s): no promotion yet, so EU writes simply failed for ${T} s. Lengthen the partition to see split brain.`,
      );
    }
  }
  if (p.semiSync) {
    b.events.push(
      down('r2')
        ? 'Semi-sync follower r2 is down: commits block until the leader falls back to async (most configurations do, silently), so RPO is no longer 0.'
        : 'Semi-sync on: r2 acknowledges every commit, so an in-region failover loses nothing. US write p50 pays one extra in-region round trip.',
    );
  }
  if (down('r4') && !down('r5')) {
    b.events.push('r5 replicates from r4 (cascading): while r4 is down, r5 receives nothing and EU reads served from it go stale.');
  }
  if (!part && !down('r1') && !d.lag.saturated) {
    b.events.push(
      `EU writes cross the Atlantic to r1: EU write p50 ≈ RTT + service = ${fmtMs(remote)}. That is the latency multi-leader and leaderless topologies try to remove.`,
    );
  }

  return b;
}

// ---------------------------------------------------------------------------
// B. Multi-leader

function simulateML(s: CanvasSimState, p: SimParams): SimulationResult {
  const b = newBuilder();
  const d = derive(s.qps, p);
  const down = (id: string) => s.failedNodeIds.includes(id);
  const part = s.partitioned;
  const T = p.partitionDurationS;
  const h = p.hotKeyShare;

  const usLeaderDown = down('r1');
  const euLeaderDown = down('r4');
  const leaderDown = usLeaderDown || euLeaderDown;

  // Conflict window.
  const dcMs = p.resolution === 'lww' ? Math.max(d.deltaMs, p.clockSkewMs) : d.deltaMs;
  const dcS = dcMs / 1000;
  // Sticky routing cuts cross-region writes to cold keys 100×, until failover moves users.
  const coldMult = p.sticky && !leaderDown ? 0.01 : 1;

  const hotConflicts = conflictRate(d.writesUS * h, d.writesEU * h, dcS);
  const coldPerKey = conflictRate(
    (d.writesUS * (1 - h)) / K.KEY_SPACE,
    (d.writesEU * (1 - h)) / K.KEY_SPACE,
    dcS,
  );
  const coldConflicts = finite(coldPerKey * K.KEY_SPACE * coldMult);
  const conflicts = part ? 0 : finite(hotConflicts + coldConflicts);

  // Partition: both sides write for T seconds, conflicts surface at heal.
  const divergent = part ? d.writes * T : 0;
  const healHot = conflictRate(d.writesUS * h, d.writesEU * h, T) * T;
  const healCold =
    conflictRate((d.writesUS * (1 - h)) / K.KEY_SPACE, (d.writesEU * (1 - h)) / K.KEY_SPACE, T) *
    T *
    K.KEY_SPACE *
    (p.sticky ? 0.01 : 1);
  const atHeal = part ? finite(healHot + healCold) : 0;

  const local = K.LOCAL_RTT_MS + K.SERVICE_MS;
  const regionWrite = (r: Region) => {
    if (down(`co-${r}`)) return 'down';
    if ((r === 'us' && usLeaderDown) || (r === 'eu' && euLeaderDown)) return `failing (~${K.DNS_CLIENT_STALE_S} s DNS)`;
    return fmtMs(local);
  };

  // Nodes / edges.
  const crossLabel = part ? 'partitioned' : `${fmtRate(conflicts)} conflicts`;
  b.edges['x-14'] = { label: crossLabel };
  b.edges['x-41'] = { label: `Δc ${fmtLag(dcMs, d.lag.saturated)}` };
  b.edges['rep-12'] = { label: fmtLag(d.deltaLocalMs, d.lag.saturated) };
  b.edges['rep-13'] = { label: fmtLag(d.deltaLocalMs, d.lag.saturated) };
  b.edges['rep-45'] = { label: fmtLag(d.deltaLocalMs, d.lag.saturated) };
  if (part) {
    b.nodes.r1 = { health: 'critical', note: 'diverging' };
    b.nodes.r4 = { health: 'critical', note: 'diverging' };
  }

  // Metrics (spec §2.6).
  const writeBad = usLeaderDown || euLeaderDown || down('co-us') || down('co-eu');
  b.metrics.push({ label: 'Write p50 US / EU', value: `${regionWrite('us')} / ${regionWrite('eu')}`, tone: tone(writeBad) });
  b.metrics.push({
    label: 'Conflicts/s',
    value: part ? 'deferred to heal' : fmtRate(conflicts),
    tone: part ? 'bad' : conflicts > 0.1 ? 'warn' : 'ok',
    hint: 'c(λA, λB, Δc) = λA(1 − e^(−λB·Δc)) + λB(1 − e^(−λA·Δc)), hot key + cold keys',
  });
  if (p.resolution === 'lww') {
    b.metrics.push({ label: 'Silently lost writes/s', value: fmtRate(conflicts), tone: tone(conflicts > 0.1) });
  } else if (p.resolution === 'siblings') {
    b.metrics.push({ label: 'Siblings created/s', value: fmtRate(conflicts), tone: conflicts > 0.1 ? 'warn' : 'ok' });
  } else {
    const oversell = part ? 0 : hotConflicts;
    b.metrics.push({
      label: 'Oversell/s (lost writes: 0)',
      value: fmtRate(oversell),
      tone: tone(oversell > 0.1),
      hint: 'CRDT counter: no write is lost, but stock ≥ 0 is not enforced. Hot-key term only.',
    });
  }
  b.metrics.push({
    label: 'Divergent writes (partition)',
    value: part ? fmtCount(divergent) : '—',
    tone: part ? 'bad' : 'neutral',
  });
  b.metrics.push({
    label: p.resolution === 'lww' ? 'Conflicts at heal (= writes lost)' : 'Conflicts at heal',
    value: part ? fmtCount(atHeal) : '—',
    tone: part && atHeal > 0 ? 'bad' : 'neutral',
  });
  if (!p.sticky) {
    const ryw = d.reads * K.ROAM_FRACTION * Math.min(1, d.deltaMs / 1000);
    b.metrics.push({
      label: 'Read-your-writes violations/s',
      value: fmtRate(ryw),
      tone: tone(ryw > 0.1),
      hint: 'reads × roam fraction (0.3) × min(1, Δ / 1 s)',
    });
  }

  // Events.
  commonEvents(b, d, down);
  if (!part && p.resolution === 'lww') {
    b.events.push(
      `LWW keeps the write with the highest timestamp; the other is discarded with no error. Window Δc = max(Δ, skew) = max(${fmtLag(
        d.deltaMs,
        d.lag.saturated,
      )}, ${p.clockSkewMs} ms): skew makes a causally later write lose even when it isn't concurrent.`,
    );
    if (h >= 0.05) {
      b.events.push(
        `Hot key carries ${(h * 100).toFixed(0)}% of writes: ${fmtRate(hotConflicts)} of the conflicts are on it. On a stock counter every lost decrement is an oversold unit (flash sale).`,
      );
    }
  }
  if (p.resolution === 'siblings') {
    b.events.push('Siblings: both versions are kept and the app must merge. Deleted cart items can reappear (Dynamo §4.4).');
  }
  if (p.resolution === 'crdt') {
    b.events.push("CRDTs converge, but they don't enforce invariants. Stock can go negative.");
  }
  if (p.sticky && !leaderDown && !part) {
    b.events.push(
      `Sticky home region cuts cold-key conflicts 100× (${fmtRate(coldConflicts)}), but the hot key is written from both regions regardless (${fmtRate(hotConflicts)}).`,
    );
  }
  for (const [r, isDown, other] of [
    ['US', usLeaderDown, 'EU'],
    ['EU', euLeaderDown, 'US'],
  ] as const) {
    if (!isDown) continue;
    b.events.push(
      `${r} leader down: the ${other} region stays writable. ${r} clients keep failing writes for ~${K.DNS_CLIENT_STALE_S} s (client DNS cache), then move to ${other}.`,
    );
    b.events.push(
      'Moved users break sticky routing, so the cold-key conflict multiplier jumps from 0.01 to 1. Conflicts are rare only while routing is stable.',
    );
  }
  if (part) {
    b.events.push(
      `Partition: both leaders keep accepting writes. ${fmtCount(divergent)} divergent writes over ${T} s; at heal ${fmtCount(atHeal)} of them conflict${
        p.resolution === 'lww' ? ', and with LWW each conflict is a lost write' : ''
      }.`,
    );
  }
  return b;
}

// ---------------------------------------------------------------------------
// C. Leaderless

/** mulberry32 PRNG: deterministic, so simulate() stays pure. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** PBS-style staleness (Bailis et al. 2012). Probability a read of R replicas misses a write acked by W of N, t ms later. */
export function pStale(N: number, W: number, R: number, tMs: number, deltaMs: number): number {
  const w = Math.max(0, Math.min(N, Math.round(W)));
  if (R > N || R < 1) return 0;
  const p = Math.exp(-Math.max(0, tMs) / Math.max(deltaMs, 1e-6));
  const k = N - w;
  let sum = 0;
  for (let m = 0; m <= k; m++) {
    const binom = choose(k, m) * p ** m * (1 - p) ** (k - m);
    sum += binom * (m >= R ? choose(m, R) / choose(N, R) : 0);
  }
  return Math.min(1, Math.max(0, finite(sum)));
}

interface CoordView {
  region: Region;
  down: boolean;
  home: ReplicaId[];
  reachable: ReplicaId[];
  W: number;
  R: number;
  /** Hinted copies used to reach W (sloppy quorum). */
  hintsUsed: number;
  writeOk: boolean;
  readOk: boolean;
  write: { p50: number; p99: number } | null;
  read: { p50: number; p99: number } | null;
}

function quantiles(xs: number[]): { p50: number; p99: number } {
  xs.sort((a, b) => a - b);
  const at = (q: number) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))];
  return { p50: finite(at(0.5)), p99: finite(at(0.99)) };
}

function coordinatorView(region: Region, s: CanvasSimState, p: SimParams, seedOffset: number): CoordView {
  const failed = (id: string) => s.failedNodeIds.includes(id);
  const localReplicas = region === 'us' ? US : EU;
  const home = p.scope === 'global' ? ALL : localReplicas;
  const N = home.length;
  const W = p.scope === 'global' ? Math.min(p.w, N) : Math.floor(N / 2) + 1;
  const R = p.scope === 'global' ? Math.min(p.r, N) : Math.floor(N / 2) + 1;
  const coordDown = failed(`co-${region}`);
  const reachable = home.filter((r) => !failed(r) && !(s.partitioned && REGION_OF[r] !== region));

  // Sloppy quorum (indicative): a live local node can hold one hinted copy for each unreachable home replica.
  const liveLocal = localReplicas.filter((r) => !failed(r));
  const missing = N - reachable.length;
  const fallbacks = p.sloppy ? Math.min(missing, liveLocal.length) : 0;
  const strictOk = reachable.length >= W;
  const sloppyOk = p.sloppy && reachable.length + fallbacks >= W;
  const writeOk = !coordDown && (strictOk || sloppyOk);
  const hintsUsed = writeOk && !strictOk ? W - reachable.length : 0;
  const readOk = !coordDown && reachable.length >= R;

  // Seeded Monte Carlo of W-th / R-th order statistics.
  const rand = mulberry32(K.MC_SEED + seedOffset);
  const draw = (r: ReplicaId) => {
    const d = REGION_OF[r] === region ? K.LOCAL_RTT_MS : p.rttMs;
    const mean = p.slowReplica === r ? K.SLOW_TAIL_MEAN_MS : K.TAIL_MEAN_MS;
    return d + K.SERVICE_MS - mean * Math.log(1 - rand());
  };
  const writes: number[] = [];
  const reads: number[] = [];
  if (!coordDown && (writeOk || readOk)) {
    const responders = reachable;
    const hintNodes = liveLocal.slice(0, hintsUsed);
    for (let i = 0; i < K.MC_SAMPLES; i++) {
      const xs = responders.map(draw);
      if (readOk) reads.push([...xs].sort((a, b) => a - b)[R - 1]);
      if (writeOk) {
        const ws = hintNodes.length ? [...xs, ...hintNodes.map(draw)] : xs;
        ws.sort((a, b) => a - b);
        writes.push(ws[W - 1]);
      }
    }
  }

  return {
    region,
    down: coordDown,
    home,
    reachable,
    W,
    R,
    hintsUsed,
    writeOk,
    readOk,
    write: writes.length ? quantiles(writes) : null,
    read: reads.length ? quantiles(reads) : null,
  };
}

function fmtLat(q: { p50: number; p99: number } | null): string {
  if (!q) return 'fail';
  return `${Math.round(q.p50)}/${Math.round(q.p99)}`;
}

/** Staleness inputs shared by the metric and the chart. */
function stalenessModel(s: CanvasSimState, p: SimParams) {
  const d = derive(s.qps, p);
  const us = coordinatorView('us', s, p, 0);
  const eu = coordinatorView('eu', s, p, 1);
  const anyHomeMissing = [us, eu].some((c) => c.reachable.length < c.home.length);
  const hintsUsed = Math.max(us.hintsUsed, eu.hintsUsed);
  const wEff = p.sloppy && anyHomeMissing ? Math.max(0, p.w - hintsUsed) : p.w;
  return { d, us, eu, anyHomeMissing, hintsUsed, wEff };
}

export interface StalenessPoint {
  t: number;
  pStale: number;
}

/** P_stale(t) for t ∈ [0, 500] ms (global), or cross-region e^(−t/Δ) (local scope). Always finite. */
export function stalenessCurve(s: CanvasSimState, p: SimParams): {
  points: StalenessPoint[];
  at: { t0: number; t10: number; t100: number };
  label: string;
} {
  const { d, wEff } = stalenessModel(s, p);
  const f =
    p.scope === 'global'
      ? (t: number) => pStale(5, wEff, Math.min(p.r, 5), t, d.deltaMs)
      : (t: number) => Math.min(1, Math.max(0, finite(Math.exp(-t / Math.max(d.deltaMs, 1e-6)))));
  const points = Array.from({ length: 51 }, (_, i) => {
    const t = i * 10;
    return { t, pStale: finite(f(t)) };
  });
  return {
    points,
    at: { t0: f(0), t10: f(10), t100: f(100) },
    label:
      p.scope === 'global'
        ? `P_stale(t), N=5, W=${wEff}${wEff !== p.w ? ' (home copies)' : ''}, R=${Math.min(p.r, 5)}`
        : 'Cross-region staleness e^(−t/Δ) under LOCAL_QUORUM',
  };
}

function simulateLL(s: CanvasSimState, p: SimParams): SimulationResult {
  const b = newBuilder();
  const down = (id: string) => s.failedNodeIds.includes(id);
  const { d, us, eu, anyHomeMissing, hintsUsed, wEff } = stalenessModel(s, p);
  const global = p.scope === 'global';

  // Node notes.
  const hotLoad = d.writes * p.hotKeyShare;
  const hot = hotLoad > K.APPLY_CAP_WPS / 5;
  for (const r of ALL) {
    if (down(r)) continue;
    if (hot) b.nodes[r] = { health: 'degraded', note: 'hot partition' };
    if (p.slowReplica === r) b.nodes[r] = { health: 'degraded', note: 'GC pause (+40 ms tail)' };
  }

  // Edges: cross-region edges are idle under LOCAL_QUORUM; hinted copies are labelled.
  for (const c of [us, eu]) {
    for (const r of ALL) {
      const id = `ll-${c.region}-${r}`;
      const inHome = c.home.includes(r);
      if (!inHome) b.edges[id] = { state: 'idle' };
    }
    if (c.hintsUsed > 0) {
      const local = (c.region === 'us' ? US : EU).filter((r) => !down(r)).slice(0, c.hintsUsed);
      for (const r of local) b.edges[`ll-${c.region}-${r}`] = { label: '+ hinted copy' };
    }
  }

  // Overlap badge.
  let overlap: CanvasMetric;
  if (p.sloppy && anyHomeMissing) {
    overlap = {
      label: 'Quorum overlap',
      value: 'NOT guaranteed (sloppy)',
      tone: 'bad',
      hint: 'Hinted copies live outside the home replica set and do not serve reads.',
    };
  } else if (!global) {
    overlap = {
      label: 'Quorum overlap',
      value: 'per region only',
      tone: 'warn',
      hint: 'LOCAL_QUORUM: W_local + R_local > N_local inside each region. A read in the other region never overlapped the write. ≠ linearizable.',
    };
  } else if (p.w + p.r > 5) {
    overlap = {
      label: 'Quorum overlap',
      value: 'Quorums overlap',
      tone: 'ok',
      hint: '≠ linearizable: concurrent writes, partial-write leftovers and read-repair races remain.',
    };
  } else {
    overlap = { label: 'Quorum overlap', value: 'Partial quorum', tone: 'warn', hint: 'W + R ≤ N: a read may miss the latest write entirely.' };
  }

  const curve = stalenessCurve(s, p);
  const stale = global ? curve.at.t10 : curve.at.t100;

  const worstWriteP99 = Math.max(us.write?.p99 ?? 0, eu.write?.p99 ?? 0);
  const worstReadP99 = Math.max(us.read?.p99 ?? 0, eu.read?.p99 ?? 0);

  b.metrics.push({
    label: 'Write p50/p99 ms (US · EU)',
    value: `${fmtLat(us.write)} · ${fmtLat(eu.write)}`,
    tone: !us.writeOk || !eu.writeOk ? 'bad' : worstWriteP99 > 100 ? 'warn' : 'neutral',
  });
  b.metrics.push({
    label: 'Read p99 ms (US · EU)',
    value: `${us.read ? Math.round(us.read.p99) : 'fail'} · ${eu.read ? Math.round(eu.read.p99) : 'fail'}`,
    tone: !us.readOk || !eu.readOk ? 'bad' : worstReadP99 > 100 ? 'warn' : 'neutral',
  });
  b.metrics.push(overlap);
  b.metrics.push({
    label: global ? 'P_stale @ 10 ms' : 'P_stale x-region @ 100 ms',
    value: fmtPct(stale),
    tone: stale > 0.1 ? 'bad' : stale > 0.01 ? 'warn' : 'ok',
  });
  b.metrics.push({
    label: 'Write availability US / EU',
    value: `${us.writeOk ? '100%' : '0%'} / ${eu.writeOk ? '100%' : '0%'}`,
    tone: tone(!us.writeOk || !eu.writeOk),
  });

  // Events.
  commonEvents(b, d, down);
  const lagText = fmtLag(d.deltaMs, d.lag.saturated);

  if (global && eu.writeOk && eu.W > eu.reachable.filter((r) => REGION_OF[r] === 'eu').length && eu.hintsUsed === 0) {
    b.events.push(
      `Global scope, W=${eu.W}: the EU coordinator has only 2 local replicas, so it needs at least one US ack. EU write p50 ≈ RTT (${Math.round(
        eu.write?.p50 ?? 0,
      )} ms) while the US stays local.`,
    );
  }
  if (!global) {
    b.events.push(
      `LOCAL_QUORUM: W=R=2 of 3 in US and 2 of 2 in EU, so both regions stay local. A read in the other region sees the write only after Δ ≈ ${lagText} (P_stale @ 100 ms = ${fmtPct(
        curve.at.t100,
      )}).`,
    );
  }
  if (s.partitioned && global) {
    if (us.writeOk && eu.writeOk) {
      b.events.push(
        `Both sides of the partition accept writes for the same keys (W=${p.w}${eu.hintsUsed ? ' reached with hints' : ''}). Quorums can't prevent divergence when W ≤ minority size. Rule of thumb: W > N/2.`,
      );
    } else if (!eu.writeOk && us.writeOk) {
      b.events.push(
        `Partition: the EU coordinator reaches only r4, r5 (2 < W=${p.w}), so EU writes fail. The US side (3 replicas) stays writable: the majority side wins.`,
      );
    }
  }
  if (hintsUsed > 0) {
    b.events.push(
      `Sloppy quorum: a coordinator reached W=${p.w} by storing ${hintsUsed} hinted cop${hintsUsed === 1 ? 'y' : 'ies'} on local nodes. The write "succeeded", but only ${wEff} home replica${
        wEff === 1 ? '' : 's'
      } hold it, so W + R > N no longer guarantees a read sees it.`,
    );
  }
  const downReplicas = ALL.filter((r) => down(r));
  if (downReplicas.length > 0) {
    const hintsPerSec = d.writes * (downReplicas.length / 5);
    b.events.push(
      `${downReplicas.join(', ')} down: hinted handoff stores ${fmtRate(hintsPerSec)} hints (writes × ${downReplicas.length}/5). Hint backlog after 10 min ≈ ${fmtCount(
        hintsPerSec * 600,
      )}. Hints are kept only for max_hint_window (Cassandra default 3 h).`,
    );
  }
  if (!p.antiEntropy) {
    b.events.push(
      'Anti-entropy off: keys that are never read stay divergent. Tombstones older than gc_grace (Cassandra default 10 days) will resurrect deleted data after the node returns.',
    );
  }
  if (p.slowReplica && !down(p.slowReplica)) {
    const allW = [us, eu].some((c) => c.writeOk && c.W >= c.reachable.length + c.hintsUsed);
    b.events.push(
      allW
        ? 'W = all reachable replicas: every request waits for the slowest node (p99 ≈ slow tail). Lower W or hedge.'
        : `Slow ${p.slowReplica} only raises p99 when it is among the first W responders. With W below the reachable count, the fastest replicas hide it.`,
    );
  }
  if (hot) {
    b.events.push(
      `Hot key: ${fmtCount(hotLoad)} writes/s on one key exceeds the per-key limit (~5k/s, indicative). Replication spreads copies, not load. A hot key is hot on every replica (Discord's hot-channel problem).`,
    );
  }
  if (!us.writeOk && !s.partitioned && !down('co-us')) {
    b.events.push(`US writes fail: only ${us.reachable.length} home replicas reachable, W=${us.W}.`);
  }
  if (!eu.writeOk && !s.partitioned && !down('co-eu')) {
    b.events.push(`EU writes fail: only ${eu.reachable.length} home replicas reachable, W=${eu.W}.`);
  }

  return b;
}

// ---------------------------------------------------------------------------
// Factory

export function makeSimulate(p: SimParams): (s: CanvasSimState) => SimulationResult {
  if (p.topology === 'sl') return (s) => simulateSL(s, p);
  if (p.topology === 'ml') return (s) => simulateML(s, p);
  return (s) => simulateLL(s, p);
}

// ---------------------------------------------------------------------------
// Failure presets (spec §2.6a)

export interface FailurePreset {
  id: string;
  label: string;
  blurb: string;
  params: Partial<SimParams>;
  state: CanvasSimState;
}

export const PRESETS: FailurePreset[] = [
  {
    id: 'github-2018',
    label: 'GitHub 2018 Naive Partition',
    blurb: 'Single-leader, per-region heartbeat, 43 s partition: watch r4 become a second leader.',
    params: { topology: 'sl', arbiter: 'naive', partitionDurationS: 43, detectionTimeoutS: 10 },
    state: { qps: 60_000, failedNodeIds: [], partitioned: true },
  },
  {
    id: 'flash-sale',
    label: 'Flash-Sale LWW Oversell',
    blurb: 'Multi-leader, LWW, 10% of writes on one SKU, 100 ms skew: sticky routing does not save the hot key.',
    params: { topology: 'ml', resolution: 'lww', hotKeyShare: 0.1, clockSkewMs: 100, sticky: true },
    state: { qps: 120_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'slow-w-all',
    label: 'Slow Replica at W=ALL',
    blurb: 'Leaderless, W=5, R=1, r2 in a GC pause: every write waits for the slowest node.',
    params: { topology: 'll', scope: 'global', w: 5, r: 1, slowReplica: 'r2' },
    state: { qps: 60_000, failedNodeIds: [], partitioned: false },
  },
  {
    id: 'sloppy-partition',
    label: 'Sloppy Quorum Partition',
    blurb: 'Leaderless, W=R=3, sloppy quorum on, regions partitioned: both sides keep writing.',
    params: { topology: 'll', scope: 'global', w: 3, r: 3, sloppy: true },
    state: { qps: 60_000, failedNodeIds: [], partitioned: true },
  },
];

export const REGION_LABEL = REGION_NAME;
