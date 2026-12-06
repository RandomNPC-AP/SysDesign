import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §3 Cloud & open-source comparison (partitioning axis only; replication is matrixed in B2)

export const criteria: TradeoffCriterion[] = [
  { key: 'scheme', label: 'Placement', description: 'How a key maps to a partition' },
  {
    key: 'autoSplit',
    label: 'Auto split',
    kind: 'boolean',
    description: 'Splits hot or large partitions without operator action',
  },
  { key: 'ceiling', label: 'Per-partition ceiling', description: 'The limit one hot key or partition hits first' },
  { key: 'keyFloor', label: 'Smallest movable unit', description: 'Below this, load cannot be spread by the system' },
  { key: 'secondaryIndex', label: 'Secondary index model' },
  { key: 'reshard', label: 'Online resharding', kind: 'rating', description: '5 = transparent; 1 = rebuild/migrate' },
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
    id: 'ddb',
    name: 'DynamoDB',
    provider: 'aws',
    category: 'KV / document',
    values: {
      scheme: 'Hash of partition key; sort key orders within',
      autoSplit: true,
      ceiling: '≈3,000 RCU / 1,000 WCU per partition (also ≈10 GB)',
      keyFloor: 'One item (split-for-heat isolates, never divides)',
      secondaryIndex: 'GSI (async, own partitions, own WCU) · LSI (local, 10 GB item-collection cap)',
      reshard: 5,
      opsBurden: 1,
    },
    notes: (
      <>
        Provisioned throughput (Read/Write Capacity Units — RCU/WCU) was originally divided evenly across partitions,
        so a skewed table throttled at a fraction of what customers paid for. Bursting, adaptive capacity,
        split-for-heat, and global admission control (which decouples table-level rate limits from partition placement)
        fixed most of this (ATC’22). Split-for-heat still declines to split a monotonically increasing sort key (“line
        of heat”) because new timestamps keep piling onto the newest split. Local Secondary Indexes (LSIs) prevent
        splitting an item collection past 10 GB. A throttled Global Secondary Index (GSI) back-pressures (slows down or
        rejects) writes to the base table, and every base write changing an indexed attribute is billed again on the
        GSI.
      </>
    ),
  },
  {
    id: 'aurora-limitless',
    name: 'Aurora PostgreSQL Limitless Database',
    provider: 'aws',
    category: 'Sharded SQL',
    values: {
      scheme: 'Hash of shard key; sharded / reference / collocated tables',
      autoSplit: false,
      ceiling: 'One shard’s compute (ACU)',
      keyFloor: 'One shard-key value',
      secondaryIndex: 'Indexes are per shard; cross-shard queries go through routers',
      reshard: 3,
      opsBurden: 2,
    },
    notes: (
      <>
        Postgres-compatible sharding fronted by a router tier. You choose per table whether it is sharded, a{' '}
        <em>reference table</em> (small lookup data copied to every shard for local joins), or <em>collocated</em>{' '}
        (sharing the same shard key so related tables stay on the same shard). Any query missing the shard key turns
        into a router-level scatter-gather fan-out. Newer service: verify current limits and region availability.
      </>
    ),
  },
  {
    id: 'kinesis',
    name: 'Kinesis Data Streams',
    provider: 'aws',
    category: 'Stream',
    values: {
      scheme: 'MD5 of partition key into shard hash ranges',
      autoSplit: false,
      ceiling: '1 MB/s or 1,000 records/s in, 2 MB/s out per shard',
      keyFloor: 'One partition key',
      secondaryIndex: 'n/a',
      reshard: 3,
      opsBurden: 1,
    },
    notes: (
      <>
        On-demand mode automatically adds shards for aggregate traffic, but a single hot partition key is still capped
        at one shard’s 1 MB/s or 1,000 records/s ceiling. Resharding (split/merge) creates parent and child shards;
        consumers must finish draining the parent shard before reading its children so records for the same key stay
        strictly in order.
      </>
    ),
  },
  {
    id: 'cosmos',
    name: 'Cosmos DB (NoSQL)',
    provider: 'azure',
    category: 'KV / document',
    values: {
      scheme: 'Hash of partition key (up to 3-level hierarchical)',
      autoSplit: true,
      ceiling: '10,000 RU/s per physical partition; 20 GB per logical partition',
      keyFloor: 'One logical partition (unless hierarchical key)',
      secondaryIndex: 'Automatic per-partition index; cross-partition queries fan out',
      reshard: 2,
      opsBurden: 1,
    },
    notes: (
      <>
        The partition key is immutable — changing it later requires copying the entire container. Provisioned throughput
        (Request Units/sec, <code>RU/s</code>) is divided evenly across physical partitions, so one hot logical
        partition only gets <code>total / physicalPartitions</code> (capped at 10,000 RU/s). Hierarchical keys (e.g.{' '}
        <code>/tenantId/userId/id</code>) let a single whale tenant exceed the 20 GB logical-partition cap while
        keeping tenant queries scoped, but they cannot be retrofitted onto an existing container.
      </>
    ),
  },
  {
    id: 'az-elastic',
    name: 'Azure Database for PostgreSQL elastic clusters (Citus)',
    provider: 'azure',
    category: 'Sharded SQL',
    values: {
      scheme: 'Hash of distribution column; co-located tables',
      autoSplit: false,
      ceiling: 'One worker node',
      keyFloor: 'One distribution-column value',
      secondaryIndex: 'Local per shard; queries without the distribution column fan out',
      reshard: 4,
      opsBurden: 2,
    },
    notes: (
      <>
        Successor to Azure Cosmos DB for PostgreSQL (new deployments blocked; retirement March 31, 2029). Citus creates
        32 logical shards per distributed table by default (<code>citus.shard_count</code>); the rebalancer moves whole
        shards to new workers without re-hashing keys. Pick the distribution column so frequent joins are co-located on
        the same shard — joining across different distribution columns forces workers to shuffle rows over the network.
      </>
    ),
  },
  {
    id: 'az-sql-edt',
    name: 'Azure SQL Database elastic database tools',
    provider: 'azure',
    category: 'Sharded SQL',
    values: {
      scheme: 'Shard map (range or list) managed client-side',
      autoSplit: false,
      ceiling: 'One database’s DTU/vCore',
      keyFloor: 'One shardlet key',
      secondaryIndex: 'Local per database',
      reshard: 2,
      opsBurden: 4,
    },
    notes: (
      <>
        Provides a shard-map manager plus data-dependent routing in the client library, mapping each key or key range
        (“shardlet”) to a database; split/merge is a separate tool you operate yourself. Because every request consults
        the shard map, treat it as a tier-0 dependency: cache it locally and version it so stale clients recover
        cleanly.
      </>
    ),
  },
  {
    id: 'spanner',
    name: 'Cloud Spanner',
    provider: 'gcp',
    category: 'Distributed SQL',
    values: {
      scheme: 'Key-range splits, interleaving co-locates children',
      autoSplit: true,
      ceiling: 'One split’s serving node; monotonic keys hit the last split',
      keyFloor: 'One row (key)',
      secondaryIndex: 'Global indexes (their own splits; can hotspot)',
      reshard: 5,
      opsBurden: 1,
    },
    notes: (
      <>
        Auto-splits key ranges by both size and load, but a monotonically increasing primary key (timestamp or sequence)
        always appends to the last split; avoid that with UUIDv4, a hash prefix, or <em>bit-reversed sequences</em>{' '}
        (reversing the binary bits of 1, 2, 3… scatters consecutive IDs evenly across the keyspace).{' '}
        <em>Interleaved tables</em> store child rows physically next to their parent row (making parent-child joins
        fast), which also means a giant parent creates a giant split. Use Key Visualizer to spot hot key ranges.
      </>
    ),
  },
  {
    id: 'bigtable',
    name: 'Bigtable',
    provider: 'gcp',
    category: 'Wide-column',
    values: {
      scheme: 'Lexicographic row-key ranges (tablets)',
      autoSplit: true,
      ceiling: 'One tablet’s node; sequential row keys = one hot tablet',
      keyFloor: 'One row (256 MB hard row limit)',
      secondaryIndex: 'None native: build extra tables / views',
      reshard: 5,
      opsBurden: 1,
    },
    notes: (
      <>
        Row-key design <em>is</em> the partitioning design because Bigtable sorts rows alphabetically/by bytes into
        contiguous tablets. Use reverse domain names (e.g. <code>com.example.shop#user</code>) and promote high-variance
        fields to the front — never lead with a raw timestamp, which pins all writes onto one tablet. Tablets split and
        rebalance automatically, but cannot divide a single hot row.
      </>
    ),
  },
  {
    id: 'firestore',
    name: 'Firestore',
    provider: 'gcp',
    category: 'Document',
    values: {
      scheme: 'Range-partitioned docs and indexes',
      autoSplit: true,
      ceiling: '500 writes/s to a collection with sequential indexed values; “500/50/5” ramp rule',
      keyFloor: 'One document (≈1 sustained write/s guidance)',
      secondaryIndex: 'Every indexed field is a global index',
      reshard: 5,
      opsBurden: 1,
    },
    notes: (
      <>
        Sequential document IDs or indexed timestamp fields concentrate writes on the newest index range. Because
        Firestore splits hot ranges reactively, ramp traffic to a new collection using the “500/50/5” rule (start at
        500 ops/s and increase by at most 50% every 5 minutes) so splits keep pace. Explicitly exempt monotonic fields
        from automatic indexing when you don’t query on them.
      </>
    ),
  },
  {
    id: 'vitess',
    name: 'Vitess',
    provider: 'oss',
    category: 'Sharded SQL',
    values: {
      scheme: 'Keyspace ID via vindex (hash, lookup, custom) → shard ranges (-80, 80-)',
      autoSplit: false,
      ceiling: 'One MySQL shard',
      keyFloor: 'One keyspace ID',
      secondaryIndex: 'Lookup vindex = global index table kept in sync on write',
      reshard: 4,
      opsBurden: 4,
    },
    notes: (
      <>
        A <em>vindex</em> (virtual index) maps a column like <code>user_id</code> to a hex keyspace ID, and shards own
        hex ranges (e.g. <code>-80</code> = lower half <code>0x00..0x7F</code>, <code>80-</code> = upper half), so you
        can split <code>-80</code> into <code>-40,40-80</code> without touching other shards. Online resharding uses
        VReplication (bulk copy + binlog catch-up + <code>SwitchTraffic</code>), which stays live but takes hours to
        days on multi-TB shards. Lookup vindexes act like a global secondary index maintained synchronously on write.
      </>
    ),
  },
  {
    id: 'crdb',
    name: 'CockroachDB',
    provider: 'oss',
    category: 'Distributed SQL',
    values: {
      scheme: 'Key ranges (512 MiB default), load-based splitting',
      autoSplit: true,
      ceiling: 'One range’s leaseholder',
      keyFloor: 'One key; sequential keys need hash-sharded indexes',
      secondaryIndex: 'Global (indexes are separate ranges; writes become distributed txns)',
      reshard: 5,
      opsBurden: 3,
    },
    notes: (
      <>
        Each 512 MiB key range is served by one <em>leaseholder</em> replica and splits automatically by size or load (
        <code>kv.range_split.by_load</code>). Sequential primary keys still funnel all writes onto the last range’s
        leaseholder; <em>hash-sharded indexes</em> fix this by automatically prefixing keys with a small hash bucket so
        writes spread out, at the cost of fanning range scans across those buckets.
      </>
    ),
  },
  {
    id: 'mongodb',
    name: 'MongoDB sharded cluster',
    provider: 'oss',
    category: 'Document',
    values: {
      scheme: 'Ranged or hashed shard key; chunks (128 MB default) + balancer',
      autoSplit: true,
      ceiling: 'One shard’s primary',
      keyFloor: 'One shard-key value (“jumbo chunk” can’t split)',
      secondaryIndex: 'Local per shard unless the query has the shard key (scatter-gather)',
      reshard: 3,
      opsBurden: 3,
    },
    notes: (
      <>
        A low-cardinality shard key (like <code>country</code>) packs too many documents onto one value, creating a
        “jumbo chunk” past 128 MB that the balancer cannot split or move; a monotonic shard key creates a hot last
        chunk. <code>reshardCollection</code> (5.0+) changes the shard key online, but needs spare disk and I/O roughly
        equal to the collection size. Any query omitting the shard key scatters to every shard.
      </>
    ),
  },
  {
    id: 'elastic',
    name: 'Elasticsearch / OpenSearch',
    provider: 'oss',
    category: 'Search',
    values: {
      scheme: 'hash(_routing) % primaries',
      autoSplit: false,
      ceiling: 'One shard (guidance ≈10–50 GB)',
      keyFloor: 'One routing value',
      secondaryIndex: 'Documents are the index; query fans out to all shards',
      reshard: 2,
      opsBurden: 3,
    },
    notes: (
      <>
        Primary shard count is locked when an index is created; <code>_split</code> requires making the index read-only
        and multiplying by an integer factor of the original count. Custom <code>_routing</code> (e.g. by tenant) lets
        queries hit one shard, but invites whale-tenant hotspots. Instead of resharding in place, rotate to fresh
        time-based indexes (<em>index rollover</em>) once shards hit 10–50 GB — too many tiny shards waste JVM heap.
      </>
    ),
  },
  {
    id: 'kafka',
    name: 'Apache Kafka',
    provider: 'oss',
    category: 'Stream',
    values: {
      scheme: 'murmur2(key) % partitions',
      autoSplit: false,
      ceiling: 'One partition’s leader and consumer',
      keyFloor: 'One key',
      secondaryIndex: 'n/a',
      reshard: 1,
      opsBurden: 4,
    },
    notes: (
      <>
        Partitions can only be increased, never decreased — and raising the partition count changes{' '}
        <code>hash(key) % P</code> immediately. Older events for <code>user_42</code> stay on the old partition while
        new events land on a different partition, breaking per-key ordering across the change (the classic mod-N
        problem in streaming). Over-provision partition count P when creating the topic.
      </>
    ),
  },
  {
    id: 'redis-cluster',
    name: 'Redis / Valkey Cluster (and ElastiCache, Memorystore)',
    provider: 'oss',
    category: 'Cache / KV',
    values: {
      scheme: 'CRC16(key) mod 16,384 slots → nodes; {hash tags} co-locate',
      autoSplit: false,
      ceiling: 'One node’s single-threaded CPU',
      keyFloor: 'One key (big keys block slot migration)',
      secondaryIndex: 'n/a',
      reshard: 4,
      opsBurden: 3,
    },
    notes: (
      <>
        16,384 fixed hash slots is the textbook “fixed logical partitions” pattern: resharding moves whole slots
        between nodes without re-hashing keys. Putting braces around part of a key (<em>hash tags</em>, e.g.{' '}
        <code>{'{user42}'}:cart</code> and <code>{'{user42}'}:profile</code>) forces Redis to hash only the braced
        substring so related keys land in the same slot for multi-key commands — but overusing tags creates hot slots.
        During slot migration, nodes return <code>MOVED</code>/<code>ASK</code> redirects to stale clients; a single
        multi-MB “big key” blocks both migration and Redis’s single-threaded event loop.
      </>
    ),
  },
];

export const matrixFootnote =
  'Limits checked Dec 2026 against vendor docs; they change, so verify against current docs before relying on a number. Ratings are the author’s judgement.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  where: string;
  gotcha: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Vector index sharding',
    where:
      'Sharding by document id (random) forces every Approximate Nearest Neighbor (ANN) vector search to fan out to all shards and merge top-k results (scatter-gather tail latency). Sharding by IVF cluster/centroid groups similar vectors together so each query only probes the closest nprobe shards.',
    gotcha:
      'Centroid sharding inherits popularity skew: dense or popular topic clusters become hot partitions. Multi-tenant vector stores (one namespace per tenant) hit the exact same whale-tenant problem as sharded SQL.',
  },
  {
    concept: 'Inference routing with KV-cache affinity',
    where:
      'LLM inference caches the attention key/value (KV) tensors of already-processed prompt prefixes on GPU memory. Prefix-aware routers hash the prompt prefix (system prompt or conversation id) to the same replica to reuse that KV cache — textbook consistent hashing.',
    gotcha:
      'A shared system prompt used by every user acts like a celebrity key pinning one GPU replica. Production routers balance cache-hit rate against GPU queue depth using a load cap — the bounded-loads idea from the reading room.',
  },
  {
    concept: 'Mixture-of-Experts expert parallelism',
    where:
      'In MoE models, each expert sub-network is a partition and the learned gating network is the placement function deciding which expert processes each token.',
    gotcha:
      'Token-routing skew creates a hot expert partition; the “capacity factor” acts as the per-partition ceiling (overflow tokens get dropped or rerouted), and the auxiliary load-balancing training loss is a learned form of salting.',
  },
  {
    concept: 'Embedding tables in recommenders',
    where:
      'Splitting billion-row user/item embedding tables across GPUs (row-wise vs. table-wise sharding in frameworks like TorchRec) mirrors the hash-vs-entity placement decision.',
    gotcha:
      'Power-law item popularity creates hot embedding rows that saturate one GPU’s bandwidth; systems replicate or cache the hottest rows rather than trying to split a single row.',
  },
  {
    concept: 'Per-tenant LLM gateways',
    where: 'Token-budget, quota, and usage counters keyed by tenant_id.',
    gotcha:
      'Enterprise customers generate hot-key write contention on their quota counter; sharded/salted sub-counters with periodic rollups are the standard fix (setting up the rate-limiter discussion in M24).',
  },
];

// ===========================================================================
// §5 Flawed design doc

export const doc: DesignDoc = {
  title: 'RFC-217: Creator Reactions Service',
  author: 'Priya N. (Feed Platform)',
  status: 'In review',
  reviewers: ['Data Platform', 'SRE', 'Payments'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Reactions (like, fire, clap) currently live in the monolith’s Postgres, ',
            'and the table is 3.1 TB. ',
            'We expect 4× growth after the creator program launches in Q2. ',
            'This RFC moves reactions to a dedicated sharded service.',
          ],
        },
      ],
    },
    {
      heading: 'Data model and sharding',
      blocks: [
        {
          type: 'p',
          content: [
            'reactions(post_id, user_id, type, created_at) with primary key (post_id, user_id). ',
            {
              flawId: 'F1',
              text: 'Rows are placed on shard = crc32(post_id) % 16 across 16 Postgres hosts; when we need more capacity we will grow the fleet to 24 hosts and re-run the backfill job. ',
            },
            'Each host is sized for 1.5 TB and 20k writes/s. ',
            'Keeping all reactions for a post on one host ',
            'makes “has this user reacted?” a single-shard lookup.',
          ],
        },
      ],
    },
    {
      heading: 'Counters',
      blocks: [
        {
          type: 'p',
          content: [
            {
              flawId: 'F2',
              text: 'Each post has one reaction_counts row on the post’s shard, incremented in the same transaction as the reaction insert; viral posts are not a concern because load spreads evenly across all 16 shards. ',
            },
            'Counts are read by the feed ',
            'on every impression.',
          ],
        },
      ],
    },
    {
      heading: 'Analytics',
      blocks: [
        {
          type: 'p',
          content: [
            {
              flawId: 'F3',
              text: 'Raw reaction events are also written to a Bigtable table with row key yyyyMMddHH#post_id#user_id, so hourly trend jobs can scan one contiguous key range per hour. ',
            },
            'Data older than 90 days ',
            'is deleted by a TTL policy.',
          ],
        },
      ],
    },
    {
      heading: 'Creator dashboard and payouts',
      blocks: [
        {
          type: 'p',
          content: [
            {
              flawId: 'F4',
              text: 'A global secondary index keyed by creator_id is maintained asynchronously from each shard’s change stream; the creator dashboard and the monthly payout job both read totals from this index. ',
            },
            'Payouts run at 00:00 UTC ',
            'on the 1st of each month.',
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
            'Dual-write from the monolith for two weeks, ',
            'compare counts nightly, ',
            'then cut reads over per region. ',
            'Rollback is a feature flag.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'F1',
    title: 'mod-N placement on physical hosts',
    severity: 'critical',
    category: 'Rebalancing',
    comment: (
      <>
        <code>crc32(post_id) % 16</code> bakes the physical host count into every row’s location. Going 16 → 24 keeps
        only keys where <code>h mod 16 = h mod 24</code> (remainders 0–15 out of every 48, i.e. one third), so ~67% of
        12+ TB has to move at once while serving live traffic, and “re-run the backfill” means every host is both
        sending and receiving. You also can’t add a single host incrementally — every resize becomes an all-fleet
        reshuffle.
      </>
    ),
    fix: (
      <>
        Hash into a fixed number of logical shards chosen once (e.g. 4,096, or 480 like Notion for clean divisibility),
        and store a versioned <code>logical → physical</code> routing map in config. Growing the fleet then moves whole
        logical shards (≈1/N′ of data), throttled per stream, while routers roll forward to the new map version
        (epoch).
      </>
    ),
  },
  {
    id: 'F2',
    title: 'Single counter row per post (write-hot key)',
    severity: 'critical',
    category: 'Hot keys',
    comment: (
      <>
        Hashing by <code>post_id</code> balances <em>posts</em> across shards, not <em>reactions</em>. A viral post
        getting 50k reactions/s sends 50k updates/s to one single <code>reaction_counts</code> row on one Postgres host.
        Because Postgres takes a row lock during an <code>UPDATE</code>, all 50k transactions line up single-file on
        that one lock long before the host’s 20k writes/s budget — and since the counter increment runs inside the same
        transaction as the reaction insert, reaction inserts stall too. Adding more shards never moves a single row.
      </>
    ),
    fix: (
      <>
        Write-salt the counter into k sub-rows (<code>post_id, bucket</code>) picked via{' '}
        <code>hash(user_id) % k</code> and sum them on read — enabling salting per post only once lightweight router
        sampling (sampled top-k) flags it as hot — or append reactions and roll counts up asynchronously. Serve feed
        count reads from cache (M03), since salting multiplies database reads by k.
      </>
    ),
  },
  {
    id: 'F3',
    title: 'Timestamp-leading row key',
    severity: 'major',
    category: 'Key design',
    comment: (
      <>
        Bigtable sorts rows lexicographically (like words in a dictionary), so <code>2026120514...</code> always sorts
        after <code>2026120513...</code>. Leading the key with <code>yyyyMMddHH</code> sends 100% of writes in the
        current hour to the single tablet holding the newest range. Auto-splitting chases the tail but can’t spread an
        append-only stream, capping ingest at one node — the “contiguous scan per hour” you optimized for is the exact
        cause of the bottleneck.
      </>
    ),
    fix: (
      <>
        Lead with a well-distributed prefix (<code>post_id#yyyyMMddHH</code>, or a small hash bucket{' '}
        <code>bucket(0..63)#yyyyMMddHH#...</code>). Hourly batch jobs then scan 64 ranges in parallel — moving the
        fan-out cost to an offline analytics job instead of breaking live ingest.
      </>
    ),
  },
  {
    id: 'F4',
    title: 'Global index on a skewed attribute used for money',
    severity: 'major',
    category: 'Secondary indexes',
    comment: (
      <>
        A global secondary index is its own partitioned table keyed by <code>creator_id</code>. Because creator
        popularity follows a power law, the top creator’s index partition receives every reaction across all of their
        posts — recreating the hot-partition bottleneck you avoided in the base table (and in DynamoDB, a throttled GSI
        back-pressures base-table writes). Worse, the index updates asynchronously and payouts read it right at 00:00
        UTC with no completeness barrier, so events from the final minutes of the month (when lag spikes highest) get
        missed and creators are under-paid.
      </>
    ),
    fix: (
      <>
        Build creator totals as a separate aggregate keyed by <code>(creator_id, bucket)</code> with salting for top
        creators, and run payouts only after confirming every shard’s Change Data Capture (CDC) stream has delivered
        every commit past the month-end log position (LSN watermark), reconciled against base-table counts. The
        dashboard can stay approximate; money can’t.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-01-partitioning-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size a sharded orders store and its first resize',
  prompt: 'Size the shard count for a 2-year plan, the whale merchant’s split, and the cost of the first resize.',
  givens: [
    'Dataset today 6 TB, growing 3 TB/year. Plan for 2 years (12 TB).',
    'Keep each shard ≤ 1 TB (backup/restore and rebalance time).',
    'Peak writes 150,000/s. One shard sustains 12,000 writes/s; run shards at ≤ 60% utilisation.',
    'Partition key is merchant_id. The largest merchant produces 9% of writes.',
    'Migration ingest into a new node: 200 MB/s. Use decimal units (1 TB = 1,000 GB).',
  ],
  inputs: [
    {
      id: 'storageShards',
      label: 'Shards needed for storage (2-year plan)',
      unit: 'shards',
      answer: 12,
      tolerance: 1.2,
      hint: '12 TB / 1 TB per shard',
    },
    {
      id: 'throughputShards',
      label: 'Shards needed for peak writes',
      unit: 'shards',
      answer: 21,
      tolerance: 1.2,
      hint: '150k / (12k × 0.6) = 20.8, round up',
    },
    {
      id: 'whaleSplit',
      label: 'Sub-partitions the largest merchant needs',
      unit: '×',
      answer: 2,
      tolerance: 1.3,
      hint: '9% × 150k = 13.5k/s vs 7.2k/s usable per shard',
    },
    {
      id: 'modNMovedTB',
      label: 'Data moved going 21 → 22 shards with hash % N',
      unit: 'TB',
      answer: 11.5,
      tolerance: 1.3,
      hint: 'Kept fraction ≈ 1/22',
    },
    {
      id: 'fixedMinutes',
      label: 'Minutes to fill the 22nd node with fixed logical partitions',
      unit: 'min',
      answer: 45,
      tolerance: 1.5,
      hint: 'Moved ≈ 12 TB / 22 at 200 MB/s',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Storage: <code>12 TB / 1 TB = 12</code> shards.
      </li>
      <li>
        Throughput: usable capacity per shard at 60% target is <code>12,000 × 0.6 = 7,200</code>/s;{' '}
        <code>150,000 / 7,200 = 20.8</code> → <strong>21</strong> shards. Throughput, not storage, drives the count:{' '}
        <code>max(12, 21) = 21</code>.
      </li>
      <li>
        Whale: <code>0.09 × 150,000 = 13,500</code>/s; <code>13,500 / 7,200 = 1.875</code> → <strong>2</strong>{' '}
        sub-partitions (key <code>merchant_id, hash(order_id) % 2</code>). Call out what breaks: per-merchant
        transactions now span two shards, and “all orders for merchant X” becomes a 2-way scatter-gather.
      </li>
      <li>
        mod-N resize: only keys where <code>h % 21 = h % 22</code> stay put (≈ <code>1/22</code>), so ≈{' '}
        <code>21/22 = 95.5%</code> of 12 TB ≈ <strong>11.5 TB</strong> moves, touching all 22 nodes.
      </li>
      <li>
        Fixed logical partitions (e.g. 1,024 → ~46 per node): moved ≈ <code>1/22 × 12 TB = 0.545 TB = 545 GB</code>;{' '}
        <code>545 / 0.2 GB/s = 2,727 s ≈</code> <strong>45 min</strong>, bounded by the single receiving node’s 200
        MB/s ingest limit. Name the trade-off: raising the throttle finishes faster but steals CPU/IO from live traffic
        (migration tax), pushing up p99 latency.
      </li>
      <li>
        Staff sanity check: 1,024 logical partitions ÷ 21 nodes leaves headroom to scale to ~100 nodes before partitions
        get too coarse, and each logical partition is ≈12 GB at year 2 — small enough to migrate in about a minute.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-01-partitioning-celebrity',
    kind: 'defend',
    difficulty: 'staff',
    title: 'A celebrity post: do we add more shards?',
    prompt:
      'A celebrity’s post gets 1M reads/s and 60k likes/s. Your interviewer asks, “We’re already sharded by post_id across 64 shards. Do we add more shards?”',
    rubric: [
      {
        criterion: 'Diagnosis',
        midLevel: '“Yes, add shards / use consistent hashing.”',
        signal:
          'One key’s load is independent of shard count; the single shard holding it is the ceiling (e.g. DynamoDB caps one partition at ≈1,000 WCU, and split-for-heat isolates an item but can never divide it).',
        redFlag: '“Consistent hashing solves hot keys.”',
      },
      {
        criterion: 'Write path',
        midLevel: 'Bigger instance for that shard.',
        signal:
          'Write-salted counter: spread likes across k sub-keys via hash(user_id) % k (enabling k only for hot keys detected by router sampling), roll up asynchronously, and deduplicate by (post, user) so retries don’t double-count.',
      },
      {
        criterion: 'Read path',
        midLevel: 'Salt reads too.',
        signal:
          'Salting multiplies database reads by k; serve like counts from a cache tier with request coalescing (merging concurrent misses into one backend fetch) or read replicas (M03, B2), accepting ~1 s staleness.',
      },
      {
        criterion: 'Detection & ops',
        midLevel: '—',
        signal:
          'Continuous hot-key detection on the router (sampled top-k or count-min sketch — a tiny probabilistic frequency tracker), per-key mitigation, and alerts on max/mean shard load instead of cluster average.',
      },
    ],
    modelAnswer:
      'No. Adding shards lowers the average, and the post’s single key still lands on one shard. I split the problem in two. Writes: likes go to k = 64 salted sub-counters on different shards, deduplicated by (post, user) and rolled up every second; k is assigned only to keys our router’s sampled top-k flags as hot. Reads: 1M reads/s of a number that can be a second stale belong in a cache tier with request coalescing, not the shard. I’d alert on max/mean shard load, because average utilisation will look fine during the incident.',
  },
  {
    id: 'mastery-01-partitioning-secondary-index',
    kind: 'defend',
    difficulty: 'core',
    title: 'Local or global secondary index for “orders by merchant”?',
    prompt:
      'Orders are sharded by customer_id. Product wants “all orders for merchant M, newest first” at p99 < 100 ms. Local or global secondary index?',
    rubric: [
      {
        criterion: 'Local index cost',
        midLevel: '“Local is slow.”',
        signal:
          'Local = scatter-gather to all N shards; p99 becomes the slowest of N shards (probability of hitting ≥1 slow p99 shard is 1 − 0.99^N ≈ 47% at N = 64).',
      },
      {
        criterion: 'Global index cost',
        midLevel: '“Global is fast.”',
        signal:
          'Global = an extra partitioned write per order, updated asynchronously (so reads can lag), and keyed by merchant_id: the largest merchant creates a hot index partition, and in DynamoDB a throttled GSI back-pressures base writes.',
      },
      {
        criterion: 'Alternative',
        midLevel: '—',
        signal:
          'A CDC-fed materialized view keyed by (merchant_id, bucket, time) with salting for top merchants; or re-shard by merchant_id if merchant queries are the dominant access pattern.',
      },
      {
        criterion: 'Decision rule',
        midLevel: '—',
        signal:
          'Ties the choice to query frequency and merchant skew: global index or materialized view when the query is hot and selective; local index when rare or when N is small.',
      },
    ],
  },
  {
    id: 'mastery-01-partitioning-when-to-shard',
    kind: 'defend',
    difficulty: 'core',
    title: 'Should a 2 TB SaaS Postgres shard by tenant_id next quarter?',
    prompt:
      'You’re at a B2B SaaS with a 2 TB Postgres primary at 60% CPU. The team proposes sharding by tenant_id next quarter. Defend your recommendation.',
    rubric: [
      {
        criterion: 'Whether to shard',
        midLevel: '“Yes, shard by tenant_id now.”',
        signal:
          'Use cheaper levers first: vertical scaling (bigger box), read replicas for read traffic, single-node declarative table partitioning (splitting big tables by date inside one Postgres), and archiving cold data. Shard only on measured triggers: write ceiling, VACUUM / transaction-ID wraparound risk (Postgres’s 32-bit XID limit), backup restore time vs. Recovery Time Objective (RTO), or per-table size (Notion’s caps: 500 GB/table, 10 TB/db).',
      },
      {
        criterion: 'How to shard',
        midLevel: 'Pick tenant_id.',
        signal:
          'Logical shards ≫ physical hosts (Notion: 480 over 32) so later resharding moves whole logical shards instead of re-hashing; add a tenant directory to isolate whale tenants onto dedicated shards.',
      },
      {
        criterion: 'What you lose',
        midLevel: '—',
        signal:
          'Cross-tenant SQL queries, global unique constraints and foreign keys, and cheap cross-shard transactions; cross-tenant analytics moves to a warehouse via CDC.',
      },
      {
        criterion: 'Build vs buy',
        midLevel: '—',
        signal: 'Managed/OSS sharding (Citus/elastic clusters or Vitess) vs. custom app-level routing, weighing the long-term cost of owning online resharding tooling.',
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
  extra?: { label: string; url: string };
  takeaway: string;
}

export const READING_VERIFIED_ON = '2026-12-02';

export const readings: Reading[] = [
  {
    title:
      'Amazon DynamoDB: A Scalable, Predictably Performant, and Fully Managed NoSQL Database Service',
    source: 'Elhemali et al., USENIX ATC 2022',
    url: 'https://www.usenix.org/conference/atc22/presentation/elhemali',
    takeaway:
      'Dividing provisioned throughput evenly across partitions failed under real, non-uniform access: tables throttled at a fraction of what customers paid for. DynamoDB fixed this in stages (bursting, adaptive capacity, split-for-heat, then global admission control that decoupled admission from partition placement), which is why partition-level ceilings, not table-level ones, are the number to design around.',
  },
  {
    title: 'Herding elephants: Lessons learned from sharding Postgres at Notion',
    source: 'Garrett Fidalgo, Notion Engineering',
    url: 'https://www.notion.com/blog/sharding-postgres-at-notion',
    extra: { label: 'Follow-up: The Great Re-shard', url: 'https://www.notion.com/blog/the-great-re-shard' },
    takeaway:
      'Notion sharded when VACUUM stalls and transaction-ID wraparound risk made the monolith unsafe, partitioning by workspace ID so a workspace’s blocks stay on one shard. They chose 480 logical shards over 32 physical databases up front, so the later re-shard moved shards with logical replication instead of re-hashing data.',
  },
  {
    title: 'Scaling services with Shard Manager',
    source: 'Meta Engineering, 2020',
    url: 'https://engineering.fb.com/2020/08/24/production-engineering/scaling-services-with-shard-manager/',
    takeaway:
      'Meta separated “which key belongs to which application-defined shard” from “which server hosts that shard”, and built one platform for placement, load balancing, failover and shard scaling across hundreds of services. This worked because moving a shard became a generic, safe operation instead of something each team scripted for itself.',
  },
  {
    title: 'Consistent Hashing with Bounded Loads',
    source: 'Google Research, 2017',
    url: 'https://research.google/blog/consistent-hashing-with-bounded-loads/',
    takeaway:
      'Plain consistent hashing gives no per-server capacity guarantee, so skewed keys overload individual servers. Capping each server at c × average load and forwarding overflow clockwise keeps most of the cache affinity while bounding the maximum, and Vimeo shipped it in HAProxy for its video cache tier; it only works where any node can serve any key (stateless or cache tiers).',
  },
  {
    title: 'Workload isolation using shuffle-sharding',
    source: 'Colm MacCarthaigh, Amazon Builders’ Library',
    url: 'https://aws.amazon.com/builders-library/workload-isolation-using-shuffle-sharding/',
    takeaway:
      'Plain sharding contains a bad or huge tenant to its shard but takes everyone else on that shard down with it. Giving each customer a near-unique combination of workers (from Route 53’s practice) makes the chance of two customers sharing an entire shard combinatorially small, which is the blast-radius answer to the whale-tenant problem.',
  },
];

export const supplementaryReading: Reading = {
  title: 'Scaling DynamoDB: How partitions, hot keys, and split for heat impact performance (Part 3)',
  source: 'AWS Database Blog',
  url: 'https://aws.amazon.com/blogs/database/part-3-scaling-dynamodb-how-partitions-hot-keys-and-split-for-heat-impact-performance',
  takeaway:
    'Supplementary reading for the hot-key section: DynamoDB’s partitions, hot keys and split for heat, from the vendor’s side.',
};
