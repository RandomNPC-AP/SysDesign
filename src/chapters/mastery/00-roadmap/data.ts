// Structure (codes, slugs, titles, tiers, pairs, blind-spot areas) comes from src/data/roadmap.ts,
// which is generated from ROADMAP.md. Only the one-line `focus` summaries live here.
// Built status is NOT stored here: the page derives it from the chapter registry.
import {
  baselineModules,
  blindSpots,
  masteryModules,
  type BlindSpotId,
  type ModuleType,
  type RoadmapModule as SourceModule,
} from '@/data/roadmap';

export type { ModuleType };
export type Tier = 1 | 2;
export type AreaId = BlindSpotId;

export interface Area {
  id: AreaId;
  label: string;
  scope: string;
}

export const areas: Area[] = blindSpots;

export interface RoadmapModule {
  code: string;
  id: string; // chapter id == spec slug
  title: string;
  type: ModuleType;
  tier: Tier | 0; // 0 = built before the track (baseline)
  pairsWith?: string;
  focus: string;
  primary: AreaId[];
  also: AreaId[];
}

const FOCUS: Record<string, string> = {
  B1: 'Async lag, read-your-writes, monotonic reads, split brain, lost writes on failover.',
  B2: 'Conflicts and CRDTs, W/R/N quorums, sloppy quorums, repair, W-of-N tail latency.',
  M01: 'How load spreads across partitions, how keys move on resize, and how to split a hot key.',
  M02: 'Membership, failure detection, bootstrap streaming and build vs buy.',
  M03: 'Cache/DB races, TTL cliffs, stampede control and read-hot keys.',
  M04: 'Fan-out cost model, celebrity threshold and timeline-cache sizing.',
  M05: 'Partitions and ordering, consumer groups, offsets, ISR, DLQs and backpressure.',
  M06: 'Priority lanes, provider quotas and dedup across at-least-once hops.',
  M07: 'Clock rollback, Lamport/vector/HLC ordering, ID schemes and index locality.',
  M08: 'Long-lived connections, reconnect storms, per-channel ordering and presence cost.',
  M09: 'Lost updates, write skew, phantoms; 2PL vs SSI and abort rates.',
  M10: 'Never double-book: holds with TTL, in-database concurrency and waiting rooms.',
  M11: 'Tiered hit-ratio math, purge blast radius, anycast vs GeoDNS, EC vs replication.',
  M12: 'Resumable upload, transcoding DAG, adaptive bitrate and egress cost.',
  M13: 'Read/write/space amplification, compaction debt, write stalls and WAL durability.',
  M14: 'Label cardinality as the capacity unit, compression and downsampling tiers.',
  M15: 'Inside Raft: terms, commit index, lease-read safety, fencing tokens.',
  M16: 'Launch semantics, idempotent jobs, top-of-hour herds and catch-up policy.',
  M17: 'In-doubt 2PC, saga compensations, the dual-write bug and the outbox.',
  M18: 'Idempotency end to end, unknown PSP outcomes, double-entry ledger and reconciliation.',
  M19: 'EOS vs effectively-once, checkpoints, watermarks, CDC slot retention, compacted topics.',
  M20: 'Skewed windowed aggregation, dedup, batch/stream reconciliation and replay.',
  M21: 'Encodings, pruning, small files and Iceberg/Delta table formats.',
  M22: 'Tenancy models, noisy neighbours, cost attribution and GDPR deletes.',
  M23: 'Queueing knees, metastable failures, adaptive concurrency, shedding and burn-rate alerts.',
  M24: 'Limiter algorithms and placement, fail-open vs fail-closed, multi-region quotas.',
};

const adapt = (m: SourceModule): RoadmapModule => ({
  code: m.code,
  id: m.slug,
  title: m.title,
  type: m.type,
  tier: m.tier,
  pairsWith: m.pairsWith.length ? m.pairsWith.join(' + ') : undefined,
  focus: FOCUS[m.code] ?? '',
  primary: m.primaryAreas,
  also: m.alsoAreas,
});

export const baseline: RoadmapModule[] = baselineModules.map(adapt);

/** In ROADMAP.md order. Pairs are consecutive: Primitive then its Case Study. */
export const modules: RoadmapModule[] = masteryModules.map(adapt);

export interface Lens {
  name: string;
  scope: string;
  example: string; // from M01's entry in ROADMAP.md
}

export const lenses: Lens[] = [
  {
    name: 'FAANG / Big Tech',
    scope: 'Extreme scale, tail latency, global multi-region.',
    example: 'A single celebrity key at 1M QPS pins one shard: teach key salting and splitting, not “add more shards”.',
  },
  {
    name: 'Data / Infra-heavy',
    scope: 'Storage engines, streaming pipelines, OLAP, correctness.',
    example: 'Time-range partitioning makes “now” the permanent hot partition; global secondary indexes lag.',
  },
  {
    name: 'Mid-size product / SaaS',
    scope: 'Pragmatic architecture, cost and ops, knowing when not to over-engineer.',
    example: 'Shard by tenant_id and the whale tenant outgrows its shard; a bigger Postgres box often beats sharding below a few TB.',
  },
];

export interface Source {
  title: string;
  authors: string;
  role: string;
}

export const sources: Source[] = [
  {
    title: 'Designing Data-Intensive Applications (2nd Ed.)',
    authors: 'Kleppmann & Riccomini',
    role: 'The conceptual spine: storage, replication, sharding, transactions, consensus, batch and streams.',
  },
  {
    title: 'System Design Interview, Vol. 1 & 2',
    authors: 'Xu & Lam',
    role: 'The canonical case studies most Case Study modules are built around.',
  },
  {
    title: 'Database Internals',
    authors: 'Petrov',
    role: 'Depth below the API: B-trees, LSM, WAL, failure detection, anti-entropy, 2PC, Raft/Paxos.',
  },
  {
    title: 'Understanding Distributed Systems (2nd Ed.)',
    authors: 'Vitillo',
    role: 'Compact, practical chapters on partitioning, caching, CDNs, messaging and resiliency.',
  },
  {
    title: 'Site Reliability Engineering & Release It! (2nd Ed.)',
    authors: 'Google SRE · Nygard',
    role: 'Overload, cascading failures, SLOs, monitoring and stability patterns.',
  },
  {
    title: 'Software Architecture: The Hard Parts',
    authors: 'Ford et al.',
    role: 'Data ownership, distributed workflows, sagas and analytical data.',
  },
];

export const moduleFields: { field: string; purpose: string }[] = [
  { field: 'ID & slug', purpose: 'Chapter id and spec folder are the same string, e.g. mastery-01-partitioning.' },
  { field: 'Type', purpose: 'Primitive or Case Study, and which module it pairs with.' },
  { field: 'Synthesized sources', purpose: '2–4 exact book chapters, never one book’s table of contents.' },
  { field: '3-lens angle', purpose: 'One line each: FAANG, Data/Infra, SaaS.' },
  { field: 'Simulator concept', purpose: 'The one failure the interactive canvas should make you cause.' },
  { field: 'Overlap boundary', purpose: 'What earlier modules already taught, so this one goes elsewhere.' },
  { field: 'Ready-to-run command', purpose: 'A one-line /new-chapter-spec invocation with topic, sources and boundary.' },
];

export const pipeline: { step: string; detail: string }[] = [
  { step: 'ROADMAP.md entry', detail: 'Module defined: sources, lenses, simulator idea, overlap boundary.' },
  { step: '/new-chapter-spec', detail: 'Researches and writes content/<id>/spec.md with verified readings.' },
  { step: 'Review spec.md', detail: 'You check the simulator math, RFC flaws and drills before any UI exists.' },
  { step: '/build-chapter', detail: 'Builds src/chapters/mastery/NN-<slug>/ and registers it.' },
  { step: 'Update the ledger', detail: 'Mark the module built; add its mechanics, flaws, drills and readings to the Continuity Ledger.' },
];

export const ledgerLists: { name: string; why: string }[] = [
  { name: 'Mechanics already taught', why: 'Later modules reference them instead of re-deriving.' },
  { name: 'RFC flaws already used', why: 'Each Design Doc Critique needs four flaws you have not seen.' },
  { name: 'Exercises and drills used', why: 'No repeated estimation shapes or defend prompts.' },
  { name: 'Reading-room sources used', why: 'Every module brings 3–5 new verified posts or papers.' },
  { name: 'Cloud services already matrixed', why: 'A service can reappear only on a different axis.' },
];
