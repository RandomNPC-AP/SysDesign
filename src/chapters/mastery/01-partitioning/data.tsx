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
        Provisioned throughput was originally divided evenly across partitions, so a skewed table throttled at a
        fraction of its provisioned total; burst, adaptive capacity, split-for-heat and global admission control fixed
        most of it (ATC’22). Split-for-heat declines to split a monotonically increasing sort key (“line of heat”).
        LSIs block item-collection splitting. A throttled GSI back-pressures writes to the base table, and every base
        write that changes an indexed attribute is billed again on the GSI.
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
        Postgres-compatible sharding with a router tier; choose sharded vs reference vs collocated tables per access
        pattern. A shard key that isn’t in a query turns it into a router-level fan-out. Newer service: verify current
        limits and region availability.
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
        On-demand mode adds shards, but one hot partition key is still capped at a single shard’s 1 MB/s / 1,000
        rec/s. Resharding (split/merge) creates parent/child shards; consumers must drain parents first to keep per-key
        order.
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
        Partition key is immutable; changing it means copying the container. Provisioned RU/s is spread evenly across
        physical partitions, so the hot logical partition gets <code>total / physicalPartitions</code> (max 10,000
        RU/s). Hierarchical keys (e.g. <code>/tenantId/userId/id</code>) let one tenant exceed 20 GB but can’t be added
        to an existing container.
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
        Successor to Azure Cosmos DB for PostgreSQL (new deployments blocked; retirement March 31, 2029). Citus default
        32 shards per distributed table (<code>citus.shard_count</code>); the shard rebalancer moves shards, never
        re-hashes. Pick the distribution column so joins are co-located; a cross-tenant join pays a network shuffle.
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
        Shard map manager + data-dependent routing in the client library; split/merge is a separate tool you operate.
        The shard map is a dependency in every request path: cache it and version it.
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
        Auto-splits by size and load, but a monotonically increasing primary key (timestamp, sequence) always writes the
        last split; use UUIDv4, bit-reversed sequences or a hash prefix. Interleaved tables co-locate parent and
        children (cheap joins) and make a whale parent a whale split. Use Key Visualizer to find hot ranges.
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
        Row-key design <em>is</em> the partitioning design. Reverse domain + field promotion, never leading timestamps.
        Tablets rebalance automatically but can’t help a single hot row.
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
        Sequential document IDs or indexed timestamp fields create hotspots; ramp new collections with “500/50/5”
        (start at 500 ops/s, +50% every 5 minutes). Exempt monotonic fields from indexing when you don’t query them.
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
        Resharding is VReplication (copy + catch-up + <code>SwitchTraffic</code>), online but measured in hours to days
        for large shards. Lookup vindexes are a global secondary index you pay for on every write. Shard ranges are
        keyspace-ID ranges, so you can split <code>-80</code> into <code>-40,40-80</code> without touching other
        shards.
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
        Ranges split at 512 MiB or by load (<code>kv.range_split.by_load</code>). Sequential primary keys concentrate
        writes on one range; hash-sharded indexes spread them at the cost of range-scan fan-out across buckets.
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
        A low-cardinality or monotonic shard key produces jumbo chunks or a hot last chunk.{' '}
        <code>reshardCollection</code> (5.0+) is online but needs spare storage and I/O roughly proportional to the
        collection. Queries without the shard key scatter to every shard.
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
        Primary shard count is fixed at index creation; <code>_split</code> needs a read-only index and a multiplier of
        the original count. Custom <code>_routing</code> (e.g. by tenant) is a whale-tenant hotspot waiting to happen.
        Too many small shards waste heap; plan with index rollover instead.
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
        Partitions can only be increased, and increasing them remaps <code>hash(key) % P</code>, breaking per-key
        ordering across the change: the mod-N problem in a streaming system. Over-provision P at topic creation.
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
        16,384 fixed slots is the “fixed logical partitions” pattern. Hash tags (<code>{'{user42}'}:cart</code>) enable
        multi-key ops but can concentrate a slot. Slot migration redirects clients with MOVED/ASK; a multi-MB “big key”
        stalls migration and the single-threaded node.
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
      'Sharding by document id (random) makes every ANN query fan out to all shards and merge top-k (scatter-gather tail). Sharding by IVF cluster/centroid keeps queries to nprobe shards.',
    gotcha:
      'Centroid sharding inherits skew: popular centroids become hot partitions. Multi-tenant vector stores (namespaces per tenant) have the whale-tenant problem exactly.',
  },
  {
    concept: 'Inference routing with KV-cache affinity',
    where:
      'Prefix-aware routers hash the prompt prefix (system prompt, conversation id) to a replica so the KV cache is reused. This is consistent hashing.',
    gotcha:
      'A shared system prompt is a celebrity key. Production routers balance cache-hit rate against load with a bound: the bounded-loads idea from the reading room.',
  },
  {
    concept: 'Mixture-of-Experts expert parallelism',
    where: 'Experts are partitions and the gating network is the placement function.',
    gotcha:
      'Token-routing skew is a hot partition; the “capacity factor” is the per-partition ceiling (overflow tokens get dropped or rerouted), and the auxiliary load-balancing loss is a learned form of salting.',
  },
  {
    concept: 'Embedding tables in recommenders',
    where:
      'Row-wise vs table-wise sharding of billion-row embedding tables (e.g. TorchRec) is the hash-vs-entity choice.',
    gotcha: 'Power-law ID popularity creates hot rows that are replicated or cached rather than split.',
  },
  {
    concept: 'Per-tenant LLM gateways',
    where: 'Quota and usage counters keyed by tenant.',
    gotcha:
      'They are hot keys for the largest customers; sharded counters with periodic rollup are the standard fix (and set up the rate-limiter discussion in M24).',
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
        <code>crc32(post_id) % 16</code> ties placement to the host count. Going 16 → 24 keeps only keys where{' '}
        <code>h mod 16 = h mod 24</code>, which is one third of them, so ~67% of 12+ TB moves at once while serving
        traffic, and “re-run the backfill” means every host is both sending and receiving. It also means you can never
        add a single host: every resize is a full reshuffle.
      </>
    ),
    fix: (
      <>
        Hash into a fixed number of logical shards chosen once (e.g. 4,096, or 480 like Notion for divisibility), and
        keep a versioned <code>logical → physical</code> map in config. Growth then moves whole logical shards (≈1/N’ of
        data), throttled per stream, and routers pick up the new map epoch.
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
        Spreading posts across shards balances <em>posts</em>, not <em>reactions</em>. A creator post with 50k
        reactions/s puts 50k row-lock-serialized updates/s on one row on one host. Postgres will queue on that row’s lock
        long before the host’s 20k writes/s budget, and the insert transaction holds the lock, so reaction inserts for
        that post stall too. No amount of resharding moves a single row.
      </>
    ),
    fix: (
      <>
        Write-salt the counter into k sub-rows (<code>post_id, bucket</code>) chosen by <code>hash(user_id) % k</code>{' '}
        and sum on read (k chosen per post once it crosses a hot threshold detected by sampled top-k), or append
        reactions and roll counts up asynchronously. Serve the read side of counts from cache (M03), since salting
        multiplies reads by k.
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
        Bigtable sorts rows lexicographically. A key starting with <code>yyyyMMddHH</code> sends every write in the
        current hour to the tablet holding the newest range. Tablet splitting chases the hot spot but can’t spread it,
        so ingest is capped at one node, and the “contiguous scan per hour” you optimised for is the exact cause.
      </>
    ),
    fix: (
      <>
        Lead with a well-distributed field (<code>post_id#yyyyMMddHH</code>, or a small hash-bucket prefix{' '}
        <code>bucket(0..63)#yyyyMMddHH#...</code>). Hourly jobs then scan 64 ranges in parallel: a cost you pay in the
        batch job, not in the ingest path.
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
        A global index is another partitioned table keyed by <code>creator_id</code>. Creators follow a power law, so
        the top creator’s index partition takes every reaction to every one of their posts: the hot partition you
        avoided in the base table comes back here. In managed stores (DynamoDB GSIs) a throttled index also
        back-pressures base-table writes. On top of that the index is asynchronous, and payouts read it at 00:00 UTC
        with no completeness check, so the last minutes of the month (exactly when the index lags most under load) are
        under-paid.
      </>
    ),
    fix: (
      <>
        Build creator totals as a separate aggregate keyed by <code>(creator_id, bucket)</code> with salting for top
        creators, and compute payouts from a closed period whose input watermark is confirmed past the cutoff (CDC
        position ≥ the month-end LSN on every shard), reconciled against base-table counts. The dashboard can stay
        approximate; money can’t.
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
        Throughput: usable per shard <code>12,000 × 0.6 = 7,200</code>/s; <code>150,000 / 7,200 = 20.8</code> →{' '}
        <strong>21</strong> shards. Throughput, not storage, sets the count: <code>max(12, 21) = 21</code>.
      </li>
      <li>
        Whale: <code>0.09 × 150,000 = 13,500</code>/s; <code>13,500 / 7,200 = 1.875</code> → <strong>2</strong>{' '}
        sub-partitions (key <code>merchant_id, hash(order_id) % 2</code>). Say what breaks: per-merchant transactions
        now span two shards, and “all orders for merchant X” is a 2-way gather.
      </li>
      <li>
        mod-N resize: kept ≈ <code>1/22</code>, moved ≈ <code>21/22 = 95.5%</code> of 12 TB ≈ <strong>11.5 TB</strong>,
        touching all 22 nodes.
      </li>
      <li>
        Fixed logical partitions (e.g. 1,024 → ~46 per node): moved ≈ <code>1/22 × 12 TB = 0.545 TB = 545 GB</code>;{' '}
        <code>545 / 0.2 GB/s = 2,727 s ≈</code> <strong>45 min</strong>, bounded by the one receiving node. Say what
        you’d trade: raise the throttle and the touched shards’ p99 rises (migration tax).
      </li>
      <li>
        Staff sanity check: 1,024 logical partitions ÷ 21 nodes leaves headroom to ~100 nodes before partitions get too
        coarse, and each logical partition is ≈12 GB at the 2-year mark, which is small enough to move in about a
        minute.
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
          'One key’s load is independent of shard count; the shard holding it is the ceiling (DynamoDB: ≈1,000 WCU per partition, split-for-heat can’t divide an item).',
        redFlag: '“Consistent hashing solves hot keys.”',
      },
      {
        criterion: 'Write path',
        midLevel: 'Bigger instance for that shard.',
        signal:
          'Salted counter: k sub-keys by hash(user_id) % k, k chosen per key from sampled top-k detection, async rollup; idempotent per (post, user) so salting doesn’t double-count.',
      },
      {
        criterion: 'Read path',
        midLevel: 'Salt reads too.',
        signal:
          'Salting multiplies reads by k; serve counts from cache / replicas (M03, B2), accept staleness of ~seconds for a like count.',
      },
      {
        criterion: 'Detection & ops',
        midLevel: '—',
        signal:
          'Continuous hot-key detection (sampled top-k / count-min sketch on the router), per-key mitigation, and alerts on max/mean shard load, not average.',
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
          'Local = scatter-gather to all N shards; p99 becomes the max over N shards (P(at least one slow shard) = 1 − 0.99^N ≈ 47% at N=64).',
      },
      {
        criterion: 'Global index cost',
        midLevel: '“Global is fast.”',
        signal:
          'Global = an extra partitioned write per order, asynchronous (stale reads), and keyed by merchant_id: the largest merchant is a hot index partition; in DynamoDB a throttled GSI throttles base writes.',
      },
      {
        criterion: 'Alternative',
        midLevel: '—',
        signal:
          'A CDC-fed materialized view keyed by (merchant_id, bucket, time) with salting for top merchants; or co-locate if merchant is the dominant access pattern.',
      },
      {
        criterion: 'Decision rule',
        midLevel: '—',
        signal:
          'Ties the choice to query ratio and merchant skew: global/view when the query is hot and selective; local when rare or when N is small.',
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
          'Cheaper levers first: bigger instance, read replicas for read load, declarative partitioning of the largest tables, archiving cold data. Shard on measured triggers: write throughput ceiling, VACUUM / transaction-ID wraparound risk, restore time vs RTO, per-table size (Notion’s caps: 500 GB/table, 10 TB/db).',
      },
      {
        criterion: 'How to shard',
        midLevel: 'Pick tenant_id.',
        signal:
          'Logical shards ≫ physical (Notion: 480 over 32) so later resharding moves shards, never re-hashes; tenant directory for placing whales on dedicated shards.',
      },
      {
        criterion: 'What you lose',
        midLevel: '—',
        signal:
          'Cross-tenant queries, global unique constraints and foreign keys, cross-shard transactions; analytics moves to a warehouse via CDC.',
      },
      {
        criterion: 'Build vs buy',
        midLevel: '—',
        signal: 'Citus/elastic clusters or Vitess vs app-level routing, with the cost of owning resharding tooling.',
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
