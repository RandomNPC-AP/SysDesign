// GENERATED FROM ROADMAP.md — module sections (M01–M24) and the Blind-Spot Coverage Map.
// Static metadata only. Never add built/completed flags here: `isBuilt` comes from the chapter
// registry and `isCompleted` from the localStorage progress store (see src/lib/roadmapStatus.ts).

export type ModuleType = 'Primitive' | 'Case Study';
/** 0 = baseline chapters built before the Mastery track. */
export type Tier = 0 | 1 | 2;
export type BlindSpotId = 'storage' | 'consensus' | 'streaming' | 'caching' | 'overload';

export interface Lenses {
  faang: string;
  data: string;
  saas: string;
}

export interface RoadmapModule {
  /** B1–B2 or M01–M24. */
  code: string;
  /** Chapter id in src/chapters/registry.ts and spec folder under content/. */
  slug: string;
  title: string;
  tier: Tier;
  type: ModuleType;
  /** Module codes this one is paired with (Primitive ↔ Case Study). */
  pairsWith: string[];
  /** Blind-Spot Coverage Map: areas this module owns. */
  primaryAreas: BlindSpotId[];
  /** Blind-Spot Coverage Map: areas this module also exercises. */
  alsoAreas: BlindSpotId[];
  lenses: Lenses;
  /** Exact ready-to-run command from ROADMAP.md; null for baseline chapters. */
  command: string | null;
}

export interface BlindSpot {
  id: BlindSpotId;
  label: string;
  scope: string;
}

export const blindSpots: BlindSpot[] = [
  { id: 'storage', label: 'Storage Internals', scope: 'LSM/B-tree, WAL, compaction, columnar' },
  { id: 'consensus', label: 'Consensus & Txns', scope: 'Isolation, Raft/Paxos, 2PC, Sagas, fencing' },
  { id: 'streaming', label: 'Streaming & Kafka', scope: 'Log compaction, EOS, CDC, backpressure, outbox' },
  { id: 'caching', label: 'Caching & CDN', scope: 'Invalidation, thundering herd, hot keys, edge routing' },
  {
    id: 'overload',
    label: 'Observability & Overload',
    scope: 'RED/USE, tracing, shedding, breakers, adaptive concurrency, retry storms',
  },
];

/**
 * Chapters built before the track (Master Sequence rows B1–B2). ROADMAP.md has no lens lines for
 * these, so the lenses below summarise each chapter's own spec.
 */
export const baselineModules: RoadmapModule[] = [
  {
    code: 'B1',
    slug: 'ddia-05-replication',
    title: 'Replication (single-leader basics)',
    tier: 0,
    type: 'Primitive',
    pairsWith: [],
    primaryAreas: [],
    alsoAreas: [],
    lenses: {
      faang: 'Cross-region failover of an async primary: every promotion loses the replication-lag tail of acknowledged writes.',
      data: 'Replica lag is a correctness bug for read-your-writes and monotonic reads, not just a dashboard number.',
      saas: 'One primary plus read replicas carries most products; add session-pinned reads before reaching for anything fancier.',
    },
    command: null,
  },
  {
    code: 'B2',
    slug: 'ddia-06-replication',
    title: 'Replication: Single-, Multi-Leader, Leaderless',
    tier: 0,
    type: 'Primitive',
    pairsWith: [],
    primaryAreas: [],
    alsoAreas: [],
    lenses: {
      faang: 'W-of-N tail latency and LOCAL_QUORUM vs global overlap decide what a multi-region quorum store actually promises.',
      data: 'Repair cadence vs tombstone gc_grace decides whether deleted data comes back.',
      saas: 'Active-active is rarely worth it: give each entity a home region and keep invariants on a single owner.',
    },
    command: null,
  },
];

/** M01–M24 in ROADMAP.md order. Pairs are consecutive: Primitive, then its Case Study. */
export const masteryModules: RoadmapModule[] = [
  {
    code: "M01",
    slug: "mastery-01-partitioning",
    title: "Sharding, Rebalancing & Hot Partitions",
    tier: 1,
    type: "Primitive",
    pairsWith: ["M02"],
    primaryAreas: [],
    alsoAreas: [],
    lenses: {
      faang: "A single celebrity key at 1M QPS pins one shard. Teach key salting/splitting and adaptive capacity, not \"add more shards\".",
      data: "Time-range partitioning makes \"now\" the permanent hot partition; global secondary indexes update asynchronously and lag.",
      saas: "Shard by `tenant_id` and the one whale tenant outgrows its shard. A bigger Postgres box often beats sharding below a few TB.",
    },
    command:
      "/new-chapter-spec mastery-01-partitioning Sharding, rebalancing and hot partitions: mod-N vs key-range vs hash partitioning, consistent hashing with virtual nodes, rebalancing strategies (fixed partition count, dynamic split/merge, proportional to nodes), local vs global secondary indexes, request routing, hot-key salting and splitting, tenant-based sharding and the whale-tenant problem. Sources: DDIA 2nd Ed Ch 7 Sharding; Alex Xu SDI Vol 1 Ch 5 Consistent Hashing; Vitillo Understanding Distributed Systems Ch 16 Partitioning; Petrov Database Internals Ch 13 (partitioning and consistent hashing). Overlap boundary: do not re-teach replication, quorums, hinted handoff or the hot-key-on-every-replica lesson already in ddia-05-replication and ddia-06-replication; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries/jitter as readings.",
  },
  {
    code: "M02",
    slug: "mastery-02-distributed-kv-store",
    title: "Design a Distributed Key-Value Store",
    tier: 1,
    type: "Case Study",
    pairsWith: ["M01","B2"],
    primaryAreas: [],
    alsoAreas: ["storage"],
    lenses: {
      faang: "DynamoDB-scale request routers, automatic partition splits, and per-tenant fairness on shared storage nodes.",
      data: "Bootstrapping a new node streams terabytes; throttle it too low and joining takes days, too high and client p99 suffers.",
      saas: "The right answer is usually \"use DynamoDB/Redis\". The skill is justifying build vs buy with numbers.",
    },
    command:
      "/new-chapter-spec mastery-02-distributed-kv-store Case study: design a Dynamo-style distributed key-value store, focused on cluster membership and gossip convergence, phi-accrual failure detection, node bootstrap and data streaming impact on p99, Merkle-tree anti-entropy bandwidth, request routing, per-node capacity planning, and build-vs-buy vs DynamoDB/Redis. Sources: Alex Xu SDI Vol 1 Ch 6 Design a Key-Value Store; Petrov Database Internals Ch 9 Failure Detection and Ch 12 Anti-Entropy and Dissemination; DDIA 2nd Ed Ch 7 rebalancing. Pairs with mastery-01-partitioning. Overlap boundary: treat W/R/N quorums, sloppy quorum, hinted handoff, PBS staleness, tombstone gc_grace and LWW conflicts as already taught in ddia-06-replication (reference, don't re-derive); RFC flaws must not be retry storms, LWW or repair cadence; do not reuse Dynamo paper, Discord trillions, GitHub 2018, Cloudflare 2020 or AWS retries as readings.",
  },
  {
    code: "M03",
    slug: "mastery-03-caching",
    title: "Caching Patterns, Invalidation & Stampedes",
    tier: 1,
    type: "Primitive",
    pairsWith: ["M04"],
    primaryAreas: ["caching"],
    alsoAreas: [],
    lenses: {
      faang: "Memcache-style leases, regional invalidation pipelines and per-host L1 caches to absorb a 1M QPS hot key.",
      data: "A cache is a derived view. Invalidate it from the DB's change stream rather than from app code paths that can be skipped.",
      saas: "Cache-aside on Redis with TTL + jitter covers most needs. Know the set-after-delete race that serves stale prices.",
    },
    command:
      "/new-chapter-spec mastery-03-caching Caching patterns and invalidation: cache-aside vs read-through vs write-through vs write-behind, TTL and jitter, invalidation races (set-after-delete, concurrent fill), thundering herd / cache stampede, request coalescing, leases and stale-while-revalidate, hot keys and local L1 caches, cache warm-up after flush, CDC-driven invalidation. Sources: Vitillo Understanding Distributed Systems Ch 20 Caching and Ch 14 HTTP Caching; Nygard Release It! 2nd Ed Ch 4 (Dogpile, Self-Denial Attacks); Alex Xu SDI Vol 1 Ch 1 cache tier; DDIA 2nd Ed Ch 12 derived data. Overlap boundary: replica lag and read-your-writes are covered in ddia-05-replication, so staleness here must come from cache/DB races and TTLs; CDN and edge tiers are reserved for mastery-11-object-storage-cdn; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M04",
    slug: "mastery-04-news-feed",
    title: "Design a News Feed / Timeline",
    tier: 1,
    type: "Case Study",
    pairsWith: ["M03"],
    primaryAreas: [],
    alsoAreas: ["caching"],
    lenses: {
      faang: "A 100M-follower account makes fan-out-on-write impossible; hybrid fan-out with a celebrity threshold is the core design call.",
      data: "Fan-out workers are a stream job. A celebrity post is a backlog spike, and feed freshness is the consumer-lag SLO.",
      saas: "A B2B activity feed with fan-out-on-read in SQL works up to millions of users. Don't build Twitter.",
    },
    command:
      "/new-chapter-spec mastery-04-news-feed Case study: design a news feed / home timeline: fan-out on write vs fan-out on read vs hybrid with a celebrity threshold, timeline cache sizing (IDs only vs hydrated), feed read-time merge and ranking, fan-out worker backlog when a high-follower account posts, deletes/edits propagation, pagination cursors. Sources: Alex Xu SDI Vol 1 Ch 11 Design a News Feed System; DDIA 2nd Ed Ch 2 social-network timeline case study; Vitillo Understanding Distributed Systems Ch 23 Messaging. Pairs with mastery-03-caching: reuse its stampede and coalescing mechanics without re-deriving them. Overlap boundary: no replication-lag or read-your-writes flaws (ddia-05-replication), no retry-storm flaw (ddia-06-replication); do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M05",
    slug: "mastery-05-logs-and-queues",
    title: "Logs, Queues & Kafka Fundamentals",
    tier: 1,
    type: "Primitive",
    pairsWith: ["M06"],
    primaryAreas: ["streaming"],
    alsoAreas: [],
    lenses: {
      faang: "Trillions of messages/day: partition-count limits, consumer-group rebalance storms and ISR shrink under broker loss.",
      data: "Retention is your replay budget, and consumer lag is the freshness SLO for every downstream table.",
      saas: "SQS/Pub/Sub plus a DLQ is usually enough. Kafka's ops cost needs a replay or ordering requirement to justify it.",
    },
    command:
      "/new-chapter-spec mastery-05-logs-and-queues Logs and queues fundamentals with Kafka as the reference: queue vs log semantics, partitions and per-key ordering, consumer groups and rebalancing (eager vs cooperative), offset commit timing and at-most-once vs at-least-once, acks / ISR / min.insync.replicas, retention as replay budget, consumer lag, backpressure, poison pills and DLQs, SQS/Pub/Sub vs Kafka. Sources: DDIA 2nd Ed Ch 12 Stream Processing (message brokers and log-based brokers); Alex Xu SDI Vol 2 Ch 4 Distributed Message Queue; Vitillo Understanding Distributed Systems Ch 23 Messaging; Nygard Release It! 2nd Ed Ch 5 (Back Pressure, Decoupling Middleware). Overlap boundary: leader/follower failover mechanics are in ddia-05-replication (reference only); exactly-once semantics, Kafka transactions, log compaction, CDC and outbox are reserved for mastery-17 and mastery-19; \"adding partitions remaps hash(key) % P and breaks per-key ordering\" is already covered in mastery-01-partitioning (reference in one line, don't re-teach); do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M06",
    slug: "mastery-06-notification-system",
    title: "Design a Notification System",
    tier: 1,
    type: "Case Study",
    pairsWith: ["M05"],
    primaryAreas: [],
    alsoAreas: ["streaming","overload"],
    lenses: {
      faang: "A billion-push broadcast must not delay 2FA codes. Priority lanes and per-provider quotas are the design.",
      data: "Delivery, open and bounce events form an analytics funnel; at-least-once delivery means dedup at both send and count time.",
      saas: "Use SNS/Twilio/SendGrid. Your design is preferences, idempotency keys and not emailing the same user 5×.",
    },
    command:
      "/new-chapter-spec mastery-06-notification-system Case study: design a multi-channel notification system (push, SMS, email): priority lanes (OTP vs marketing), head-of-line blocking, third-party provider quotas and 429 handling, dedup keys across at-least-once hops, user preferences and quiet hours, template rendering, delivery tracking and analytics funnel, broadcast fan-out. Sources: Alex Xu SDI Vol 1 Ch 10 Design a Notification System; Nygard Release It! 2nd Ed Ch 4 (Integration Points, Unbalanced Capacities); Vitillo Understanding Distributed Systems Ch 27 Downstream Resiliency. Pairs with mastery-05-logs-and-queues: reuse its consumer-group/DLQ model. Overlap boundary: the \"non-idempotent retries at multiple layers with fixed delay\" flaw is already used in ddia-06-replication, so pick different RFC flaws; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M07",
    slug: "mastery-07-clocks-and-ids",
    title: "Clocks, Ordering & ID Generation",
    tier: 1,
    type: "Primitive",
    pairsWith: ["M08"],
    primaryAreas: [],
    alsoAreas: [],
    lenses: {
      faang: "Spanner's TrueTime trades commit wait for external consistency; HLCs give causal order without atomic clocks.",
      data: "Event time vs processing time; time-sortable IDs make range scans and partition pruning cheap.",
      saas: "UUIDv4 primary keys fragment B-tree indexes; UUIDv7 or bigserial keeps inserts append-only.",
    },
    command:
      "/new-chapter-spec mastery-07-clocks-and-ids Clocks, ordering and unique ID generation: time-of-day vs monotonic clocks, NTP skew and step-backs, Lamport clocks, vector clocks, hybrid logical clocks, TrueTime and commit wait, Snowflake IDs and clock rollback, UUIDv4 vs UUIDv7 vs ULID vs DB sequences, index locality and B-tree page splits from random keys, per-entity sequence numbers. Sources: DDIA 2nd Ed Ch 9 (unreliable clocks) and Ch 10 (ordering guarantees, Lamport timestamps); Alex Xu SDI Vol 1 Ch 7 Design a Unique ID Generator; Vitillo Understanding Distributed Systems Ch 8 Time. Overlap boundary: last-write-wins on skewed wall clocks is already taught in ddia-05-replication and ddia-06-replication, so do not use it as an RFC flaw or headline; linearizability and consensus are reserved for mastery-15-consensus; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M08",
    slug: "mastery-08-chat-system",
    title: "Design a Chat System",
    tier: 1,
    type: "Case Study",
    pairsWith: ["M07"],
    primaryAreas: [],
    alsoAreas: ["caching"],
    lenses: {
      faang: "Millions of WebSocket connections per gateway fleet. A deploy that drops them causes a reconnect storm against auth and presence.",
      data: "The message store is append-heavy and range-read by channel (a preview of LSM in M13); retention and search indexing hang off it.",
      saas: "A Slack-like B2B app should start on managed pub/sub (Ably/Pusher/AppSync) and own only storage and permissions.",
    },
    command:
      "/new-chapter-spec mastery-08-chat-system Case study: design a 1:1 and group chat system: WebSocket gateway fleet and connection routing, reconnect storms on deploy or gateway failure, connection draining, per-channel ordering with sequence numbers, delivery and read receipts, offline sync with cursors, presence fan-out cost by group size, message store schema and retention, managed pub/sub vs self-hosted. Sources: Alex Xu SDI Vol 1 Ch 12 Design a Chat System; Vitillo Understanding Distributed Systems Ch 18 Network Load Balancing and Ch 4 Discovery; DDIA 2nd Ed Ch 10 ordering. Pairs with mastery-07-clocks-and-ids: reuse its ID/ordering schemes without re-deriving them. Overlap boundary: generic cache-stampede math is in mastery-03-caching; Discord's Cassandra-to-Scylla story is already a reading in ddia-06-replication, so pick other sources; do not reuse GitHub 2018, Cloudflare 2020, Dynamo or AWS retries.",
  },
  {
    code: "M09",
    slug: "mastery-09-isolation-levels",
    title: "Transactions & Isolation Levels",
    tier: 1,
    type: "Primitive",
    pairsWith: ["M10"],
    primaryAreas: ["consensus"],
    alsoAreas: [],
    lenses: {
      faang: "Serializable at global scale (Spanner/CockroachDB) moves the problem to abort rates and retry loops under contention.",
      data: "Long analytical transactions pin MVCC snapshots, so dead tuples pile up, vacuum falls behind and OLTP slows.",
      saas: "Postgres defaults to Read Committed; an ORM read-modify-write loses updates. `SELECT … FOR UPDATE` or SERIALIZABLE-with-retry fixes it.",
    },
    command:
      "/new-chapter-spec mastery-09-isolation-levels Transactions and isolation levels in a single database: read committed, snapshot isolation / repeatable read, serializable (2PL vs SSI), lost updates, read skew, write skew, phantoms, materializing conflicts, SELECT FOR UPDATE, optimistic version checks, abort and retry under contention, MVCC snapshot bloat and vacuum, real defaults per engine (Postgres, MySQL InnoDB, Oracle, SQL Server, Spanner, CockroachDB). Sources: DDIA 2nd Ed Ch 8 Transactions; Petrov Database Internals Ch 5 Transaction Processing and Recovery (concurrency control, MVCC); Vitillo Understanding Distributed Systems Ch 12 Transactions. Overlap boundary: replication consistency (read-your-writes, monotonic reads, quorums) is in ddia-05/ddia-06; distributed transactions (2PC, sagas, outbox) are reserved for mastery-17; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M10",
    slug: "mastery-10-reservation-system",
    title: "Design a Ticketing / Reservation System",
    tier: 1,
    type: "Case Study",
    pairsWith: ["M09"],
    primaryAreas: [],
    alsoAreas: ["consensus"],
    lenses: {
      faang: "A stadium on-sale is billions of requests for ~70k seats. A virtual waiting room is admission control, not a UI nicety.",
      data: "Inventory syndicated to partner channels (OTAs) is eventually consistent; reconciliation and overbooking policy are business decisions.",
      saas: "A unique constraint plus `FOR UPDATE SKIP LOCKED` beats a Redis distributed lock for a booking app.",
    },
    command:
      "/new-chapter-spec mastery-10-reservation-system Case study: design a ticketing / hotel reservation system that never double-books: inventory holds with TTL, optimistic vs pessimistic concurrency, unique constraints, SKIP LOCKED queues, Redis-lock pitfalls, idempotency keys on the reserve API, virtual waiting room for on-sale spikes, overbooking policy, partner-channel inventory sync and reconciliation. Sources: Alex Xu SDI Vol 2 Ch 7 Hotel Reservation System; DDIA 2nd Ed Ch 8 (write skew, materializing conflicts); Ford et al. Software Architecture: The Hard Parts Ch 9 Data Ownership. Pairs with mastery-09-isolation-levels: apply its anomalies, don't re-derive them. Overlap boundary: multi-region LWW inventory oversell, CRDT counters and escrow are already in ddia-06-replication, so stay single-region; no retry-storm flaw; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M11",
    slug: "mastery-11-object-storage-cdn",
    title: "Object Storage, CDN & Edge Routing",
    tier: 1,
    type: "Primitive",
    pairsWith: ["M12"],
    primaryAreas: ["caching"],
    alsoAreas: [],
    lenses: {
      faang: "Anycast plus an origin shield gives 95%+ offload; a global purge or an edge PoP failure decides whether origin survives.",
      data: "Object stores are the lake's foundation: per-prefix request limits, small-file overhead and erasure coding vs replication cost.",
      saas: "S3 + CloudFront with signed URLs; egress is often the biggest line on the bill.",
    },
    command:
      "/new-chapter-spec mastery-11-object-storage-cdn Object storage, CDN and edge routing: object store design (metadata vs data plane, erasure coding vs replication, multipart upload, per-prefix request limits), CDN tiers (edge, regional shield, origin), cache keys and hit-ratio math, purge and invalidation blast radius, GeoDNS vs anycast routing and failover, signed URLs, egress cost modelling. Sources: Vitillo Understanding Distributed Systems Ch 15 CDNs, Ch 17 File Storage, Ch 18 Network Load Balancing; Alex Xu SDI Vol 2 Ch 9 S3-like Object Storage; Google SRE book Ch 19 Load Balancing at the Frontend. Overlap boundary: application-level cache stampedes and invalidation races are in mastery-03-caching, so focus on tiered CDN behaviour, routing and durability; do not reuse GitHub 2018, Cloudflare 2020 Byzantine failure, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M12",
    slug: "mastery-12-video-streaming",
    title: "Design a Video Streaming Platform",
    tier: 1,
    type: "Case Study",
    pairsWith: ["M11"],
    primaryAreas: [],
    alsoAreas: ["caching"],
    lenses: {
      faang: "ISP-embedded caches serve the popular head; the long tail goes to origin. Rendition count × catalog size drives storage cost.",
      data: "Transcoding is a DAG of batch tasks on preemptible workers; outputs must be idempotent so retries don't corrupt manifests.",
      saas: "Use Mux / Cloudflare Stream / MediaConvert. The design question is cost per minute delivered.",
    },
    command:
      "/new-chapter-spec mastery-12-video-streaming Case study: design a video upload and streaming platform: resumable/multipart upload, transcoding DAG on preemptible workers with idempotent outputs, rendition ladder and adaptive bitrate (HLS/DASH), manifest consistency, popular-head vs long-tail delivery (CDN vs origin), storage and egress cost per minute, managed-service alternatives. Sources: Alex Xu SDI Vol 1 Ch 14 Design YouTube; DDIA 2nd Ed Ch 11 Batch Processing (workflows, idempotent outputs); Vitillo Understanding Distributed Systems Ch 15 CDNs. Pairs with mastery-11-object-storage-cdn: reuse its tiered hit-ratio model without re-deriving it. Overlap boundary: no replication, retry-storm or LWW flaws; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M13",
    slug: "mastery-13-storage-engines",
    title: "Storage Engines: LSM vs B-Tree, WAL, Compaction",
    tier: 2,
    type: "Primitive",
    pairsWith: ["M14"],
    primaryAreas: ["storage"],
    alsoAreas: [],
    lenses: {
      faang: "RocksDB-backed MySQL (MyRocks) cut storage roughly in half vs InnoDB at Meta; the cost is compaction CPU and read amplification.",
      data: "Compaction debt causes L0 write stalls; tombstone-heavy range scans and leveled-vs-tiered choice set your SSD wear.",
      saas: "Postgres is B-tree + heap + WAL. Checkpoint spikes, `full_page_writes` and autovacuum lag are your actual \"storage engine\" problems.",
    },
    command:
      "/new-chapter-spec mastery-13-storage-engines Storage engine internals: LSM-trees vs B-trees, memtable/SSTable lifecycle, leveled vs size-tiered vs universal compaction, read/write/space amplification, Bloom filters, write stalls from compaction debt, tombstone scan cost, WAL and fsync/group commit, checkpoints and torn-page protection, B-tree page splits and fill factor, MVCC heap bloat and vacuum. Sources: DDIA 2nd Ed Ch 4 Storage and Retrieval; Petrov Database Internals Ch 2 and Ch 4 (B-Trees), Ch 5 (WAL, buffer management, recovery), Ch 7 Log-Structured Storage. Overlap boundary: tombstone gc_grace resurrection and anti-entropy are in ddia-06-replication, so tombstones here are about read cost and compaction only; no replication content; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M14",
    slug: "mastery-14-metrics-tsdb",
    title: "Design a Metrics / Time-Series Store",
    tier: 2,
    type: "Case Study",
    pairsWith: ["M13"],
    primaryAreas: [],
    alsoAreas: ["storage","overload"],
    lenses: {
      faang: "Billions of active series: in-memory compressed recent blocks (Gorilla-style), with downsampled long-term storage.",
      data: "Label cardinality is the capacity unit. One `user_id` label can OOM the ingesters.",
      saas: "Prometheus + remote write, or a vendor billed per custom metric. Cardinality is also your bill.",
    },
    command:
      "/new-chapter-spec mastery-14-metrics-tsdb Case study: design a metrics monitoring and time-series storage system: push vs pull collection, ingestion path and sharding by series, label cardinality as the capacity unit, delta-of-delta and XOR compression, in-memory head block and LSM-style persistence, downsampling and retention tiers, query fan-out, alert evaluation at scale, vendor cost per series. Sources: Alex Xu SDI Vol 2 Ch 5 Metrics Monitoring and Alerting System; Petrov Database Internals Ch 7 Log-Structured Storage; Google SRE book Ch 6 Monitoring Distributed Systems. Pairs with mastery-13-storage-engines: reuse its compaction/amplification model. Overlap boundary: RED/USE methodology, SLO burn-rate alerting and tracing are reserved for mastery-23-overload-control; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M15",
    slug: "mastery-15-consensus",
    title: "Consensus, Leases & Fencing (Raft)",
    tier: 2,
    type: "Primitive",
    pairsWith: ["M16"],
    primaryAreas: ["consensus"],
    alsoAreas: [],
    lenses: {
      faang: "A Paxos group per data split (Spanner) and Chubby-style lock services; cross-region quorums cost one RTT per commit.",
      data: "Kafka moved from ZooKeeper to KRaft; controller election time bounds partition-leadership recovery.",
      saas: "Don't implement consensus. Use etcd or a DB row lock with a fencing token, and know why Redlock alone isn't safe.",
    },
    command:
      "/new-chapter-spec mastery-15-consensus Consensus, linearizability, leases and fencing: Raft leader election, terms, log replication and commit index, election timeout tuning, lease-based reads vs ReadIndex, clock drift and process pauses breaking leases, fencing tokens enforced at the storage layer, membership changes (joint consensus), 3 vs 5 voters and cross-region quorums, Paxos/ZAB comparison, coordination services (etcd, ZooKeeper, Chubby), Redlock pitfalls. Sources: DDIA 2nd Ed Ch 9 (process pauses, fencing tokens) and Ch 10 Consistency and Consensus; Petrov Database Internals Ch 10 Leader Election and Ch 14 Consensus; Vitillo Understanding Distributed Systems Ch 9 Leader Election and Ch 10 Replication; Google SRE book Ch 23 Managing Critical State. Overlap boundary: split brain from naive failover and quorum-based failover arbiters are already in ddia-05/ddia-06, so go inside the protocol instead; do not reuse Cloudflare 2020, GitHub 2018, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M16",
    slug: "mastery-16-job-scheduler",
    title: "Design a Distributed Job Scheduler",
    tier: 2,
    type: "Case Study",
    pairsWith: ["M15"],
    primaryAreas: [],
    alsoAreas: ["consensus"],
    lenses: {
      faang: "Paxos-backed cron that records launch intent before launching, so a failover never double-launches or skips.",
      data: "Airflow-style DAG schedulers: backfills and catch-up runs after an outage stampede the warehouse.",
      saas: "Postgres `SKIP LOCKED` job tables or a cloud scheduler; idempotent jobs matter more than exactly-once launch.",
    },
    command:
      "/new-chapter-spec mastery-16-job-scheduler Case study: design a distributed job scheduler / distributed cron: leader-elected scheduler, recording launch intent before launch, at-least-once launch plus idempotent jobs, lock TTLs vs process pauses and fencing, top-of-the-hour thundering herd and launch jitter, catch-up/backfill policy after outages, sharded schedules, DAG dependencies (Airflow-style), Postgres SKIP LOCKED and cloud scheduler alternatives. Sources: Google SRE book Ch 24 Distributed Periodic Scheduling with Cron; DDIA 2nd Ed Ch 10 coordination services; Vitillo Understanding Distributed Systems Ch 9 Leader Election. Pairs with mastery-15-consensus: use Raft as a black box, don't re-derive it. Overlap boundary: no replication failover or retry-storm flaws (ddia-05/ddia-06); do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M17",
    slug: "mastery-17-distributed-transactions",
    title: "Distributed Transactions: 2PC, Sagas, Outbox",
    tier: 2,
    type: "Primitive",
    pairsWith: ["M18"],
    primaryAreas: ["consensus"],
    alsoAreas: ["streaming"],
    lenses: {
      faang: "Spanner runs 2PC over Paxos groups, so coordinator failure doesn't block. Know the latency cost per participant.",
      data: "The outbox table read by CDC (Debezium) into Kafka is the standard way to publish events without dual writes.",
      saas: "\"Commit to Postgres, then publish to the queue\" is the dual-write bug. Put the outbox in the same database.",
    },
    command:
      "/new-chapter-spec mastery-17-distributed-transactions Distributed transactions and workflows: two-phase commit and in-doubt participants, blocking on coordinator failure, presumed abort, XA pitfalls, 2PC over consensus groups (Spanner, Percolator), sagas with compensations, orchestration vs choreography, semantic locks and saga isolation anomalies, the dual-write problem, transactional outbox and inbox, idempotent consumers. Sources: DDIA 2nd Ed Ch 8 (distributed transactions, 2PC); Petrov Database Internals Ch 13 Distributed Transactions; Vitillo Understanding Distributed Systems Ch 12 Transactions and Ch 13 Asynchronous Transactions; Ford et al. Software Architecture: The Hard Parts Ch 11 Managing Distributed Workflows and Ch 12 Transactional Sagas. Overlap boundary: single-database isolation anomalies are in mastery-09-isolation-levels (reuse, don't re-teach); Kafka exactly-once semantics and CDC internals are reserved for mastery-19-stream-processing; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M18",
    slug: "mastery-18-payments-ledger",
    title: "Design a Payment System & Ledger",
    tier: 2,
    type: "Case Study",
    pairsWith: ["M17"],
    primaryAreas: [],
    alsoAreas: ["consensus"],
    lenses: {
      faang: "Idempotency keys at every hop and an append-only double-entry ledger; reconciliation is the source of truth, not the happy path.",
      data: "The ledger is an event log; daily reconciliation against PSP settlement files is a batch correctness job with alerts.",
      saas: "Integrate Stripe; your real risks are webhook duplicates/out-of-order delivery and charging before your DB commit.",
    },
    command:
      "/new-chapter-spec mastery-18-payments-ledger Case study: design a payment system with a double-entry ledger and digital wallet: idempotency keys end to end, PSP timeouts with unknown outcome, webhook duplicates and reordering, charge-then-crash windows, double-entry ledger invariants, wallet balance transfers between shards, event-sourced ledger, reconciliation against PSP settlement files, refunds and chargebacks as compensations. Sources: Alex Xu SDI Vol 2 Ch 11 Payment System and Ch 12 Digital Wallet; Ford et al. Software Architecture: The Hard Parts Ch 12 Transactional Sagas; DDIA 2nd Ed Ch 12 (event sourcing, end-to-end idempotence). Pairs with mastery-17-distributed-transactions: apply its outbox/saga mechanics without re-teaching them. Overlap boundary: the payments-ledger failover drill (replication RPO) is already in ddia-05-replication; no retry-storm flaw; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M19",
    slug: "mastery-19-stream-processing",
    title: "Stream Processing: Exactly-Once, CDC, Log Compaction",
    tier: 2,
    type: "Primitive",
    pairsWith: ["M20"],
    primaryAreas: ["streaming"],
    alsoAreas: [],
    lenses: {
      faang: "Exactly-once billing streams via idempotent producers, Kafka transactions and transactional sinks, and the throughput they cost.",
      data: "A stalled CDC consumer pins the Postgres replication slot, WAL fills the disk and takes down the primary.",
      saas: "At-least-once plus idempotent upserts keyed by event id is usually enough. Exactly-once is a cost, not a default.",
    },
    command:
      "/new-chapter-spec mastery-19-stream-processing Stream processing semantics: exactly-once vs effectively-once, Kafka idempotent producer and transactions, read_committed consumers, Flink-style checkpoints and two-phase-commit sinks, idempotent sinks, event time vs processing time, watermarks, windows and late data, CDC (Debezium snapshot plus streaming, replication slot WAL retention), log-compacted topics as tables, stream-table joins, backpressure propagation. Sources: DDIA 2nd Ed Ch 12 Stream Processing (CDC, event sourcing, log compaction, fault tolerance); Alex Xu SDI Vol 2 Ch 6 (exactly-once, watermarks, windowing); Vitillo Understanding Distributed Systems Ch 23 Messaging; Nygard Release It! 2nd Ed Ch 5 Back Pressure. Overlap boundary: partitions, consumer groups, offset commits and DLQs are in mastery-05-logs-and-queues; the outbox pattern is in mastery-17-distributed-transactions; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M20",
    slug: "mastery-20-ad-click-aggregation",
    title: "Design Real-Time Ad-Click Aggregation",
    tier: 2,
    type: "Case Study",
    pairsWith: ["M19"],
    primaryAreas: [],
    alsoAreas: ["streaming"],
    lenses: {
      faang: "Billions of clicks/day feed billing. A hot ad on one partition, and reconciliation of stream totals with batch totals.",
      data: "Kappa-style replay after a bug fix: reprocessing throughput and how you atomically swap the corrected output.",
      saas: "Product analytics on ClickHouse with insert-time aggregation is the 90% solution.",
    },
    command:
      "/new-chapter-spec mastery-20-ad-click-aggregation Case study: design real-time ad-click event aggregation for billing and dashboards: click dedup and fraud filtering, tumbling windows per ad, hot-ad skew and two-stage (local pre-aggregate plus global merge) aggregation, late events, reconciliation of streaming totals with a batch recompute, kappa-style replay after a bug fix and atomic output swap, serving store choice (OLAP vs KV), ClickHouse insert-time aggregation for smaller scale. Sources: Alex Xu SDI Vol 2 Ch 6 Ad Click Event Aggregation; DDIA 2nd Ed Ch 11 Batch Processing and Ch 12 Stream Processing (reprocessing); Petrov Database Internals Ch 1 (row vs column stores). Pairs with mastery-19-stream-processing: apply its exactly-once and watermark mechanics without re-deriving them. Overlap boundary: do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M21",
    slug: "mastery-21-columnar-olap",
    title: "Columnar Storage, OLAP & Lakehouse Formats",
    tier: 2,
    type: "Primitive",
    pairsWith: ["M22"],
    primaryAreas: ["storage"],
    alsoAreas: [],
    lenses: {
      faang: "Dremel/BigQuery-style columnar scans over nested data; shuffle size decides whether a join finishes.",
      data: "Iceberg/Delta snapshot isolation, the small-files problem, compaction and partition evolution.",
      saas: "Analytics on a Postgres replica works until it doesn't; then pay-per-byte-scanned warehouses make partitioning a billing decision.",
    },
    command:
      "/new-chapter-spec mastery-21-columnar-olap Columnar storage, OLAP and lakehouse formats: row vs column layout, Parquet/ORC row groups and pages, dictionary/RLE/bit-packing encodings, predicate pushdown and min/max statistics, partitioning vs clustering/sort keys, the small-files problem and compaction, Iceberg/Delta/Hudi table formats (snapshot isolation, merge-on-read vs copy-on-write, partition evolution), shuffles and join strategies, warehouse vs lake vs data mesh, bytes-scanned pricing. Sources: DDIA 2nd Ed Ch 4 (column-oriented storage) and Ch 11 Batch Processing; Ford et al. Software Architecture: The Hard Parts Ch 14 Managing Analytical Data; Petrov Database Internals Ch 1 (column vs row). Overlap boundary: OLTP storage engine internals (LSM, B-tree, WAL) are in mastery-13-storage-engines; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M22",
    slug: "mastery-22-multitenant-analytics",
    title: "Design a Multi-Tenant Analytics Pipeline",
    tier: 2,
    type: "Case Study",
    pairsWith: ["M21","M19"],
    primaryAreas: [],
    alsoAreas: ["storage","streaming"],
    lenses: {
      faang: "An internal data platform with per-team quotas, slot reservations and chargeback.",
      data: "CDC → lake → warehouse with schema evolution; GDPR deletes force rewrites of immutable Parquet files.",
      saas: "Customer-facing dashboards where one whale tenant sets everyone's p95. Pricing tiers become isolation tiers.",
    },
    command:
      "/new-chapter-spec mastery-22-multitenant-analytics Case study: design a multi-tenant SaaS analytics pipeline: pooled vs bridged vs siloed tenancy, noisy-neighbour isolation (query slots, quotas, workload management), whale-tenant skew, freshness SLA tiers, per-tenant cost attribution, CDC to lake to warehouse, schema evolution and contracts, GDPR/right-to-be-forgotten deletes in immutable Parquet/Iceberg tables, backfills. Sources: Ford et al. Software Architecture: The Hard Parts Ch 14 Managing Analytical Data; DDIA 2nd Ed Ch 11 Batch Processing and Ch 12 Stream Processing; Alex Xu SDI Vol 2 Ch 6 (aggregation pipeline). Pairs with mastery-21-columnar-olap and mastery-19-stream-processing: apply their mechanics without re-deriving them. Overlap boundary: do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
  {
    code: "M23",
    slug: "mastery-23-overload-control",
    title: "Observability & Overload Control",
    tier: 2,
    type: "Primitive",
    pairsWith: ["M24"],
    primaryAreas: ["overload"],
    alsoAreas: [],
    lenses: {
      faang: "Metastable failures: the trigger is gone but retries and cold caches keep the system down. Client-side throttling and criticality-based shedding.",
      data: "Pipelines can't shed billing events, so they need backpressure and bounded queues; tail-based trace sampling keeps the interesting traces.",
      saas: "One slow dependency exhausts the thread pool. Timeouts + bulkheads + SLO burn-rate alerts instead of noisy CPU thresholds.",
    },
    command:
      "/new-chapter-spec mastery-23-overload-control Observability and overload control: RED and USE methods, golden signals, SLOs and multi-window burn-rate alerts, distributed tracing and tail-based sampling, queueing theory and the utilization/latency knee, load shedding (FIFO vs LIFO vs priority/criticality, CoDel), adaptive concurrency limits (AIMD, gradient), circuit breakers, bulkheads, client-side throttling, metastable failures and sustaining effects, backpressure vs shedding. Sources: Google SRE book Ch 4 SLOs, Ch 6 Monitoring, Ch 21 Handling Overload, Ch 22 Addressing Cascading Failures; Nygard Release It! 2nd Ed Ch 4 Stability Antipatterns and Ch 5 Stability Patterns; Vitillo Understanding Distributed Systems Ch 27 Downstream Resiliency, Ch 28 Upstream Resiliency, Ch 31 Monitoring, Ch 32 Observability. Overlap boundary: fixed-delay multi-layer retries, jitter and retry token buckets are already the retry-storm flaw in ddia-06-replication, and AWS Builders' Library retries/jitter is already a reading, so go beyond them; do not reuse GitHub 2018, Cloudflare 2020, Dynamo or Discord trillions as readings.",
  },
  {
    code: "M24",
    slug: "mastery-24-api-gateway-rate-limiter",
    title: "Design a Global API Gateway & Rate Limiter",
    tier: 2,
    type: "Case Study",
    pairsWith: ["M23"],
    primaryAreas: [],
    alsoAreas: ["overload"],
    lenses: {
      faang: "A global rate-limit service at millions of RPS: local token buckets with async sync, and limit overshoot as a stated SLO.",
      data: "Usage metering for billing comes from gateway logs and must reconcile with what the limiter allowed.",
      saas: "Per-plan limits in Redis with fail-open; the noisy tenant is the real problem, not the algorithm.",
    },
    command:
      "/new-chapter-spec mastery-24-api-gateway-rate-limiter Case study: design a global API gateway with distributed rate limiting: fixed window vs sliding log vs sliding-window counter vs token/leaky bucket, centralized Redis vs local buckets with async sync, limiter hot keys, fail-open vs fail-closed, per-tenant and per-plan quotas, multi-region quota allocation, control plane vs data plane config propagation, authN/Z and routing at the edge, usage metering for billing. Sources: Alex Xu SDI Vol 1 Ch 4 Design a Rate Limiter; Vitillo Understanding Distributed Systems Ch 28 Upstream Resiliency and Ch 22 Control Planes and Data Planes; Google SRE book Ch 19 Load Balancing at the Frontend and Ch 20 Load Balancing in the Datacenter. Pairs with mastery-23-overload-control: reuse its shedding/breaker mechanics without re-deriving them. Overlap boundary: region-local counter overshoot and escrow are mentioned in ddia-06-replication's AI angle (reference only); retry-storm flaw is already used; do not reuse GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions or AWS retries as readings.",
  },
];

export const allModules: RoadmapModule[] = [...baselineModules, ...masteryModules];

export const lensLegend: { key: keyof Lenses; label: string; blurb: string }[] = [
  { key: 'faang', label: 'FAANG / Big Tech', blurb: 'Scale & tail latency' },
  { key: 'data', label: 'Data / Infra', blurb: 'Internals & correctness' },
  { key: 'saas', label: 'Pragmatic SaaS', blurb: 'Cost, ops & when not to over-engineer' },
];

export const sourceCanon: string[] = [
  'DDIA 2nd Ed.',
  'Alex Xu SDI Vol. 1 & 2',
  'Petrov, Database Internals',
  'Vitillo, Understanding Distributed Systems',
  'Google SRE',
  'Nygard, Release It!',
  'Software Architecture: The Hard Parts',
];

export function matchesBlindSpot(m: RoadmapModule, area: BlindSpotId): boolean {
  return m.primaryAreas.includes(area) || m.alsoAreas.includes(area);
}
