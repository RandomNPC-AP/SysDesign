import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §3 Cloud & open-source comparison (caching axis; Redis Cluster placement was matrixed in M01)

export const criteria: TradeoffCriterion[] = [
  {
    key: 'role',
    label: 'Role',
    description: 'Where it sits: external cache, DB-integrated cache, in-process L1, or durable store',
  },
  { key: 'invalidation', label: 'Invalidation model', description: 'How writes reach cached copies' },
  { key: 'staleBound', label: 'Staleness bound', description: 'What limits how old a read can be' },
  {
    key: 'antiStampede',
    label: 'Built-in anti-stampede',
    kind: 'boolean',
    description: 'Coalescing, leases or stale-while-revalidate without app code',
  },
  { key: 'hotKey', label: 'Read-hot key handling' },
  { key: 'coldStart', label: 'Node loss / cold start', description: 'What happens to hit ratio when a node is replaced' },
  {
    key: 'opsBurden',
    label: 'Ops burden',
    kind: 'rating',
    higherIsBetter: false,
    description: '1 = fully managed; 5 = you run it',
  },
];

export const options: TradeoffOption[] = [
  {
    id: 'elasticache',
    name: 'ElastiCache for Valkey / Redis OSS (node-based)',
    provider: 'aws',
    category: 'External cache',
    values: {
      role: 'External cache-aside / write-through store',
      invalidation: 'App-driven DEL/SET; or CDC via DynamoDB Streams / DMS + consumer',
      staleBound: 'TTL, plus whatever your invalidation path guarantees',
      antiStampede: false,
      hotKey: 'One shard per key; add up to 5 read replicas per shard (replica reads are async)',
      coldStart: 'Replica promotion keeps data on primary failure; a node replacement without replica is empty',
      opsBurden: 2,
    },
    notes: (
      <>
        Hot keys are a per-shard ceiling regardless of cluster size. Read replicas scale a read-hot key but add
        replication-lag staleness (B1’s topic, one line here). Valkey node-based pricing is lower than Redis OSS (AWS
        quotes ~20%; verify). Data tiering node types (r6gd) spill cold values to SSD: hit latency becomes bimodal.
        Engine upgrades and node-type changes are rolling, but a single-node shard has nothing to fail over to.
      </>
    ),
  },
  {
    id: 'elasticache-sl',
    name: 'ElastiCache Serverless (Valkey)',
    provider: 'aws',
    category: 'External cache',
    values: {
      role: 'External cache, auto-scaled',
      invalidation: 'As above',
      staleBound: 'As above',
      antiStampede: false,
      hotKey: 'Scales throughput automatically, but one key is still one slot',
      coldStart:
        'No nodes to replace; scale-out isn’t instantaneous, so set minimum ECPU/s ahead of known spikes',
      opsBurden: 1,
    },
    notes: (
      <>
        Billed in GB-hours plus ECPUs (1 ECPU per KB transferred for simple reads/writes). Valkey serverless is priced
        33% lower than other engines with a 100 MB minimum stored (vs 1 GB). Big values are an ECPU multiplier: a 100 KB
        value costs ~100 ECPUs per read, so caching whole rendered pages is expensive. Configure minimum limits before a
        known event; auto-scaling reacts to load rather than anticipating it.
      </>
    ),
  },
  {
    id: 'dax',
    name: 'DynamoDB Accelerator (DAX)',
    provider: 'aws',
    category: 'DB-integrated cache',
    values: {
      role: 'Read-through / write-through in front of DynamoDB',
      invalidation: 'Writes through DAX update the item cache; query cache is not updated by writes',
      staleBound: 'Item cache TTL (default 5 min) for writes that bypass DAX; query cache = TTL only',
      antiStampede: false,
      hotKey: 'Every node caches every item (replicated, not sharded)',
      coldStart: 'Node replacement starts cold; reads fall through to the table’s RCU',
      opsBurden: 1,
    },
    notes: (
      <>
        The trap: the <strong>query cache</strong> (results of <code>Query</code>/<code>Scan</code>) is keyed by
        request and <strong>not</strong> updated when items change, so a write through DAX is visible to{' '}
        <code>GetItem</code> but stale in <code>Query</code> results until TTL. Strongly consistent reads bypass DAX
        entirely. Writes that don’t go through DAX (other services, Lambda on Streams) are only bounded by TTL. A DAX
        outage sends full read load to the table’s provisioned RCU (the load-bearing-cache problem).
      </>
    ),
  },
  {
    id: 'memorydb',
    name: 'MemoryDB (Valkey / Redis OSS)',
    provider: 'aws',
    category: 'Durable store',
    values: {
      role: 'Primary database with a Multi-AZ transaction log (not a cache)',
      invalidation: 'n/a: it is the source of truth',
      staleBound: 'None: no second copy to go stale',
      antiStampede: false,
      hotKey: 'As ElastiCache',
      coldStart: 'Durable: restart doesn’t lose data',
      opsBurden: 1,
    },
    notes: (
      <>
        Listed to make the distinction explicit: a durable Redis-compatible <em>database</em> has no cache-coherence
        problem because there is no second copy. Writes are slower (multi-AZ log commit, single-digit ms) than
        ElastiCache. Use it when Redis data structures are the system of record, not as a cache.
      </>
    ),
  },
  {
    id: 'amr',
    name: 'Azure Managed Redis',
    provider: 'azure',
    category: 'External cache',
    values: {
      role: 'External cache-aside / store (Redis Enterprise-based)',
      invalidation: 'App-driven; or Cosmos DB change feed / Event Grid consumer',
      staleBound: 'TTL + your invalidation path',
      antiStampede: false,
      hotKey: 'One shard per key; clustering policy decides whether the client sees shards',
      coldStart: 'Replication within the cache; a non-HA instance restarts empty',
      opsBurden: 2,
    },
    notes: (
      <>
        The replacement for Azure Cache for Redis. Clustering policy matters: with the OSS policy the client is
        cluster-aware and talks to shards directly; with the Enterprise policy a proxy hides the shards (simpler
        clients, extra hop). Active geo-replication exists but is a replication topic (B2), not a cache-invalidation
        one.
      </>
    ),
  },
  {
    id: 'acr',
    name: 'Azure Cache for Redis (retiring)',
    provider: 'azure',
    category: 'External cache',
    values: {
      role: 'External cache',
      invalidation: 'App-driven',
      staleBound: 'TTL + invalidation path',
      antiStampede: false,
      hotKey: 'One shard per key',
      coldStart: 'Basic tier has no replica: any restart is a cold start',
      opsBurden: 2,
    },
    notes: (
      <>
        Retiring: Basic/Standard/Premium retire Sept 30, 2028 (instances disabled from Oct 1, 2028); creation blocked
        for new customers from Apr 1, 2026 and existing customers from Oct 1, 2026. Enterprise/Enterprise Flash retire
        Mar 31, 2027. Design new systems on Azure Managed Redis.
      </>
    ),
  },
  {
    id: 'cosmos-ic',
    name: 'Azure Cosmos DB integrated cache',
    provider: 'azure',
    category: 'DB-integrated cache',
    values: {
      role: 'Item + query cache inside the dedicated gateway',
      invalidation: 'Writes through the gateway populate it; no explicit invalidation API',
      staleBound: 'MaxIntegratedCacheStaleness per request (default 5 min); session/eventual reads only',
      antiStampede: false,
      hotKey: 'Each gateway node has its own cache; requests route randomly, so N nodes = N cold copies',
      coldStart: 'Gateway node resize/restart = cold; misses cost RUs',
      opsBurden: 1,
    },
    notes: (
      <>
        Requires gateway mode through a dedicated gateway; direct-mode clients skip it. Reads must be session or
        eventual; stronger levels bypass it. <code>MaxIntegratedCacheStaleness = 0</code> bypasses the cache per
        request (use it for the price-check path). Gateway nodes cache independently and requests are routed randomly,
        so the effective hit ratio drops as you add gateway nodes: the opposite of what people expect.
      </>
    ),
  },
  {
    id: 'memorystore',
    name: 'Memorystore for Valkey / Redis Cluster',
    provider: 'gcp',
    category: 'External cache',
    values: {
      role: 'External cache-aside',
      invalidation: 'App-driven; CDC via Datastream / Pub/Sub consumer',
      staleBound: 'TTL + invalidation path',
      antiStampede: false,
      hotKey: 'One shard per key; replicas per shard for read scaling',
      coldStart: 'Replicas promote on failure; replacing a shard without replicas starts cold',
      opsBurden: 2,
    },
    notes: (
      <>
        Same hot-key and invalidation story as ElastiCache. Use Datastream (or app outbox → Pub/Sub) for CDC
        invalidation from Cloud SQL / AlloyDB. Check current shard/replica limits and the price of cross-zone replica
        traffic.
      </>
    ),
  },
  {
    id: 'memorystore-mc',
    name: 'Memorystore for Memcached',
    provider: 'gcp',
    category: 'External cache',
    values: {
      role: 'Pure look-aside cache',
      invalidation: 'App-driven',
      staleBound: 'TTL + invalidation path',
      antiStampede: false,
      hotKey: 'One node per key; no replicas',
      coldStart: 'No replication or persistence: every node loss is a cold slice',
      opsBurden: 2,
    },
    notes: (
      <>
        No replication or persistence, so node maintenance or failure is a cold slice of the keyspace. Pair it with
        request coalescing and a DB sized for one node’s worth of misses. 1 MB default item size limit (memcached
        default).
      </>
    ),
  },
  {
    id: 'redis-oss',
    name: 'Redis / Valkey (self-hosted) + client-side caching',
    provider: 'oss',
    category: 'External cache + L1',
    values: {
      role: 'External cache; RESP3 CLIENT TRACKING gives server-assisted L1 invalidation',
      invalidation: 'App-driven; tracking pushes invalidations to client L1s',
      staleBound: 'TTL; L1 bounded by invalidation delivery (lost on disconnect: flush L1 on reconnect)',
      antiStampede: false,
      hotKey: 'L1 via client-side caching; or replicate the key under k suffixes',
      coldStart: 'You own persistence (RDB/AOF) and warm-up',
      opsBurden: 4,
    },
    notes: (
      <>
        No native lease primitive. Build one with <code>SET key:lock token NX PX &lt;ms&gt;</code> for the filler and a
        version-conditional set (Lua or <code>WATCH</code>/<code>MULTI</code>) to reject old values. Client-side caching
        (<code>CLIENT TRACKING</code>, RESP3) pushes invalidation messages to clients holding the key, but invalidations
        are lost if the connection drops; clients must flush their L1 on reconnect. Big values block the single command
        thread.
      </>
    ),
  },
  {
    id: 'memcached',
    name: 'Memcached + mcrouter',
    provider: 'oss',
    category: 'External cache',
    values: {
      role: 'Look-aside cache fleet with a routing proxy',
      invalidation: 'App-driven; at Meta, a commit-log tailer (mcsqueal) broadcasts deletes',
      staleBound: 'TTL + invalidation path',
      antiStampede: true,
      hotKey: 'mcrouter replicated pools for hot key sets',
      coldStart:
        'mcrouter WarmUpRoute fills a cold pool from a warm one; failover routes to a spare (“gutter”) pool',
      opsBurden: 4,
    },
    notes: (
      <>
        Memcached’s meta protocol (1.6+) has anti-dogpile flags: a miss can “win” the right to recache, other clients
        see the stale item with a flag while the winner refreshes. mcrouter adds replicated pools for hot key sets,{' '}
        <code>WarmUpRoute</code> for cold clusters and failover routes, which is how Meta’s design in the reading room
        maps to OSS. Slab calcification can starve a size class after the value-size mix changes.
      </>
    ),
  },
  {
    id: 'caffeine',
    name: 'Caffeine (JVM in-process)',
    provider: 'oss',
    category: 'In-process L1',
    values: {
      role: 'Per-host L1 (W-TinyLFU eviction)',
      invalidation: 'Local only: needs pub/sub or short TTL across hosts',
      staleBound: 'expireAfterWrite / refreshAfterWrite per host',
      antiStampede: true,
      hotKey: 'Absorbs hot keys entirely (H hosts × 1 fetch per refresh)',
      coldStart: 'Every deploy/restart empties that host’s L1',
      opsBurden: 3,
    },
    notes: (
      <>
        <code>LoadingCache</code> coalesces concurrent loads of the same key per JVM (single-flight).{' '}
        <code>refreshAfterWrite</code> serves the old value while reloading asynchronously (SWR). With H hosts, every
        write is visible on all hosts only after the L1 TTL or a broadcast invalidation; use it for read-hot,
        staleness-tolerant data. Equivalent primitives: Go <code>golang.org/x/sync/singleflight</code>, Guava{' '}
        <code>LoadingCache</code>.
      </>
    ),
  },
  {
    id: 'debezium',
    name: 'Debezium (CDC) → cache invalidator',
    provider: 'oss',
    category: 'Invalidation pipeline',
    values: {
      role: 'Tails the DB log and emits row changes; a consumer deletes/versions cache keys',
      invalidation: 'Every committed write, including bulk jobs and other services',
      staleBound: 'CDC lag (ms normally; unbounded when the connector stalls: keep TTL as backstop)',
      antiStampede: false,
      hotKey: 'n/a',
      coldStart: 'n/a (connector restart replays from its stored offset)',
      opsBurden: 4,
    },
    notes: (
      <>
        Reads the binlog/WAL, so it sees bulk imports, migrations and writes from other services that app-level
        invalidation misses. Delivery is at-least-once: invalidations must be idempotent (DEL is) and, if you SET from
        CDC, versioned. A paused connector or a replication slot that falls behind turns staleness from milliseconds
        into “until TTL”, and on Postgres a stuck slot also retains WAL on the primary. Uber’s CacheFront (reading room)
        is this pattern at 40M+ reads/s.
      </>
    ),
  },
];

export const matrixFootnote =
  'Limits and dates checked Dec 2026 against vendor docs; they change, so verify against current docs before relying on a number. Ratings are the author’s judgement.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  where: string;
  gotcha: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Prefix / KV-cache reuse in inference',
    where:
      'Serving engines reuse attention KV blocks for shared prompt prefixes (e.g. automatic prefix caching in vLLM), and hosted APIs offer prompt caching with a TTL measured in minutes.',
    gotcha:
      'Deploying a new system prompt is a mass invalidation: every replica’s prefix cache goes cold at once and time-to-first-token spikes, a stampede measured in GPU-seconds instead of DB queries. Roll prompt changes gradually, as you would add TTL jitter.',
  },
  {
    concept: 'Semantic caches for LLM responses',
    where: 'Caching answers keyed by embedding similarity trades a similarity threshold for hit ratio.',
    gotcha:
      'A threshold that’s too loose serves a wrong answer, not just a stale one. The cache key must include model version, prompt-template version and retrieval-corpus version, or a model upgrade keeps serving old-model answers until TTL.',
  },
  {
    concept: 'Embedding caches and model upgrades',
    where: 'Changing the embedding model invalidates every cached vector.',
    gotcha:
      'Version the key (emb:v3:{doc}) and backfill the new version before switching reads, which is the warm-up-before-traffic rule from the cold-start section.',
  },
  {
    concept: 'RAG freshness',
    where:
      'A retrieval index is a derived view of source documents. Drive re-embedding from the source system’s change stream (CDC) instead of nightly crawls: this chapter’s CDC-invalidation pattern.',
    gotcha: 'The “deleted document still retrieved” bug is the missed-invalidation bug.',
  },
  {
    concept: 'Tool and feature caches in agents / feature stores',
    where:
      'Online feature stores are caches over offline tables; agent tool-call results (search, pricing APIs) get cached with negative caching for “not found”.',
    gotcha:
      'A shared hot tool call (e.g. a market-data quote during an event) is the celebrity key: use single-flight per host.',
  },
];

// ===========================================================================
// §5 Flawed design doc

export const doc: DesignDoc = {
  title: 'RFC-342: Price & Availability Cache for Product Pages',
  author: 'Daniel K. (Commerce Platform)',
  status: 'In review',
  reviewers: ['SRE', 'Catalog', 'Checkout'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Product detail pages call the catalog Postgres cluster ',
            'for price and stock on every view. ',
            'Peak is 180k page views/s during sales ',
            'and the database is at 85% CPU. ',
            'This RFC adds a Redis cache in front of price and availability reads.',
          ],
        },
      ],
    },
    {
      heading: 'Read path',
      blocks: [
        {
          type: 'p',
          content: [
            'The page service reads price:{sku} from Redis; ',
            'on a miss it queries Postgres and writes the result back. ',
            {
              flawId: 'F1',
              text: 'To avoid cold starts, a warm-up job loads all 4 million active SKUs into Redis at 00:00 UTC each night with a fixed TTL of 24 hours. ',
            },
            'Redis runs as a 6-shard cluster ',
            'with one replica per shard.',
          ],
        },
      ],
    },
    {
      heading: 'Write path',
      blocks: [
        {
          type: 'p',
          content: [
            'Merchants update prices through the pricing API. ',
            {
              flawId: 'F2',
              text: 'After committing the new price to Postgres, the pricing API deletes price:{sku} so the next reader repopulates it with the current value; the 24-hour TTL is only a safety net. ',
            },
            'Stock changes from the warehouse feed ',
            'follow the same path.',
          ],
        },
      ],
    },
    {
      heading: 'Capacity',
      blocks: [
        {
          type: 'p',
          content: [
            {
              flawId: 'F3',
              text: 'With an expected 98% hit ratio, we will move catalog Postgres from 8 read replicas down to 2, saving about $41k per month. ',
            },
            'Redis memory is sized ',
            'at 2× the full SKU set.',
          ],
        },
      ],
    },
    {
      heading: 'Flash sales',
      blocks: [
        {
          type: 'p',
          content: [
            {
              flawId: 'F4',
              text: 'During flash sales the homepage reads the current deal list from a single key, deals:today, which the merchandising tool overwrites every 30 seconds. ',
            },
            'The homepage is rendered on every visit, ',
            'so this key is read on roughly 60% of all page views.',
          ],
        },
      ],
    },
    {
      heading: 'Rollout',
      blocks: [
        {
          type: 'p',
          content: [
            'Shadow reads for one week comparing Redis to Postgres, ',
            'then enable per region behind a feature flag. ',
            'Rollback disables the flag ',
            'and reads go back to Postgres.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'F1',
    title: 'Synchronized warm-up with a fixed TTL (expiry cliff)',
    severity: 'major',
    category: 'Stampede',
    comment: (
      <>
        Loading 4M keys at 00:00 with exactly 24 h TTL means they all expire at 00:00 the next day, at the same moment
        the job is running again. Every SKU that’s read before the job reaches it misses together, and there’s no
        coalescing on the miss path, so popular SKUs send one DB query per concurrent request. The warm-up also loads
        millions of SKUs nobody views, which evicts nothing today but sets the expiry cliff.
      </>
    ),
    fix: (
      <>
        Random jitter on every TTL (e.g. 24 h ± 20%), per-key single-flight or a lease on the miss path, and soft-TTL
        refresh (stale-while-revalidate) for the hot set. Warm only the top-N SKUs by recent views, rate-limited against
        DB headroom, and only when a node is new.
      </>
    ),
  },
  {
    id: 'F2',
    title: 'Set-after-delete race with a 24 h TTL, and an app-only invalidation path',
    severity: 'critical',
    category: 'Consistency',
    comment: (
      <>
        A reader that misses just before the price update can read the old price from Postgres, then write it to Redis{' '}
        <em>after</em> the pricing API’s delete. The old price then lives for up to 24 hours, and “safety net” means
        nothing alerts. It gets more likely under load, because slow queries widen the window. The delete is also the
        only invalidation: the warehouse bulk feed, admin SQL fixes and a delete that fails on a transient Redis error
        all leave stale prices. Checkout reading a cached price is a money bug.
      </>
    ),
    fix: (
      <>
        Close the race with a lease (the delete invalidates in-flight fill tokens, as in Memcache) or a
        version-conditional set (only store if <code>version &gt; cached version</code>). Drive invalidation from
        Postgres logical decoding/CDC (Debezium) so every committed write invalidates, keep a short hard TTL (minutes)
        as the backstop, never price checkout from cache, and measure consistency continuously by sampling cache vs DB
        (Meta’s Polaris, Uber’s Compare Cache), which also replaces the one-off shadow-read week.
      </>
    ),
  },
  {
    id: 'F3',
    title: 'DB downsized on the hit ratio: the cache becomes load-bearing',
    severity: 'critical',
    category: 'Availability',
    comment: (
      <>
        At 180k views/s a 98% hit ratio is ~3.6k DB reads/s, which 2 replicas handle. Lose one of 6 Redis shards and
        ~1/6 of reads (~30k/s) miss at once; flush or upgrade the cluster and it’s all 180k/s. The rollback plan (“reads
        go back to Postgres”) becomes impossible, because Postgres can no longer take the full load. The cache is now a
        hard dependency with no capacity plan.
      </>
    ),
    fix: (
      <>
        Size the DB (or an explicit shedding/admission policy) for the worst credible cold-start: at least one shard’s
        worth of misses with coalescing on, and state what degrades if the whole cache is lost. Warm replacement nodes
        before they take traffic, keep a replica per shard (already planned) and test with the cache disabled in a game
        day before removing replicas. Save the $41k after you’ve measured the cold-start load, not before.
      </>
    ),
  },
  {
    id: 'F4',
    title: 'One read-hot key on one shard',
    severity: 'major',
    category: 'Hot keys',
    comment: (
      <>
        60% of 180k views/s is ~108k reads/s for <code>deals:today</code>, all on one Redis shard’s single command
        thread, alongside that shard’s share of other keys. The shard saturates during exactly the sale you’re
        optimizing for, and the replica doesn’t help unless clients read from it. More shards don’t change where one key
        lives.
      </>
    ),
    fix: (
      <>
        Cache the deal list in each page-service host’s memory with a 1–5 s TTL (the list only changes every 30 s), so
        Redis sees ~one read per host per TTL. Or store k copies (<code>deals:today:{'{0..k-1}'}</code>) and read a
        random one. Detect hot keys continuously (Redis <code>--hotkeys</code> / LFU sampling or client-side counters)
        instead of discovering them in the sale.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-03-caching-cold-start',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size the database for a cold cache, and the herd on one key',
  prompt: 'Size the DB for one cold cache shard, the herd on the hottest key, and the refill rate after a warm-up.',
  givens: [
    '400,000 reads/s at peak; steady hit ratio 97%.',
    'The cache has 6 shards with keys spread evenly; one shard is replaced and starts empty.',
    'One DB read replica serves 8,000 queries/s; run replicas at ≤ 70% utilisation.',
    'The hottest key gets 50,000 reads/s; its DB query takes 20 ms. The app fleet has 200 hosts.',
    'A warm-up job filled 2,000,000 keys at once with TTL 600 s and jitter ±10% (uniform over 0.9T–1.1T).',
  ],
  inputs: [
    { id: 'steadyDb', label: 'Steady DB reads', unit: 'queries/s', answer: 12_000, tolerance: 1.2, hint: '400k × 3%' },
    {
      id: 'coldDemand',
      label: 'DB reads right after one shard goes cold',
      unit: 'queries/s',
      answer: 76_700,
      tolerance: 1.25,
      hint: 'Steady + 400k × 97% / 6',
    },
    {
      id: 'replicasCold',
      label: 'Replicas needed to survive the cold shard (≤ 70%)',
      unit: 'replicas',
      answer: 14,
      tolerance: 1.2,
      hint: '76.7k / (8k × 0.7)',
    },
    {
      id: 'herdNone',
      label: 'Duplicate DB queries per miss of the hot key, no coalescing',
      unit: 'queries',
      answer: 1_000,
      tolerance: 1.3,
      hint: 'λ × L = 50,000 × 0.02 (+1)',
    },
    {
      id: 'herdPerHost',
      label: '… with per-host single-flight',
      unit: 'queries',
      answer: 199,
      tolerance: 1.3,
      hint: 'Distinct hosts among ~1,000 arrivals: 200 × (1 − e^(−5))',
    },
    {
      id: 'jitterRate',
      label: 'Refill rate when the warmed keys expire, with jitter',
      unit: 'keys/s',
      answer: 16_700,
      tolerance: 1.3,
      hint: '2M keys over a 0.2 × 600 = 120 s window',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Steady: <code>400,000 × 0.03 = 12,000</code> DB reads/s → <code>12,000 / 5,600 = 2.1</code> → 3 replicas look
        sufficient.
      </li>
      <li>
        Cold shard: lost hits = <code>400,000 × 0.97 / 6 = 64,667</code>/s. DB demand ={' '}
        <code>12,000 + 64,667 ≈ 76,700</code>/s, a <strong>6.4×</strong> step.
      </li>
      <li>
        Replicas for the cold case: <code>76,700 / (8,000 × 0.7) = 13.7</code> → <strong>14</strong>. That’s the honest
        cost of a load-bearing cache. Alternatives a Staff answer names: warm the replacement from a warm peer before it
        takes traffic (mcrouter <code>WarmUpRoute</code>-style), coalesce misses, or shed low-priority reads while hit
        ratio recovers, so you can run fewer than 14.
      </li>
      <li>
        Herd: <code>x = 1 + 50,000 × 0.020 = 1,001</code> concurrent misses ≈ <strong>1,000</strong> DB queries for one
        key per expiry. Per-host single-flight: <code>200 × (1 − e^(−1001/200)) = 200 × 0.9933 ≈</code>{' '}
        <strong>199</strong>. A lease (global single-flight): <strong>1</strong>. And these numbers grow as the DB
        slows, because L is in the formula.
      </li>
      <li>
        Mass expiry: window = <code>1.1T − 0.9T = 0.2 × 600 = 120</code> s; <code>2,000,000 / 120 ≈</code>{' '}
        <strong>16,700</strong> keys/s (only keys that are actually read re-fill, so this is an upper bound). With zero
        jitter the same refills land within roughly one second: ~2M/s, 100× worse.
      </li>
      <li>
        Staff sanity check: compare 16.7k/s with the 5.6k/s usable per replica. Even jittered, a full warm-up cliff
        needs 3 replicas’ worth of headroom, which is the argument for warming only the hot set and making TTL jitter
        wider than ±10%.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-03-caching-consistency',
    kind: 'defend',
    difficulty: 'staff',
    title: 'A customer was shown yesterday’s price',
    prompt:
      '“We cache product prices in Redis with cache-aside. On update we write Postgres and then delete the key. A customer was shown yesterday’s price. How did that happen, and how do you make it not happen?”',
    rubric: [
      {
        criterion: 'Diagnosis',
        midLevel: '“Replication lag” or “TTL too long”.',
        signal:
          'Names the set-after-delete race (reader reads old row before commit, sets after the delete) plus non-app write paths and failed deletes; explains why it persists until TTL.',
        redFlag: '“Use write-through and it’s always consistent” (writes that bypass the cache, and the reorder race, remain).',
      },
      {
        criterion: 'Closing the race',
        midLevel: '“Delete twice” / “delay the delete”.',
        signal:
          'Leases (delete invalidates the fill token) or version-conditional sets; understands delayed double-delete only narrows the window.',
      },
      {
        criterion: 'Coverage of writes',
        midLevel: 'Invalidate in every service.',
        signal:
          'CDC from the WAL/binlog drives invalidation so bulk jobs and other services are covered; idempotent, at-least-once; TTL kept as a hard backstop.',
      },
      {
        criterion: 'Measuring it',
        midLevel: '—',
        signal:
          'Continuous sampled cache-vs-DB comparison with an SLO on staleness (Polaris, Compare Cache); checkout re-reads the source of truth.',
      },
    ],
    modelAnswer:
      'The delete isn’t atomic with the fill. A request that missed a moment before the update read the old price, and its SET landed after our DELETE, so the old price stays until TTL. I’d close that race with a lease: the miss gets a token, our delete invalidates it, and the stale SET is rejected. Then I’d move invalidation off the app path onto Postgres logical decoding, so the warehouse feed and manual fixes invalidate too, keep a 5-minute hard TTL as the backstop, and run a sampler that compares cache to DB and pages if more than one in a million reads is stale for over a minute. Checkout never trusts the cached price.',
  },
  {
    id: 'mastery-03-caching-cold-start-plan',
    kind: 'defend',
    difficulty: 'core',
    title: 'Upgrade a Redis cluster that the DB depends on',
    prompt:
      '“Your Redis cluster needs a major-version upgrade that will restart every node. The database can only take about 3× its normal miss traffic. Walk me through the plan.”',
    rubric: [
      {
        criterion: 'Recognise the risk',
        midLevel: '“Rolling restart, it’s HA.”',
        signal:
          'Quantifies cold-start demand per node restarted (hits/N), compares it with DB headroom, and notes it compounds if nodes restart faster than they warm.',
      },
      {
        criterion: 'Protection on the miss path',
        midLevel: 'Add retries.',
        signal:
          'Coalescing (single-flight / leases) and serve-stale on the hot set before the upgrade; no retries without a budget (B2 lesson, referenced).',
      },
      {
        criterion: 'Warm-up',
        midLevel: 'Warm everything with a script.',
        signal:
          'Replica-first upgrades (promote a warm replica), or a warm-up route that reads from the old cluster on miss; rate-limit warm-up against DB headroom; one node at a time with a hit-ratio gate before the next.',
      },
      {
        criterion: 'Fallback',
        midLevel: '—',
        signal:
          'Explicit shedding / degraded mode (non-critical widgets off) if hit ratio drops below a threshold; game-day test with the cache disabled.',
      },
    ],
  },
  {
    id: 'mastery-03-caching-hot-key',
    kind: 'defend',
    difficulty: 'core',
    title: 'One key gets 1M reads/s during a live event',
    prompt:
      '“One key in Redis gets 1M reads/s during a live event. What do you do?” (The write side of hot keys was M01; this is the read side.)',
    rubric: [
      {
        criterion: 'Diagnosis',
        midLevel: '“Add shards / bigger nodes.”',
        signal:
          'One key = one shard’s command thread; shard count is irrelevant; replica reads help only up to the replica count, with lag.',
      },
      {
        criterion: 'Primary fix',
        midLevel: '—',
        signal:
          'Per-host L1 with a short TTL (cache tier sees ≈ H/T1 req/s) or server-assisted client-side caching; state the added staleness (≤ T1).',
      },
      {
        criterion: 'Alternative',
        midLevel: '—',
        signal:
          'Replicate the key under k suffixes and read a random one (read-salting; the mirror image of M01’s write-salting); invalidation now must delete k copies.',
      },
      {
        criterion: 'Detection',
        midLevel: '—',
        signal:
          'Continuous hot-key detection (client-side top-k, Redis LFU sampling) with automatic promotion to L1; refresh the L1 with single-flight so 500 hosts don’t herd the cache on expiry.',
      },
    ],
  },
];

// ===========================================================================
// §7 Verified reading room

export interface Reading {
  title: string;
  source: string;
  url: string;
  note?: string;
  takeaway: string;
}

export const READING_VERIFIED_ON = '2026-12-02';

export const readings: Reading[] = [
  {
    title: 'Scaling Memcache at Facebook',
    source: 'Nishtala et al., USENIX NSDI 2013',
    url: 'https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala',
    takeaway:
      'Facebook treated memcache as a demand-filled look-aside cache and solved its two hard problems in the protocol rather than in each app: leases both reject the stale SET that loses a race with a delete and rate-limit who may refill a hot key (the thundering herd), while deletes are broadcast from the MySQL commit log rather than from application code. It worked because invalidation followed the source of truth and cold clusters were warmed from warm ones, with a small “gutter” pool absorbing failed servers’ traffic instead of rehashing it onto healthy ones. (Exact lease and gutter numbers: see §3 of the paper; not repeated here because they weren’t re-checked against the PDF text.)',
  },
  {
    title: 'Cache made consistent',
    source: 'Lu Pan, Meta Engineering, 2022',
    url: 'https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/',
    takeaway:
      'Meta improved TAO cache consistency from six nines to ten nines (measured at the five-minute timescale) by first measuring it: Polaris acts as a client, checks client-observable invariants on every invalidation, and re-checks over 1/5/10-minute windows to avoid false positives. The bug it surfaced is this chapter’s in miniature: a fill raced a version update, then an invalidation hit a transient error and the error handler’s version-conditional drop did nothing, leaving stale metadata cached indefinitely.',
  },
  {
    title: 'Caching challenges and strategies',
    source: 'Amazon Builders’ Library',
    url: 'https://aws.amazon.com/builders-library/caching-challenges-and-strategies/',
    note: 'Now redirects to https://builder.aws.com/content/3K9TeXp6strMiJ4vhakpRD7BQWO/caching-challenges-and-strategies',
    takeaway:
      'Amazon’s warning is that a service becomes “addicted to its cache”: once it is, a cold or unavailable cache fleet sends a traffic surge downstream, and falling back to the dependency during an outage causes exactly the atypical spike you can’t absorb. Their remedies are request coalescing, negative caching with its own TTL, soft and hard TTLs to serve stale data during brownouts, load shedding, and testing with caching disabled.',
  },
  {
    title: 'How Uber Serves Over 40 Million Reads Per Second from Online Storage Using an Integrated Cache',
    source: 'Narayanareddy, Pozniansky, Kutsia, Uber Engineering, 2024',
    url: 'https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/',
    takeaway:
      'CacheFront put cache-aside inside Docstore’s query layer and drove invalidation from the database’s own change stream (Flux tailing the MySQL binlog), so the cache converged within seconds of a write instead of waiting for the 5-minute default TTL, and no application path could forget to invalidate. It worked because they measured consistency in production with a shadow “Compare Cache” mode (reporting 99.99% consistent), warmed the remote region by replicating keys rather than values, and cut P99.9 latency by over 67% at roughly 3K Redis cores instead of ~60K DB cores.',
  },
  {
    title: 'Optimal Probabilistic Cache Stampede Prevention',
    source: 'Vattani, Chierichetti, Lowenstein, PVLDB 8(8), VLDB 2015',
    url: 'https://www.vldb.org/pvldb/vol8/p886-vattani.pdf',
    note: 'DOI 10.14778/2757807.2757813',
    takeaway:
      'Instead of locks, each reader independently decides to recompute early with a probability that rises as expiry approaches, scaled by how long the recompute takes (the XFetch rule, with β = 1 as the usual default per secondary implementations). It works without coordination for hot keys because some request almost certainly lands in the early-refresh window; it can’t help keys that are rarely read, which is why the simulator shows XFetch failing against a mass-expiry cliff.',
  },
];

export const supplementaryReading: Reading = {
  title: 'Sometimes I cache: implementing lock-free probabilistic caching',
  source: 'Cloudflare Blog',
  url: 'https://blog.cloudflare.com/sometimes-i-cache/',
  note: 'Distinct from the Cloudflare 2020 Byzantine-failure reading used in Replication II.',
  takeaway: 'Supplementary, linked next to the XFetch toggle: a production write-up of probabilistic early refresh.',
};
