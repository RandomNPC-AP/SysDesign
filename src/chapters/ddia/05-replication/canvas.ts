import type { CanvasEdge, CanvasNode, CanvasSimState, SimulationResult } from '@/components/lab';

// Single-leader, asynchronous replication with read replicas.

export const nodes: CanvasNode[] = [
  { id: 'client', label: 'Clients', kind: 'client', x: 9, y: 50, failable: false },
  { id: 'api', label: 'API tier', kind: 'service', x: 31, y: 50, sublabel: 'stateless ×6', capacityQps: 60_000 },
  { id: 'leader', label: 'Leader', kind: 'db', x: 60, y: 22, sublabel: 'us-east-1a' },
  { id: 'f1', label: 'Follower 1', kind: 'db', x: 88, y: 50, sublabel: 'us-east-1b' },
  { id: 'f2', label: 'Follower 2', kind: 'db', x: 60, y: 80, sublabel: 'us-east-1c' },
];

export const edges: CanvasEdge[] = [
  { id: 'c-api', from: 'client', to: 'api' },
  { id: 'api-leader', from: 'api', to: 'leader', label: 'writes' },
  { id: 'api-f1', from: 'api', to: 'f1', label: 'reads' },
  { id: 'api-f2', from: 'api', to: 'f2', label: 'reads' },
  { id: 'l-f1', from: 'leader', to: 'f1', async: true },
  { id: 'l-f2', from: 'leader', to: 'f2', async: true },
];

/** Edges cut by the partition toggle: the leader's AZ loses its replication links. */
export const partitionSevers = ['l-f1', 'l-f2'];

const WRITE_FRACTION = 0.2;
const LEADER_WRITE_CAPACITY = 9_000; // writes/s before the WAL sender falls behind
const FOLLOWER_READ_CAPACITY = 30_000; // reads/s per follower

/** Replication lag (s) as a function of write rate. Grows sharply near the leader's ceiling. */
export function lagSeconds(writesPerSec: number): number {
  const u = writesPerSec / LEADER_WRITE_CAPACITY;
  if (u < 1) return 0.02 + 0.08 * (u / (1 - u + 0.05));
  return 2 + (u - 1) * 40;
}

/** Rough p99 read latency (ms) for a follower at the given utilisation. */
export function p99ReadMs(utilization: number): number {
  if (utilization >= 1) return 800;
  return 4 + 6 / (1 - utilization);
}

export function simulate({ qps, failedNodeIds, partitioned }: CanvasSimState): SimulationResult {
  const down = (id: string) => failedNodeIds.includes(id);
  const writes = qps * WRITE_FRACTION;
  const reads = qps - writes;

  const liveFollowers = ['f1', 'f2'].filter((f) => !down(f));
  const readsPerFollower = liveFollowers.length ? reads / liveFollowers.length : 0;
  const followerUtil = readsPerFollower / FOLLOWER_READ_CAPACITY;
  const leaderUtil = writes / LEADER_WRITE_CAPACITY;

  const lag = down('leader') || partitioned ? Infinity : lagSeconds(writes);
  const lagLabel = Number.isFinite(lag) ? (lag < 1 ? `${Math.round(lag * 1000)} ms` : `${lag.toFixed(1)} s`) : 'growing';

  const events: string[] = [];
  if (down('leader')) {
    events.push('Leader down: writes fail until a follower is promoted (typically 10–60 s of detection + election).');
    events.push('Any writes acknowledged but not yet shipped to a follower are lost on promotion (async replication).');
  }
  if (partitioned && !down('leader')) {
    events.push('Followers cut off from the leader: reads keep serving, but staleness grows without bound.');
    events.push('If the failover controller sits on the follower side it may promote one: two leaders (split brain) unless the old one is fenced.');
  }
  if (liveFollowers.length === 0) events.push('No followers: all reads fall back to the leader or fail.');
  if (followerUtil >= 1) events.push('Followers saturated: read latency spikes, and replay of the replication stream slows, so lag rises too.');
  if (leaderUtil >= 0.8 && !down('leader')) events.push('Leader near its write ceiling: lag climbs non-linearly; read-after-write anomalies become common.');
  if (lag > 1 && Number.isFinite(lag)) events.push('Lag above 1 s: a user who just posted and refreshes will likely not see their write.');

  const followerNote = (id: string) => (down(id) ? undefined : `lag ${lagLabel}`);

  return {
    nodes: {
      leader: { utilization: leaderUtil, health: leaderUtil >= 1 ? 'degraded' : 'healthy', note: `${Math.round(writes).toLocaleString()} w/s` },
      f1: { utilization: followerUtil, health: followerUtil >= 0.8 || lag > 1 ? 'degraded' : 'healthy', note: followerNote('f1') },
      f2: { utilization: followerUtil, health: followerUtil >= 0.8 || lag > 1 ? 'degraded' : 'healthy', note: followerNote('f2') },
    },
    edges: {
      'l-f1': { label: partitioned ? 'partitioned' : `lag ${lagLabel}` },
      'l-f2': { label: partitioned ? 'partitioned' : `lag ${lagLabel}` },
    },
    metrics: [
      { label: 'Write availability', value: down('leader') ? '0%' : '100%', tone: down('leader') ? 'bad' : 'ok' },
      {
        label: 'Replication lag',
        value: lagLabel,
        tone: !Number.isFinite(lag) || lag > 1 ? 'bad' : lag > 0.2 ? 'warn' : 'ok',
      },
      {
        label: 'p99 read latency',
        value: liveFollowers.length ? `${Math.round(p99ReadMs(followerUtil))} ms` : 'n/a',
        tone: followerUtil >= 0.8 ? 'warn' : 'neutral',
      },
      {
        label: 'Data at risk on failover',
        value: Number.isFinite(lag) ? `${Math.round(writes * lag).toLocaleString()} writes` : 'unbounded',
        tone: !Number.isFinite(lag) || writes * lag > 1000 ? 'bad' : 'neutral',
      },
    ],
    events,
  };
}

/** Sweep used by the chart under the canvas. */
export function lagCurve(maxQps: number, points = 40) {
  return Array.from({ length: points + 1 }, (_, i) => {
    const qps = (maxQps / points) * i;
    return { qps, lag: Math.min(lagSeconds(qps * WRITE_FRACTION), 10) };
  });
}
