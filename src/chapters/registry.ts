import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { Book, BookId, ChapterMeta } from './types';

/** Sidebar groups, in display order. */
export const books: Book[] = [
  { id: 'ddia', label: 'DDIA', title: 'Designing Data-Intensive Applications' },
  { id: 'alex-xu', label: 'Alex Xu', title: 'System Design Interview (Vol. 1 & 2)' },
  { id: 'ai-eng', label: 'AI Engineering', title: 'AI Engineering' },
  { id: 'mastery', label: 'Mastery', title: 'Phased Mastery Track' },
];

/**
 * Every chapter in the lab. To add one:
 *   1. Create `src/chapters/<book>/<NN>-<slug>/index.tsx` with a default-exported component.
 *   2. Append an entry below. Nothing else needs to change.
 */
export const chapters: ChapterMeta[] = [
  {
    id: 'ddia-05-replication',
    book: 'ddia',
    number: 5,
    title: 'Replication I: Single-Leader',
    summary: 'Leaders, followers, replication lag, and what breaks during failover.',
    tags: ['replication', 'consistency', 'failover'],
    load: () => import('./ddia/05-replication'),
  },
  {
    id: 'ddia-06-replication',
    book: 'ddia',
    number: 6,
    title: 'Replication II: Multi-Leader & Leaderless',
    summary: 'Who accepts writes, when they count as durable, and what readers see while copies disagree (2nd ed.).',
    tags: ['replication', 'quorums', 'multi-leader', 'leaderless', 'conflicts', 'failover'],
    load: () => import('./ddia/06-replication'),
  },
  {
    id: 'mastery-00-roadmap',
    book: 'mastery',
    number: 0,
    title: 'Roadmap Briefer: How the Track Is Built',
    summary: 'Two tiers of Primitive → Case Study pairs, three lenses, one source canon, and the rules that stop modules repeating each other.',
    tags: ['roadmap', 'curriculum', 'study plan'],
    load: () => import('./mastery/00-roadmap'),
  },
  {
    id: 'mastery-01-partitioning',
    book: 'mastery',
    number: 1,
    title: 'Sharding, Rebalancing & Hot Partitions',
    summary: 'Which partition owns a key, which machine hosts it, and why the hottest key, not the average, sets your ceiling.',
    tags: ['partitioning', 'sharding', 'consistent hashing', 'hot keys', 'rebalancing', 'secondary indexes'],
    load: () => import('./mastery/01-partitioning'),
  },
  {
    id: 'mastery-02-distributed-kv-store',
    book: 'mastery',
    number: 2,
    title: 'Design a Distributed Key-Value Store',
    summary: 'Who is in the cluster, who is alive, and how long bytes take to move when that changes.',
    tags: ['key-value store', 'gossip', 'failure detection', 'phi accrual', 'bootstrap', 'anti-entropy', 'build vs buy'],
    load: () => import('./mastery/02-distributed-kv-store'),
  },
  {
    id: 'mastery-03-caching',
    book: 'mastery',
    number: 3,
    title: 'Caching Patterns, Invalidation & Stampedes',
    summary: 'A second copy with no transaction linking it to the first: how stale it gets, and what happens to the DB when it goes cold.',
    tags: ['caching', 'invalidation', 'stampede', 'thundering herd', 'leases', 'hot keys', 'CDC'],
    load: () => import('./mastery/03-caching'),
  },
  {
    id: 'mastery-04-news-feed',
    book: 'mastery',
    number: 4,
    title: 'Design a News Feed / Timeline',
    summary: 'When the follow-graph join runs: push, pull or hybrid, and what a 100M-follower post does to the queue.',
    tags: ['news feed', 'fan-out', 'timelines', 'hybrid', 'celebrity problem', 'freshness', 'cache sizing'],
    load: () => import('./mastery/04-news-feed'),
  },
  {
    id: 'mastery-05-logs-and-queues',
    book: 'mastery',
    number: 5,
    title: 'Logs, Queues & Kafka Fundamentals',
    summary: 'Offsets, partitions and retention: what commit timing, consumer count and a poison message do to lag and loss.',
    tags: ['kafka', 'queues', 'logs', 'consumer groups', 'offsets', 'dead-letter queue', 'retention', 'acks'],
    load: () => import('./mastery/05-logs-and-queues'),
  },
  {
    id: 'mastery-06-notification-system',
    book: 'mastery',
    number: 6,
    title: 'Design a Notification System',
    summary: 'One provider quota, two traffic classes: why priority lanes are not enough, and where dedup keys must come from.',
    tags: ['notifications', 'priority lanes', 'provider quota', 'idempotency', 'dedup', 'retries', 'freshness'],
    load: () => import('./mastery/06-notification-system'),
  },
  {
    id: 'mastery-07-clocks-and-ids',
    book: 'mastery',
    number: 7,
    title: 'Clocks, Ordering & ID Generation',
    summary: 'What a wall clock can and cannot promise: unique ids, causal order, and why random keys wreck a B-tree.',
    tags: ['clocks', 'snowflake', 'uuid', 'hlc', 'lamport', 'truetime', 'leap second', 'b-tree', 'ordering'],
    load: () => import('./mastery/07-clocks-and-ids'),
  },
  {
    id: 'mastery-08-chat-system',
    book: 'mastery',
    number: 8,
    title: 'Design a Chat System',
    summary: 'A stateful connection fleet in front of a per-channel log: reconnect storms, cursors and presence fan-out.',
    tags: ['chat', 'websockets', 'reconnect storm', 'presence', 'cursors', 'metastable', 'gateway'],
    load: () => import('./mastery/08-chat-system'),
  },
  {
    id: 'mastery-09-isolation-levels',
    book: 'mastery',
    number: 9,
    title: 'Transactions & Isolation Levels',
    summary: 'Which anomaly your default level allows, which transaction hits it, and the cheapest fix: atomic update, lock, version check or SERIALIZABLE.',
    tags: ['transactions', 'isolation', 'mvcc', 'write skew', 'lost update', 'ssi', 'vacuum', 'xid wraparound'],
    load: () => import('./mastery/09-isolation-levels'),
  },
  {
    id: 'mastery-10-reservation-system',
    book: 'mastery',
    number: 10,
    title: 'Design a Ticketing / Reservation System',
    summary: 'A finite inventory under a burst: what stops a double sale, how holds expire, and how many buyers may reach the write path.',
    tags: ['reservation', 'ticketing', 'holds', 'skip locked', 'waiting room', 'idempotency', 'overbooking'],
    load: () => import('./mastery/10-reservation-system'),
  },
  {
    id: 'mastery-11-object-storage-cdn',
    book: 'mastery',
    number: 11,
    title: 'Object Storage, CDN & Edge Routing',
    summary: 'How many requests reach origin, what a purge or a dark PoP does to it, and whether an AZ loss leaves your fragments readable.',
    tags: ['object storage', 'cdn', 'tiered cache', 'purge', 'anycast', 'geodns', 'erasure coding', 'cache key'],
    load: () => import('./mastery/11-object-storage-cdn'),
  },
  {
    id: 'mastery-12-video-streaming',
    book: 'mastery',
    number: 12,
    title: 'Design a Video Streaming Platform',
    summary: 'Resumable uploads, a chunked transcoding DAG on spot workers, and ABR delivery: what a reclaim, a FIFO and a pinned top rung cost.',
    tags: ['video', 'transcoding', 'spot', 'abr', 'resumable upload', 'idempotent outputs', 'isp caches'],
    load: () => import('./mastery/12-video-streaming'),
  },
  {
    id: 'mastery-13-storage-engines',
    book: 'mastery',
    number: 13,
    title: 'Storage Engines: LSM vs B-Tree, WAL, Compaction',
    summary: 'Read, write and space amplification for your workload: what compaction debt, non-HOT updates, tombstones and fsync policy do to p99 and data loss.',
    tags: ['storage engines', 'lsm', 'b-tree', 'compaction', 'wal', 'write stalls', 'tombstones', 'fsync', 'checkpoints'],
    load: () => import('./mastery/13-storage-engines'),
  },
  {
    id: 'mastery-23-overload-control',
    book: 'mastery',
    number: 23,
    title: 'Observability & Overload Control',
    summary: 'Goodput vs throughput under a slow dependency, a cache flush or a surge: what keeps a trigger from becoming a metastable outage, and what pages on it.',
    tags: ['overload', 'load shedding', 'codel', 'metastable', 'retries', 'circuit breaker', 'slo', 'burn rate', 'tracing'],
    load: () => import('./mastery/23-overload-control'),
  },
  {
    id: 'mastery-24-api-gateway-rate-limiter',
    book: 'mastery',
    number: 24,
    title: 'Design a Global API Gateway & Rate Limiter',
    summary: 'Where the counters live: how much each placement overshoots, what it costs in latency and shard load, and what a limiter failure, a partition or a bad config does.',
    tags: ['rate limiting', 'api gateway', 'token bucket', 'sliding window', 'fail open', 'overshoot', 'metering', 'control plane'],
    load: () => import('./mastery/24-api-gateway-rate-limiter'),
  },
];

// ---------------------------------------------------------------------------
// Lookup helpers. Chapter pages should not need to touch anything below.

const byId = new Map(chapters.map((c) => [c.id, c]));
const lazyCache = new Map<string, LazyExoticComponent<ComponentType>>();

if (import.meta.env.DEV && byId.size !== chapters.length) {
  throw new Error('registry.ts: duplicate chapter id');
}

export function getChapter(id: string): ChapterMeta | undefined {
  return byId.get(id);
}

export function getChapterComponent(meta: ChapterMeta): LazyExoticComponent<ComponentType> {
  let component = lazyCache.get(meta.id);
  if (!component) {
    component = lazy(meta.load);
    lazyCache.set(meta.id, component);
  }
  return component;
}

export function chaptersForBook(book: BookId): ChapterMeta[] {
  return chapters.filter((c) => c.book === book).sort((a, b) => a.number - b.number);
}

export function getBook(id: BookId): Book {
  const book = books.find((b) => b.id === id);
  if (!book) throw new Error(`Unknown book: ${id}`);
  return book;
}
