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
        Hot keys hit a per-shard ceiling regardless of total cluster size because one key hashes to one shard’s single
        command thread. Read replicas scale a read-hot key across up to 5 extra nodes, but they replicate asynchronously
        and add replication-lag staleness (B1’s topic, one line here). Valkey node-based pricing is lower than Redis OSS
        (AWS quotes ~20%; verify). Data-tiering node types (<code>r6gd</code>) spill less-used values from RAM to local
        SSD, making hit latency bimodal (sub-millisecond from RAM vs. several milliseconds from SSD). Engine upgrades
        and node-type changes roll shard by shard, but a single-node shard without a replica has nothing warm to fail
        over to.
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
        Billed in GB-hours stored plus <strong>ECPUs</strong> (ElastiCache Processing Units: AWS’s combined compute and
        transfer unit, where simple reads/writes cost 1 ECPU per KB transferred). Valkey serverless is priced 33% lower
        than other engines with a 100 MB minimum stored (vs. 1 GB). Large values multiply ECPU cost linearly: reading a
        100 KB blob costs ~100 ECPUs per read, so caching whole rendered pages gets expensive fast. Because auto-scaling
        reacts after load arrives rather than predicting it, pre-configure minimum ECPU/s ceilings ahead of flash sales
        or launches.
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
        The big trap is that DAX maintains two separate caches: the <strong>item cache</strong> (for{' '}
        <code>GetItem</code>) and the <strong>query cache</strong> (for <code>Query</code>/<code>Scan</code> results,
        keyed by the query parameters). Writes sent through DAX update the item cache immediately, but they do{' '}
        <strong>not</strong> update or invalidate the query cache—so <code>Query</code> keeps returning stale results
        until its TTL expires. Strongly consistent reads bypass DAX completely, and writes that skip DAX (such as other
        services or a Lambda triggered by Streams) are bounded only by TTL. If DAX goes down, full read load falls
        through to the DynamoDB table’s provisioned RCU (Read Capacity Units)—a classic load-bearing cache failure.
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
        Listed here to draw a sharp line between a cache and a durable in-memory <em>database</em>: because MemoryDB is
        the single source of truth, there is no second copy and no cache-invalidation race. Every write commits to a
        durable Multi-AZ transaction log before returning, which makes writes slower (single-digit milliseconds) than
        ElastiCache’s pure in-memory writes. Choose it when Redis data structures are the primary system of record, not
        as a disposable cache layer in front of Postgres.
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
        Microsoft’s replacement for Azure Cache for Redis. Watch the <strong>clustering policy</strong>: under the OSS
        policy, your Redis client must be cluster-aware and route keys directly to each shard; under the Enterprise
        policy, a managed proxy hides the shards behind one endpoint (simpler client setup, at the cost of one extra
        network hop). Active geo-replication is supported, though cross-region conflict handling belongs to replication
        (B2) rather than cache invalidation.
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
        Scheduled for retirement: Basic, Standard, and Premium tiers retire Sept 30, 2028 (instances disabled from Oct
        1, 2028), with new creation blocked from Apr 1, 2026 (new customers) and Oct 1, 2026 (existing customers).
        Enterprise and Enterprise Flash retire Mar 31, 2027. Build new Azure designs on Azure Managed Redis.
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
        Works only when clients connect through Cosmos DB’s dedicated gateway (direct-mode clients bypass it) and use
        session or eventual consistency (stronger reads skip it). Setting{' '}
        <code>MaxIntegratedCacheStaleness = 0</code> bypasses the cache for a specific request—useful for
        must-be-fresh paths like checkout price checks. The counterintuitive quirk: each dedicated gateway node keeps
        its own independent cache and requests spray randomly across them, so adding gateway nodes splits the hit pool
        and can actually <em>lower</em> effective hit ratio, sending extra misses to your billed RUs (Request Units).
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
        Same single-key shard ceiling and invalidation races as ElastiCache. To cover bulk jobs and bypass write paths
        on Cloud SQL or AlloyDB, stream DB commits through GCP Datastream (or an app outbox → Pub/Sub) into a small
        cache-invalidator consumer. Always verify current shard/replica limits and cross-zone network charges when
        reading from replicas across zones.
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
        Memcached has no built-in replication or disk persistence, so any node restart or maintenance window immediately
        empties that shard’s slice of the keyspace. Treat it strictly as ephemeral: pair it with request coalescing on
        the miss path and size your DB to absorb at least one node’s worth of cold misses. Default item size cap is 1
        MB.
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
        Redis has no built-in lease primitive, so you compose one yourself: acquire a short fill lock with{' '}
        <code>SET key:lock token NX PX &lt;ms&gt;</code> (set only if absent, auto-expire in milliseconds) and guard
        cache writes with a version check inside a Lua script or optimistic <code>WATCH</code>/<code>MULTI</code>{' '}
        transaction so older fills are rejected. With RESP3 <code>CLIENT TRACKING</code>, Redis remembers which keys an
        app server cached in its local L1 and pushes invalidation notices on change—but if the TCP connection drops,
        those invalidations are lost, so clients must flush their entire local L1 on reconnect. Large values also stall
        Redis’s single main command thread for every other caller on that shard.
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
        Memcached’s meta protocol (1.6+) supports built-in anti-dogpile flags: the first miss “wins” a token to refetch
        while concurrent callers receive the stale item (or wait) instead of piling onto the DB. Pairing it with{' '}
        <strong>mcrouter</strong> adds replicated pools for hot key sets, <code>WarmUpRoute</code> (which fills a new
        cold cluster by reading from an existing warm cluster before falling back to the DB), and failover to a small
        spare <strong>gutter pool</strong> so a dead cache host doesn’t dump its traffic onto the DB or overload
        survivors. Watch out for <strong>slab calcification</strong>: Memcached pre-slices RAM into fixed-size chunk
        classes, so if your average payload size shifts over time, old chunk classes can hoard memory while new sizes
        evict prematurely.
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
        Uses <strong>W-TinyLFU</strong> eviction, which tracks recent access frequency so one-off scans don’t kick truly
        popular keys out of RAM. Its <code>LoadingCache</code> automatically coalesces concurrent misses for the same
        key inside each JVM (per-host single-flight), and <code>refreshAfterWrite</code> implements
        stale-while-revalidate (serving the current entry while one background thread reloads it). Because every app
        host holds an isolated copy, writes don’t appear fleet-wide until the L1 TTL expires (or you broadcast
        invalidations over pub/sub)—best for read-hot, staleness-tolerant keys. Non-JVM equivalents: Go’s{' '}
        <code>golang.org/x/sync/singleflight</code> or Guava’s <code>LoadingCache</code>.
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
        Debezium tails the database’s commit log (MySQL binlog or Postgres WAL), so it catches every committed row
        change—including bulk imports, SQL migrations, and writes from other microservices that app-level deletes miss.
        Because log delivery is at-least-once (messages can replay after a restart), every invalidation must be
        idempotent (<code>DEL</code> is naturally safe to repeat; if you <code>SET</code> values from CDC, guard them
        with monotonic version numbers). If the connector stalls, staleness stretches from milliseconds back to your
        hard TTL—and on Postgres, a stalled replication slot prevents Postgres from recycling old WAL segments, which
        can fill the primary’s disk. Uber’s CacheFront (Reading Room) runs this pattern at 40M+ reads/s.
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
      'LLM serving engines cache computed attention Key-Value (KV) blocks for shared prompt prefixes (e.g. automatic prefix caching in vLLM), and hosted APIs offer prompt caching with TTLs measured in minutes so repeated system prompts skip prefill compute.',
    gotcha:
      'Deploying a new system prompt invalidates every replica’s prefix cache at once—a synchronized expiry cliff where time-to-first-token spikes and the stampede is paid in GPU-seconds instead of DB queries. Roll prompt edits gradually, the same way you add TTL jitter.',
  },
  {
    concept: 'Semantic caches for LLM responses',
    where:
      'Instead of exact string keys, semantic caches match incoming queries by vector-embedding similarity, trading a tighter or looser similarity threshold against cache hit ratio.',
    gotcha:
      'Too loose a threshold returns a factually wrong answer for a different question, not merely a stale one. Always bake model version, prompt-template version, and retrieval-corpus version into the cache key—otherwise an upgrade keeps serving old-model outputs until TTL expires.',
  },
  {
    concept: 'Embedding caches and model upgrades',
    where:
      'Vector embeddings are expensive to recompute, so teams cache them per document—but switching the embedding model invalidates every vector simultaneously.',
    gotcha:
      'Namespace keys by model version (emb:v3:{doc}) and backfill the new version in the background before flipping read traffic over—the exact warm-up-before-traffic rule from cold-start planning.',
  },
  {
    concept: 'RAG freshness',
    where:
      'A Retrieval-Augmented Generation (RAG) vector index is simply a derived cache of your source documents. Trigger re-embedding and deletes from the source DB’s change stream (CDC) rather than nightly batch crawls.',
    gotcha:
      'A deleted or revoked document still showing up in LLM citations is the exact same missed-invalidation bug as a stale product price—with a security or compliance blast radius.',
  },
  {
    concept: 'Tool and feature caches in agents / feature stores',
    where:
      'Online ML feature stores act as low-latency caches over offline tables, and AI agents cache external tool calls (search, pricing APIs)—including short-TTL negative caching for “not found” responses.',
    gotcha:
      'A shared hot tool call (such as a live market quote during a breaking event) behaves just like a celebrity key: wrap it in per-host single-flight so 500 concurrent agent runs don’t hammer the upstream API.',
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
        Loading all 4M SKUs at 00:00 UTC with an identical 24 h TTL guarantees they all expire together at 00:00 the
        next night—at the exact moment the warm-up job is also hitting Postgres. Every SKU requested before the job
        reaches it misses simultaneously, and without request coalescing on the miss path, each popular SKU fires one
        Postgres query per concurrent shopper (a classic stampede). The job also wastes RAM and DB I/O pre-loading
        millions of long-tail SKUs nobody views.
      </>
    ),
    fix: (
      <>
        Add random TTL jitter to every key (e.g., 24 h ± 20% so expirations spread across nearly 10 hours instead of 1
        second), put per-key single-flight or a global lease on the miss path so only 1 caller queries Postgres per
        expired key, and use stale-while-revalidate (serving the current cached price briefly past a soft TTL while 1
        background worker refreshes it) for hot SKUs. Warm only the top-N recently viewed SKUs, rate-limited to spare
        DB headroom, and only when bringing up a cold replacement node.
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
        Cache reads and DB writes are not atomic: a shopper request that misses just before a price change can read the
        old price from Postgres, pause briefly, and execute <code>SET</code> in Redis <em>after</em> the pricing API’s{' '}
        <code>DEL</code>. That pins the stale price for up to 24 hours—and calling TTL a “safety net” means no alert
        ever fires. Worse, slow queries under peak load widen that overlap window. Relying only on the pricing API’s
        delete also misses bypass paths (bulk warehouse updates, manual admin SQL fixes, or a transient Redis error
        dropping a <code>DEL</code>). If checkout trusts that cached price, you directly lose or overcharge money.
      </>
    ),
    fix: (
      <>
        Close the race with either a lease (where a <code>DEL</code> invalidates any in-flight fill token, as in
        Memcache) or a version-conditional set via Lua (accept the <code>SET</code> only when{' '}
        <code>incoming_version &gt; cached_version</code>). Move invalidation onto Postgres logical decoding / CDC
        (Debezium) so every committed write invalidates automatically, shorten the hard TTL backstop from 24 h to
        minutes, never calculate checkout totals from cache, and continuously sample cache vs. DB consistency in
        production (Meta’s Polaris / Uber’s Compare Cache pattern) rather than stopping after a one-week shadow test.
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
        At 180k page views/s, a 98% hit ratio sends only ~3.6k reads/s to Postgres—easily handled by 2 read replicas.
        But lose 1 of the 6 Redis shards and ~1/6 of traffic (~30k reads/s) suddenly misses at once; flush or upgrade
        the cluster and all 180k/s hits Postgres. That also breaks the Rollout section’s rollback plan (“disable the
        flag and reads go back to Postgres”): 2 replicas cannot absorb 180k/s, so rolling back takes the site down. The
        cache has quietly become a load-bearing availability dependency with no cold-start capacity plan.
      </>
    ),
    fix: (
      <>
        Size Postgres (or an explicit load-shedding / degraded-mode switch) for the worst credible cold start—at minimum
        surviving one full cold Redis shard with request coalescing enabled—and document what non-critical features shed
        if the whole cache fails. Warm replacement shards from a warm peer before routing traffic to them, keep the
        planned replica per shard, and run a game-day test with the cache disabled <em>before</em> deleting DB replicas.
        Claim the $41k savings only after measuring real cold-start load.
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
        60% of 180k page views/s is ~108k reads/s hitting one key—<code>deals:today</code>—which hashes to a single
        Redis shard’s single command thread on top of that shard’s share of regular SKU keys. That shard hits 100% CPU
        and times out during the exact flash sale you built the cache for. Adding more Redis shards doesn’t help (one
        key still maps to one slot), and the shard’s replica doesn’t help unless clients explicitly route reads to it.
      </>
    ),
    fix: (
      <>
        Cache <code>deals:today</code> inside each page-service host’s local memory (L1) with a 1–5 s TTL—since
        merchandising only changes it every 30 s, Redis load drops to ~1 read per host per TTL (e.g., 200 hosts / 2 s =
        100 req/s). Alternatively, use read-salting: write <em>k</em> copies (<code>deals:today:{'{0..k-1}'}</code>)
        across shards and read a random suffix. Run continuous hot-key detection (Redis <code>--hotkeys</code> / LFU
        frequency sampling or client-side top-<em>k</em> counters) so celebrity keys are caught automatically before
        sales start.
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
    {
      id: 'steadyDb',
      label: 'Steady DB reads',
      unit: 'queries/s',
      answer: 12_000,
      tolerance: 1.2,
      hint: 'Only the 3% misses reach Postgres: 400k × 0.03',
    },
    {
      id: 'coldDemand',
      label: 'DB reads right after one shard goes cold',
      unit: 'queries/s',
      answer: 76_700,
      tolerance: 1.25,
      hint: 'Steady misses + 1/6 of the cached hits: 12k + (400k × 0.97 / 6)',
    },
    {
      id: 'replicasCold',
      label: 'Replicas needed to survive the cold shard (≤ 70%)',
      unit: 'replicas',
      answer: 14,
      tolerance: 1.2,
      hint: 'Cold demand ÷ usable capacity per replica: 76.7k / (8k × 0.7)',
    },
    {
      id: 'herdNone',
      label: 'Duplicate DB queries per miss of the hot key, no coalescing',
      unit: 'queries',
      answer: 1_000,
      tolerance: 1.3,
      hint: 'Requests arriving during one 20 ms fill: 1 + λ × L = 1 + 50,000 × 0.02',
    },
    {
      id: 'herdPerHost',
      label: '… with per-host single-flight',
      unit: 'queries',
      answer: 199,
      tolerance: 1.3,
      hint: 'Distinct app hosts touched by ~1,000 random arrivals: 200 × (1 − e^(−1000/200))',
    },
    {
      id: 'jitterRate',
      label: 'Refill rate when the warmed keys expire, with jitter',
      unit: 'keys/s',
      answer: 16_700,
      tolerance: 1.3,
      hint: '2M keys spread across the ±10% window (0.2 × 600 s = 120 s)',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Steady state: <code>400,000 × 0.03 = 12,000</code> DB reads/s. At 70% target utilization, each replica handles{' '}
        <code>8,000 × 0.7 = 5,600</code> qps, so <code>12,000 / 5,600 = 2.1</code> → 3 replicas look plenty on paper.
      </li>
      <li>
        One cold shard: losing 1 of 6 shards converts 1/6 of all hits into misses:{' '}
        <code>400,000 × 0.97 / 6 = 64,667</code>/s. Total DB demand jumps to{' '}
        <code>12,000 + 64,667 ≈ 76,700</code>/s—a <strong>6.4×</strong> sudden step.
      </li>
      <li>
        Replicas for the cold shard: <code>76,700 / 5,600 = 13.7</code> → <strong>14</strong> replicas. That is the
        true price of a load-bearing cache. To avoid paying for 14 replicas full-time, a Staff design warms replacement
        shards from a warm peer before taking traffic (mcrouter <code>WarmUpRoute</code>-style), coalesces misses, or
        sheds low-priority page widgets while hit ratio recovers.
      </li>
      <li>
        Hot-key herd: without protection, <code>1 + 50,000 × 0.020 = 1,001</code> (~<strong>1,000</strong>) callers hit
        Postgres on every expiry. With per-host single-flight across 200 hosts, each host sends at most 1 query, so{' '}
        <code>200 × (1 − e^(−1001/200)) = 200 × 0.9933 ≈</code> <strong>199</strong> queries still hit the DB. A
        global lease collapses it to <strong>1</strong>. Worse, if the DB slows down under load, <em>L</em> grows and
        multiplies the herd further.
      </li>
      <li>
        Mass expiry with jitter: ±10% around 600 s gives a <code>1.1T − 0.9T = 120</code> s spread window, so{' '}
        <code>2,000,000 / 120 ≈</code> <strong>16,700</strong> keys/s (an upper bound, since only keys read during
        that window actually refill). With zero jitter, all 2M expire in ~1 second—over 100× sharper.
      </li>
      <li>
        Staff sanity check: 16.7k refills/s alone consumes ~3 full replicas’ worth of headroom (5.6k/s each). Even with
        ±10% jitter, bulk-warming the entire catalog creates a dangerous wave—warm only the hot working set and widen
        jitter beyond ±10%.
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
          'Names the set-after-delete race (a concurrent reader fetches the old price before commit, stalls, and runs SET after the writer’s DELETE) plus bypass write paths (bulk jobs, SQL fixes) and transient failed deletes; explains why the stale value sticks until TTL expires.',
        redFlag:
          '“Switch to write-through and it’s always consistent” (ignores writes from other services or bulk jobs that bypass the cache, and leaves concurrent update reordering unsolved).',
      },
      {
        criterion: 'Closing the race',
        midLevel: '“Delete twice” / “add a short sleep and delete again”.',
        signal:
          'Uses global leases (where DELETE invalidates any in-flight fill token) or version-conditional sets (Lua check rejecting older version numbers); explains that delayed double-delete only narrows the race window without closing it.',
      },
      {
        criterion: 'Coverage of writes',
        midLevel: 'Remember to call DELETE in every service.',
        signal:
          'Drives invalidation from the DB commit log via CDC (Postgres WAL / MySQL binlog) so bulk jobs, migrations, and other services are automatically covered; uses idempotent at-least-once handling and keeps a short hard TTL as a backstop.',
      },
      {
        criterion: 'Measuring it',
        midLevel: '—',
        signal:
          'Adds continuous sampled cache-vs-DB comparison with an explicit staleness SLO and alerting (Meta’s Polaris / Uber’s Compare Cache pattern), and ensures checkout always reads the source of truth rather than cache.',
      },
    ],
    modelAnswer:
      'The DB commit and cache DELETE aren’t atomic with concurrent reads. A request that missed a millisecond before the price update read yesterday’s price from Postgres, stalled briefly, and its SET landed after our DELETE—pinning the old price until TTL expired. Bypass writes (like a warehouse bulk update) or a dropped Redis DELETE can cause the same symptom. I’d close the race with a lease (the DELETE invalidates in-flight fill tokens) or a version-conditional SET via Lua that rejects any version lower than what was invalidated. Then I’d move invalidation off the app write path onto Postgres logical decoding (CDC) so every committed write invalidates automatically, cap the hard TTL at ~5 minutes as a backstop, and run a background sampler comparing Redis to Postgres that pages if more than 1 in 1M reads is stale for over a minute. Finally, checkout never trusts the cached price—it reads Postgres directly.',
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
        midLevel: '“Just do a rolling restart—Redis is HA.”',
        signal:
          'Calculates the cold-start miss spike per restarted node (total hits ÷ N shards), checks it against the DB’s 3× headroom, and notes that restarting nodes faster than they re-warm stacks multiple cold shards together.',
      },
      {
        criterion: 'Protection on the miss path',
        midLevel: 'Add automatic client retries on timeout.',
        signal:
          'Turns on request coalescing (single-flight or global leases) and stale-while-revalidate on hot keys before starting the upgrade; explicitly avoids unbounded client retries (retry storms are covered in B2).',
      },
      {
        criterion: 'Warm-up',
        midLevel: 'Pre-warm every key with a bulk script.',
        signal:
          'Upgrades replicas first and promotes a warm replica (so no shard goes cold), or routes misses on a new cluster to the old warm cluster first (mcrouter WarmUpRoute pattern); rate-limits any DB warm-up to spare headroom and upgrades one shard at a time gated on hit-ratio recovery.',
      },
      {
        criterion: 'Fallback',
        midLevel: '—',
        signal:
          'Prepares an explicit load-shedding / degraded-mode switch (disabling non-critical widgets or secondary reads) if hit ratio drops below a threshold, and validates the plan in a game day with caching disabled.',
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
        midLevel: '“Add more Redis shards or scale up the cluster.”',
        signal:
          'Explains that one key hashes to one shard’s single command thread (~100k–150k ops/s ceiling), so adding shards changes nothing; shard read replicas scale only up to the replica count and introduce replication lag.',
      },
      {
        criterion: 'Primary fix',
        midLevel: '—',
        signal:
          'Adds a short-TTL per-host L1 cache in app memory (bounding remote cache traffic to at most H hosts ÷ T1 seconds, e.g., 200 hosts / 2 s = 100 req/s) or RESP3 server-assisted client-side caching, while stating the explicit ≤ T1 staleness trade-off.',
      },
      {
        criterion: 'Alternative',
        midLevel: '—',
        signal:
          'Uses read-salting—replicating the hot key across k suffixes (key:0…key:k-1) on different shards and picking a random suffix per read (the read-side mirror of M01’s write-salting)—noting that every invalidation must now update or delete all k copies.',
      },
      {
        criterion: 'Detection',
        midLevel: '—',
        signal:
          'Runs continuous hot-key detection (client-side top-k counters or Redis LFU sampling) to auto-promote viral keys into L1, and wraps L1 refreshes in per-host single-flight so 500 hosts don’t stampede Redis when the L1 TTL expires.',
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
