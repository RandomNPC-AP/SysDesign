import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §3 Cloud & open-source comparison: operating a KV fleet

export const criteria: TradeoffCriterion[] = [
  { key: 'membership', label: 'Membership & failure handling', description: 'Who detects failures and changes ownership' },
  { key: 'scaleOut', label: 'Scale-out mechanism' },
  { key: 'timeToCapacity', label: 'Time to new capacity', description: 'Indicative, from vendor docs' },
  { key: 'itemLimit', label: 'Max item / value' },
  { key: 'durableAck', label: 'Acked write survives node loss', kind: 'boolean' },
  { key: 'pricing', label: 'Pricing model / quirk' },
  {
    key: 'elasticity',
    label: 'Elasticity',
    kind: 'rating',
    description: '5 = add capacity in minutes, no data movement you manage',
  },
  {
    key: 'opsBurden',
    label: 'Ops burden',
    kind: 'rating',
    higherIsBetter: false,
    description: '1 = fully managed; 5 = you run membership, repair and upgrades',
  },
];

export const options: TradeoffOption[] = [
  {
    id: 'ddb',
    name: 'DynamoDB (on-demand)',
    provider: 'aws',
    category: 'Managed KV',
    values: {
      membership: 'Fully internal (per-partition replication groups)',
      scaleOut: 'Automatic partition splits; on-demand absorbs up to 2× previous peak instantly',
      timeToCapacity: 'Minutes; > 2× previous peak within 30 min can throttle (pre-warm with warm throughput)',
      itemLimit: '400 KB',
      durableAck: true,
      pricing:
        'Per request: ≈ $0.625 / M writes (1 KB), $0.125 / M strong reads (4 KB), us-east-1, after Nov 2024 cut',
      elasticity: 5,
      opsBurden: 1,
    },
    notes: (
      <>
        You don’t operate membership, bootstrap or repair at all, which is the whole build-vs-buy argument. On-demand
        tables absorb up to double their previous peak; a launch-day spike beyond that within 30 minutes can throttle
        unless you pre-warm (warm throughput). The November 2024 cut halved on-demand request prices, making on-demand
        cheaper than provisioned for many spiky workloads; steady high-QPS workloads still favour provisioned + reserved
        capacity. 400 KB items push large values to S3 with a pointer.
      </>
    ),
  },
  {
    id: 'keyspaces',
    name: 'Amazon Keyspaces (for Apache Cassandra)',
    provider: 'aws',
    category: 'Managed wide-column',
    values: {
      membership: 'Fully internal; no gossip, nodetool or repair exposed',
      scaleOut: 'Serverless, per-table capacity',
      timeToCapacity: 'Minutes',
      itemLimit: '1 MB row (metadata counts toward it)',
      durableAck: true,
      pricing: 'Per request or provisioned; CQL-compatible but not every Cassandra feature',
      elasticity: 5,
      opsBurden: 1,
    },
    notes: (
      <>
        CQL wire-compatible, so the Cassandra drivers work, but there is no gossip, no nodetool and no repair to run. The
        1 MB row limit counts column and clustering metadata, TTLs and timestamps. Check feature gaps (e.g. some CQL
        features) before a lift-and-shift.
      </>
    ),
  },
  {
    id: 'memorydb',
    name: 'MemoryDB / ElastiCache for Valkey',
    provider: 'aws',
    category: 'In-memory KV',
    values: {
      membership: 'Managed primary/replica per shard, automatic failover',
      scaleOut: 'Online resharding (slot migration)',
      timeToCapacity: 'Minutes to hours (slot migration under load)',
      itemLimit: '512 MB value (Redis/Valkey string)',
      durableAck: true,
      pricing:
        'Node-hours. MemoryDB: multi-AZ transaction log, single-digit ms writes. ElastiCache durability (Jun 2026): sync mode loses no acked writes; async mode can lose up to 10 s',
      elasticity: 3,
      opsBurden: 2,
    },
    notes: (
      <>
        MemoryDB writes to a multi-AZ transaction log before acknowledging, so write latency is single-digit ms while
        reads stay sub-ms. ElastiCache added durability in June 2026 with a sync mode (no acked-write loss) and an async
        mode (microsecond writes, up to 10 s loss); durability is node-based only. Online resharding moves slots; a
        multi-MB “big key” stalls migration (M01).
      </>
    ),
  },
  {
    id: 'cosmos',
    name: 'Cosmos DB (NoSQL API)',
    provider: 'azure',
    category: 'Managed KV / document',
    values: {
      membership: 'Fully internal',
      scaleOut: 'Automatic physical-partition splits',
      timeToCapacity: 'Minutes; raising RU/s past current partitions’ max can take hours (split)',
      itemLimit: '2 MB item',
      durableAck: true,
      pricing: 'RU/s (provisioned, autoscale, serverless); every op priced in RUs',
      elasticity: 4,
      opsBurden: 1,
    },
    notes: (
      <>
        Item cap is 2 MB. Raising provisioned RU/s beyond what the current physical partitions can serve triggers splits
        that can take hours, which is the managed-service version of “capacity arrives late”. Placement and
        RU-per-partition limits are in M01’s matrix; not repeated here.
      </>
    ),
  },
  {
    id: 'az-mi-cassandra',
    name: 'Azure Managed Instance for Apache Cassandra',
    provider: 'azure',
    category: 'Managed Cassandra',
    values: {
      membership:
        'Real Cassandra gossip + phi; service runs Reaper repair weekly; can join a hybrid ring with on-prem nodes',
      scaleOut: 'You add nodes; Cassandra bootstrap streams',
      timeToCapacity: 'Hours per node (bootstrap streaming)',
      itemLimit: 'Cassandra limits (practical: keep partitions ≪ 100 MB)',
      durableAck: true,
      pricing: 'VM SKU × node-hours; you still choose node count and density',
      elasticity: 2,
      opsBurden: 3,
    },
    notes: (
      <>
        Real Apache Cassandra, so gossip, phi, bootstrap and streaming behave exactly as in the simulator. The service
        automates Reaper repair (weekly) and patching, and can extend an existing on-prem ring (hybrid) because it speaks
        gossip. You still own node sizing and density decisions.
      </>
    ),
  },
  {
    id: 'az-managed-redis',
    name: 'Azure Managed Redis',
    provider: 'azure',
    category: 'In-memory KV',
    values: {
      membership: 'Managed',
      scaleOut: 'Scale up / out by SKU',
      timeToCapacity: 'Minutes to hours',
      itemLimit: '512 MB value',
      durableAck: false,
      pricing:
        'Per-SKU hourly. Azure Cache for Redis retires: Enterprise tiers Mar 2027, Basic/Standard/Premium Sep 30 2028',
      elasticity: 3,
      opsBurden: 2,
    },
    notes: (
      <>
        The successor to Azure Cache for Redis. New Enterprise-tier creation was blocked from April 2026 with retirement
        around March 31, 2027; Basic/Standard/Premium retire September 30, 2028. A build-vs-buy decision on Azure today
        should assume Managed Redis.
      </>
    ),
  },
  {
    id: 'bigtable',
    name: 'Bigtable',
    provider: 'gcp',
    category: 'Managed wide-column',
    values: {
      membership: 'Fully internal; nodes hold no data (Colossus), so a node is replaced without streaming',
      scaleOut: 'Add nodes or autoscale; tablets reassigned, not copied',
      timeToCapacity: 'Up to ~20 min under load before new nodes improve performance',
      itemLimit: 'Row: practical limit 100 MB (hard 256 MB)',
      durableAck: true,
      pricing: 'Node-hours + storage; a burst shorter than the rebalance gets no benefit',
      elasticity: 4,
      opsBurden: 1,
    },
    notes: (
      <>
        Compute and storage are separated: nodes serve tablets stored in Colossus, so adding or replacing a node moves no
        bytes, only tablet assignments. Even so, Google documents up to ~20 minutes under load before added nodes help,
        and warns that a short burst may be over before the rebalance finishes. A single hot row still lands on one node
        (M01).
      </>
    ),
  },
  {
    id: 'memorystore',
    name: 'Memorystore for Valkey',
    provider: 'gcp',
    category: 'In-memory KV',
    values: {
      membership: 'Managed',
      scaleOut: 'Change shard count (1–250 in cluster mode); cluster mode fixed at creation',
      timeToCapacity: 'Minutes; latency rises while keyspace rebalances',
      itemLimit: '512 MB value',
      durableAck: false,
      pricing: 'Node-hours by shard size',
      elasticity: 3,
      opsBurden: 2,
    },
    notes: (
      <>
        Cluster mode enabled supports 1–250 shards; cluster mode can’t be changed after creation. Scaling in fails if
        the smaller shard count can’t hold the data. Expect higher latency while the keyspace rebalances.
      </>
    ),
  },
  {
    id: 'cassandra',
    name: 'Apache Cassandra 4.x / 5.0',
    provider: 'oss',
    category: 'Dynamo-style wide-column',
    values: {
      membership:
        'Gossip (1 s rounds) + phi-accrual (phi_convict_threshold 8; 10–12 suggested on cloud VMs); eviction is an operator action',
      scaleOut:
        'nodetool bootstrap, one node at a time (consistent range movement); num_tokens 16 default since 4.0',
      timeToCapacity: 'Hours to days per node: TB ÷ stream throttle (default ≈ 24 MiB/s per node)',
      itemLimit: '2 GB cell theoretical; keep partitions ≪ 100 MB',
      durableAck: true,
      pricing: 'Hardware + people; cross-AZ replica traffic is billed',
      elasticity: 2,
      opsBurden: 5,
    },
    notes: (
      <>
        The reference implementation of this chapter. Gossip runs every second; the phi detector convicts at Φ = 8 by
        default (DataStax suggests 10–12 on EC2). <code>num_tokens</code> dropped from 256 to 16 in 4.0 with{' '}
        <code>allocate_tokens_for_local_replication_factor</code> for balance. Bootstraps are serialised by default (
        <code>cassandra.consistent.rangemovement</code>) because overlapping range movements can break consistency. 4.0
        zero-copy streaming sends whole SSTables when they fall entirely inside the transferred range, making streaming
        disk/network-bound (≈ 5× faster in the project’s benchmarks).
      </>
    ),
  },
  {
    id: 'scylla',
    name: 'ScyllaDB (tablets)',
    provider: 'oss',
    category: 'Dynamo-style wide-column',
    values: {
      membership: 'Raft-based topology changes instead of gossip-only',
      scaleOut: 'Tablets migrate per table; bootstrap and decommission can run in parallel',
      timeToCapacity: 'Vendor claim: doubling a 60-node cluster ≈ 6 h with tablets vs ≈ 120 h with vnodes',
      itemLimit: 'Same CQL limits as Cassandra',
      durableAck: true,
      pricing: 'Open-source / enterprise / cloud; vendor benchmarks: verify',
      elasticity: 4,
      opsBurden: 4,
    },
    notes: (
      <>
        Tablets replace static vnode ownership with small per-table units that migrate independently, so new nodes start
        serving after the first tablet arrives and bootstrap/decommission can overlap. Topology changes go through Raft
        rather than gossip alone. Speed figures are vendor benchmarks; treat them as directional.
      </>
    ),
  },
  {
    id: 'fdb',
    name: 'FoundationDB',
    provider: 'oss',
    category: 'Ordered transactional KV',
    values: {
      membership: 'Coordinators + cluster controller recruit roles; data distributor moves shards automatically',
      scaleOut: 'Add storage processes; data distribution rebalances in the background',
      timeToCapacity: 'Hours (background shard moves)',
      itemLimit: '100 KB value, 10 KB key, 10 MB / 5 s per transaction',
      durableAck: true,
      pricing: 'Hardware + people; strict-serializable transactions included',
      elasticity: 3,
      opsBurden: 4,
    },
    notes: (
      <>
        Not Dynamo-style: a strict-serializable ordered KV with an automatic data distributor. Its hard limits (100 KB
        values, 10 MB and 5 s per transaction) shape the data model; large values are chunked by the layer above.
      </>
    ),
  },
  {
    id: 'etcd',
    name: 'etcd',
    provider: 'oss',
    category: 'Coordination KV (not a data store)',
    values: {
      membership: 'Raft; static or runtime-reconfigured members',
      scaleOut: 'Not designed to scale out writes; every member holds everything',
      timeToCapacity: 'n/a',
      itemLimit: '1.5 MiB request; 2 GB default backend quota, ≈ 8 GB suggested max',
      durableAck: true,
      pricing: 'Hardware; it’s the wrong tool for application data',
      elasticity: 1,
      opsBurden: 3,
    },
    notes: (
      <>
        Included as the anti-pattern. Every member stores the full keyspace and every write goes through Raft; the
        default backend quota is 2 GB (≈ 8 GB suggested maximum). Use it for membership and config of your KV store,
        never as the store.
      </>
    ),
  },
];

export const matrixFootnote =
  'Limits and prices checked Dec 2026 against vendor docs and blogs; indicative, verify against current docs. Ratings are the author’s judgement.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Distributed KV-cache pools for LLM serving',
    text: 'Disaggregated serving systems (e.g. Mooncake-style prefill/decode split, LMCache-style offload) keep transformer KV-cache blocks in a cluster-wide DRAM/SSD store keyed by prefix hash. That store has this chapter’s problems exactly: membership of cache nodes, failure detection (a false “dead” verdict throws away gigabytes of reusable cache), and warm-up of a new node, which starts with a 0% hit rate.',
  },
  {
    concept: 'Feature-store online stores',
    text: 'The online tier of a feature store is a KV store (DynamoDB, Redis/Valkey, Bigtable, Cassandra) read on every inference request. Bootstrap streaming p99 tax shows up directly as model-serving tail latency; large embedding values collide with item limits (400 KB / 1 MB).',
  },
  {
    concept: 'Training-cluster failure detection',
    text: 'Collective-communication timeouts on a GPU job are a fixed-timeout failure detector. Too short and a transient NIC stall kills a multi-thousand-GPU job (an expensive false positive, like auto-evict); too long and a dead rank idles the whole job. Gray failures (slow GPU, flaky link) need Lifeguard-style health scoring rather than binary heartbeats.',
  },
  {
    concept: 'Vector database node rebalancing',
    text: 'Adding a query node to a sharded vector DB means streaming index segments (often GBs each) and rebuilding or loading the index before it serves: the same time-to-capacity vs donor-p99 trade-off, with index build time added.',
  },
  {
    concept: 'Agent and session memory',
    text: 'Conversation state and agent memory are KV workloads with spiky growth. Build vs buy usually lands on a managed KV plus object storage for large blobs; the per-item limit, not throughput, is often the first constraint.',
  },
];

// ===========================================================================
// §5 Flawed design doc: RFC-088 Kestrel

export const doc: DesignDoc = {
  title: 'RFC-088: Kestrel, an in-house key-value store for cart and session data',
  author: 'Marcus O. (Storage Infrastructure)',
  status: 'In review',
  date: '2026-11-18',
  reviewers: ['SRE', 'Platform Architecture', 'Finance'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Cart and session data lives in a vendor KV service ',
            'whose bill grew 4× this year. ',
            'Kestrel is a Dynamo-style store built on RocksDB ',
            'with RF = 3 across three AZs and QUORUM reads and writes. ',
            'Clients use a token-aware library ',
            'that routes each key to its replicas directly.',
          ],
        },
      ],
    },
    {
      heading: 'Membership and failure detection',
      blocks: [
        {
          type: 'p',
          content: [
            'Nodes discover each other through a gossip protocol ',
            'seeded from a static list of three hosts. ',
            {
              flawId: 'F1',
              text: 'Each node pings three random peers every second; a peer that misses two consecutive pings is declared dead by the observing node, which removes it from the ring and starts re-replicating its ranges immediately. ',
            },
            'Removed nodes rejoin automatically ',
            'once they respond again.',
          ],
        },
      ],
    },
    {
      heading: 'Capacity plan',
      blocks: [
        {
          type: 'p',
          content: [
            'Peak load is 400k ops/s ',
            'with 1 KB values. ',
            {
              flawId: 'F2',
              text: 'To minimise node count, each node stores 16 TB on local NVMe, and we add nodes when any disk reaches 85% full. ',
            },
            'This gives us nine nodes ',
            'on launch day.',
          ],
        },
      ],
    },
    {
      heading: 'Scaling out',
      blocks: [
        {
          type: 'p',
          content: [
            'Before Black Friday we expect to double capacity. ',
            {
              flawId: 'F3',
              text: 'All new nodes will be added at the same time, and bootstrap streaming runs unthrottled so new capacity comes online as fast as possible. ',
            },
            'Clients pick up the new ring ',
            'from gossip within seconds.',
          ],
        },
      ],
    },
    {
      heading: 'Anti-entropy',
      blocks: [
        {
          type: 'p',
          content: [
            'Replicas exchange Merkle trees per token range ',
            'to find and repair divergence. ',
            { flawId: 'F4', text: 'We use a tree depth of 10 to keep repair memory small on 16 TB nodes. ' },
            'Repairs are scheduled ',
            'by the existing cron service.',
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
            'Shadow writes from the vendor service for one month, ',
            'compare reads on 1% of traffic, ',
            'then migrate by key prefix. ',
            'Rollback is a client flag.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'F1',
    title: 'Fixed 2-second timeout that evicts and re-replicates on one observer’s verdict',
    severity: 'critical',
    category: 'Failure detection',
    comment: (
      <>
        Two missed 1 s pings is a 2 s fixed timeout, and a 3 s GC pause or a cross-AZ blip crosses it. Worse, the verdict
        comes from one observer and immediately changes ownership: every false positive streams a node’s data to new
        owners and back again when it “rejoins automatically”, so at 16 TB per node a single flapping node means tens of
        TB of churn. A paused <em>observer</em> will accuse every peer it pings. You’ve wired detection noise straight
        into data movement.
      </>
    ),
    fix: (
      <>
        Use an adaptive detector (phi-accrual over observed inter-arrival, or SWIM with indirect probes, suspicion state
        and Lifeguard-style local health). Let suspicion only change routing (coordinators skip the node; writes become
        hints per B2). Make ownership changes explicit: operator-initiated or after a long, multi-observer confirmation
        (tens of minutes), and replace a dead node in place rather than re-sharding around it.
      </>
    ),
  },
  {
    id: 'F2',
    title: '16 TB per node at 85%',
    severity: 'critical',
    category: 'Capacity planning',
    comment: (
      <>
        Density sets your recovery time. Rebuilding a 16 TB node at a realistic 100–200 MB/s aggregate takes roughly 1–2
        days, and every range it held runs at 2 of 3 copies with zero QUORUM slack for that whole window. At 85% full
        there is no room for compaction (size-tiered compaction can temporarily need as much free space as the data it
        merges) or for receiving streamed data, so the trigger fires exactly when you can least afford to add a node.
        Nine nodes also means losing one is 11% of capacity.
      </>
    ),
    fix: (
      <>
        Size by the replace window, not disk price: pick density so a node rebuilds within your RF−1 risk budget (e.g. ≤
        4 h → ~2–4 TB/node), target ≤ 50–60% disk fill, and trigger scale-out on projected days-to-threshold, including
        the bootstrap duration.
      </>
    ),
  },
  {
    id: 'F3',
    title: 'Concurrent, unthrottled bootstraps',
    severity: 'major',
    category: 'Bootstrap / streaming',
    comment: (
      <>
        Joining several nodes at once makes their range movements overlap; Cassandra refuses this by default because a
        key can briefly have the wrong replica set and QUORUM reads can miss acknowledged writes. Unthrottled streaming
        also runs on the donors, which are your already-busy production nodes during a pre-peak ramp, so client p99
        degrades exactly while you’re trying to add headroom. “Clients pick up the ring within seconds” ignores that a
        joining node doesn’t serve reads until its streams finish.
      </>
    ),
    fix: (
      <>
        Join one node at a time (or use a system with tablet-level, Raft-coordinated movement), throttle per-donor
        streaming against a p99 SLO, start weeks before the peak, and track “capacity online” from stream completion,
        not from node launch.
      </>
    ),
  },
  {
    id: 'F4',
    title: 'Merkle depth 10 over 16 TB (overstreaming)',
    severity: 'major',
    category: 'Anti-entropy',
    comment: (
      <>
        Depth 10 is 1,024 leaves. Over roughly 5 TB of primary ranges per node that’s ≈ 5 GB per leaf, so one divergent
        1 KB row causes a 5 GB stream, and a few thousand scattered mismatches stream nearly the whole range. Repair
        becomes the largest network consumer in the cluster and competes with bootstrap streaming. You saved megabytes
        of tree memory and pay terabytes of transfer.
      </>
    ),
    fix: (
      <>
        Size leaves, not depth: choose depth so a leaf covers tens of MB or less (depth 15–20, or split repair into
        sub-ranges each with its own tree), use incremental repair so already-repaired SSTables are skipped, and monitor
        bytes streamed per repair as a first-class metric.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-02-distributed-kv-store-build-vs-buy',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size a self-hosted KV fleet and price it against DynamoDB',
  prompt: 'Size the fleet, its replace window, and compare a month of DynamoDB on-demand with a month of self-hosting.',
  givens: [
    '40 TB of logical data, RF = 3.',
    'Each node has 7.5 TB of NVMe; keep disks ≤ 50% full for compaction and streaming headroom.',
    'Peak 600,000 client ops/s; QUORUM means each op touches 2 replicas. One node sustains 60,000 replica-ops/s at target utilisation.',
    'A replacement node rebuilds at 400 MB/s aggregate.',
    'Average load 300,000 ops/s, 20% writes, 80% strongly consistent reads, items ≤ 1 KB. Month = 30 days.',
    'DynamoDB on-demand (indicative, us-east-1): $0.625 per million write units, $0.125 per million read units, storage $0.25/GB-month (billed once, replicas included).',
    'Self-hosted: $2,000 per node-month all-in (instance + EBS/backup), 2 engineers at $20,000/month each for on-call and operations. Cross-AZ traffic $0.02/GB (both directions); each write sends 2 cross-AZ replica copies.',
    'Decimal units (1 TB = 1,000 GB = 1e6 MB).',
  ],
  inputs: [
    {
      id: 'storageNodes',
      label: 'Nodes needed for storage',
      unit: 'nodes',
      answer: 32,
      tolerance: 1.2,
      hint: '40 × 3 TB / (7.5 TB × 0.5)',
    },
    {
      id: 'throughputNodes',
      label: 'Nodes needed for peak throughput',
      unit: 'nodes',
      answer: 20,
      tolerance: 1.2,
      hint: '600k × 2 / 60k',
    },
    {
      id: 'replaceHours',
      label: 'Hours to rebuild one node at the chosen size',
      unit: 'h',
      answer: 2.6,
      tolerance: 1.5,
      hint: '120 TB / 32 nodes = 3.75 TB at 400 MB/s',
    },
    {
      id: 'dynamoMonthly',
      label: 'DynamoDB on-demand monthly cost',
      unit: '$',
      answer: 184_960,
      tolerance: 1.5,
      hint: 'Write units + read units per month + storage',
    },
    {
      id: 'selfMonthly',
      label: 'Self-hosted monthly cost',
      unit: '$',
      answer: 110_220,
      tolerance: 1.5,
      hint: 'Nodes + people + cross-AZ replication',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Storage: <code>40 TB × 3 = 120 TB</code> replicated; usable per node <code>7.5 × 0.5 = 3.75 TB</code>;{' '}
        <code>120 / 3.75 = 32</code> nodes.
      </li>
      <li>
        Throughput: <code>600,000 × 2 = 1.2M</code> replica-ops/s; <code>1.2M / 60,000 = 20</code> nodes. Storage sets
        the count: <code>max(32, 20) = 32</code>. (Say it: this is a storage-bound fleet, so denser nodes are tempting,
        and they lengthen step 3.)
      </li>
      <li>
        Replace window: <code>120 TB / 32 = 3.75 TB</code> per node; <code>3,750,000 MB / 400 MB/s = 9,375 s ≈ 2.6 h</code>{' '}
        at RF−1.
      </li>
      <li>
        DynamoDB: month = <code>2,592,000 s</code>. Writes: <code>60,000/s × 2.592e6 = 155,520 M</code> × $0.625 ={' '}
        <strong>$97,200</strong>. Reads: <code>240,000/s × 2.592e6 = 622,080 M</code> × $0.125 ={' '}
        <strong>$77,760</strong>. Storage: <code>40,000 GB × $0.25 = $10,000</code>. Total ≈{' '}
        <strong>$184,960/month</strong>.
      </li>
      <li>
        Self-hosted: nodes <code>32 × $2,000 = $64,000</code>; people <code>$40,000</code>; cross-AZ:{' '}
        <code>60,000 writes/s × 1 KB × 2 copies = 120 MB/s</code> →{' '}
        <code>120 × 2.592e6 / 1,000 = 311,040 GB × $0.02 ≈ $6,220</code>. Total ≈ <strong>$110,220/month</strong>.
      </li>
      <li>
        Staff sanity check: self-hosting looks ≈ 40% cheaper, but (a) eventually consistent reads halve the DynamoDB read
        line, (b) provisioned capacity with reserved pricing for this steady load can cut the request lines
        substantially, (c) the people line is a floor, not an estimate, since an on-call rotation needs more than two
        engineers, and (d) you also inherit upgrades, repair, capacity lead time and incident risk. At this scale it’s
        close to a wash; build only for a requirement the managed service can’t meet (latency, item size, cost at 10×
        scale, data residency), and keep a KV abstraction layer so you can switch later.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-02-distributed-kv-store-failure-detector',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Why not mark a node dead after 5 seconds?',
    prompt:
      '“Why not just mark a node dead after 5 seconds without a heartbeat? And what should the cluster do once it decides a node is dead?”',
    rubric: [
      {
        criterion: 'Detector design',
        midLevel: '“5 s is fine, maybe 10 s.”',
        signal:
          'A fixed timeout can’t fit both same-rack and cross-AZ links or GC pauses. Phi-accrual adapts to each link’s observed inter-arrival; SWIM adds indirect probes and a suspicion state before declaring failure.',
        redFlag: '“Lower the timeout to 1 s so failover is faster.”',
      },
      {
        criterion: 'Observer health',
        midLevel: '—',
        signal:
          'A paused or overloaded observer sees everyone as late. Lifeguard-style local health (or a local-pause guard) scales the observer’s own timeouts; >50× fewer false positives in HashiCorp’s results.',
      },
      {
        criterion: 'Action on suspicion',
        midLevel: '“Re-replicate its data to other nodes.”',
        signal:
          'Two tiers: suspicion changes routing only (hints, B2); ownership change is explicit, slow, and multi-observer. Replace a dead node in place rather than re-sharding.',
      },
      {
        criterion: 'Quantified trade-off',
        midLevel: '—',
        signal:
          'Detection time = threshold time + gossip dissemination (≈ log₁₊f N + ln N / f rounds). Cost of a false positive (TB streamed, p99) vs cost of slow detection (requests to a dead node, mostly masked by QUORUM).',
      },
    ],
    modelAnswer:
      'A fixed timeout treats a GC pause, a cross-AZ blip and a crash the same way. I’d use phi-accrual per peer (Cassandra’s default threshold of 8 means roughly 18 s of silence at 1 s gossip) or SWIM with indirect probes and suspicion, plus local-health awareness so a sick observer can’t accuse everyone. Detection only affects routing: coordinators skip the suspected node and hint its writes, and QUORUM masks one slow replica. Removing a node from ownership is a separate, deliberate operation, because each eviction streams terabytes and a false one doubles that when the node returns. I’d tune Φ by looking at both sides: time-to-detect including gossip rounds, and false convictions per day from observed pause distributions.',
  },
  {
    id: 'mastery-02-distributed-kv-store-scale-before-peak',
    kind: 'defend',
    difficulty: 'core',
    title: 'Black Friday in 3 days: add 50% capacity',
    prompt:
      'Your 12-node Cassandra-style cluster is at 70% CPU with 3 TB per node. Black Friday is in 3 days and you need 50% more capacity. Walk through the plan.',
    rubric: [
      {
        criterion: 'Time math',
        midLevel: '“Add 6 nodes, it rebalances.”',
        signal:
          'Each join moves ≈ 36 TB / 13 ≈ 2.8 TB; at 8 donors × 25 MB/s ≈ 4 h, and joins are serialised: 6 nodes ≈ 24 h before any throttle increase. It fits in 3 days only if started now.',
      },
      {
        criterion: 'Donor impact',
        midLevel: '—',
        signal:
          'Streaming runs on donors already at 70% CPU; raising the throttle trades join time for p99. Join off-peak, watch p99 per donor, use zero-copy streaming where SSTables allow.',
      },
      {
        criterion: 'Alternatives',
        midLevel: '—',
        signal:
          'Vertical scale (bigger instances, replace-in-place), add a cache tier for read-heavy keys (M03), shed non-critical traffic; on managed services: pre-warm (DynamoDB warm throughput) or add Bigtable nodes a day early because rebalancing still takes ~20 min.',
      },
      {
        criterion: 'Risk',
        midLevel: '—',
        signal:
          'Concurrent bootstraps are refused for consistency; disk headroom on joiners and donors; capacity counts as online only after streams finish.',
      },
    ],
  },
  {
    id: 'mastery-02-distributed-kv-store-build-vs-buy-defend',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Build a Dynamo-style store for a 2M ops/s session service?',
    prompt:
      'The team proposes building a Dynamo-style KV store for a 2M ops/s session service with 1–20 KB values instead of using DynamoDB or Redis/Valkey. Defend your recommendation.',
    rubric: [
      {
        criterion: 'Cost with numbers',
        midLevel: '“Building is cheaper, no vendor margin.”',
        signal:
          'Request + storage cost vs node-months, cross-AZ replication traffic and on-call headcount; on-demand vs provisioned + reserved; shows where the curves cross.',
        redFlag: '“We need full control” with no requirement attached.',
      },
      {
        criterion: 'What you own forever',
        midLevel: '—',
        signal:
          'Membership, failure detection, bootstrap and replace runbooks, repair, upgrades, capacity lead time, incident response; Kestrel’s RFC flaws are exactly these.',
      },
      {
        criterion: 'Fit',
        midLevel: '—',
        signal:
          'Session data is ephemeral and latency-sensitive: an in-memory KV with durability options (MemoryDB / ElastiCache durable mode / Managed Redis) may fit better than either; 400 KB / 1 MB item limits vs value sizes.',
      },
      {
        criterion: 'Keep the option',
        midLevel: '—',
        signal:
          'A KV abstraction layer (Netflix KV DAL: namespaces mapped to backing stores, chunking large values) lets you start managed and move backends without rewriting callers.',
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
    title: 'The φ Accrual Failure Detector',
    source: 'Hayashibara, Défago, Yared, Katayama · SRDS 2004 (JAIST tech report IS-RR-2004-010)',
    url: 'https://dspace.jaist.ac.jp/dspace/handle/10119/4784',
    takeaway:
      'Instead of a binary alive/dead verdict from a fixed timeout, the detector outputs a continuous suspicion level φ computed from the observed distribution of heartbeat arrivals, and each application picks its own threshold. That separation is why Cassandra and Akka can tune detection speed against false positives per deployment instead of hard-coding a timeout.',
  },
  {
    title: 'SWIM: Scalable Weakly-consistent Infection-style Process Group Membership Protocol',
    source: 'Das, Gupta, Motivala · DSN 2002',
    url: 'https://research.google/pubs/swim-scalable-weakly-consistent-infection-style-process-group-membership-protocol',
    extra: { label: 'PDF', url: 'https://courses.grainger.illinois.edu/cs425/fa2022/dsn02-SWIM.pdf' },
    takeaway:
      'SWIM separates failure detection (randomised direct and indirect probes) from dissemination (membership updates piggybacked on probe traffic), so per-member load and expected detection time stay constant as the group grows. Its suspicion sub-protocol, which lets a suspected member refute before being declared failed, is the basis for HashiCorp memberlist (Consul, Nomad) and similar libraries.',
  },
  {
    title: 'Making Gossip More Robust with Lifeguard',
    source: 'HashiCorp; paper: Dadgar, Phillips, Currey, “Lifeguard: Local Health Awareness for More Accurate Failure Detection” (2017)',
    url: 'https://www.hashicorp.com/blog/making-gossip-more-robust-with-lifeguard',
    extra: { label: 'Paper (arXiv 1707.00788)', url: 'https://arxiv.org/abs/1707.00788' },
    takeaway:
      'In production SWIM, slow message processing on an overloaded or paused observer caused healthy members to be marked failed. Letting each node score its own local health and stretch its timeouts and suspicion windows accordingly cut false positives by more than 50× without slowing detection of real failures.',
  },
  {
    title: 'Hardware-bound Zero Copy Streaming in Apache Cassandra 4.0',
    source: 'Apache Cassandra blog, 2018',
    url: 'https://cassandra.apache.org/_/blog/Hardware-bound-Zero-Copy-Streaming-in-Apache-Cassandra-4.html',
    takeaway:
      'Bootstrap and repair streaming used to deserialise and re-serialise every partition, which made it CPU- and GC-bound on both ends. Streaming entire SSTables that fall inside the transferred range with zero-copy transfer makes streaming disk/network-bound (≈ 5× faster in the follow-up benchmark post), which directly shortens time-to-join and replace windows.',
  },
  {
    title: 'Introducing Netflix’s Key-Value Data Abstraction Layer',
    source: 'Netflix Technology Blog, 2024',
    url: 'https://netflixtechblog.com/introducing-netflixs-key-value-data-abstraction-layer-1ea8a0a11b30',
    takeaway:
      'Netflix put a single KV API (a two-level map: hashed record id → sorted map of byte keys and values) in front of multiple backing stores such as Cassandra and EVCache, configured per namespace, with support for large values. This worked because hundreds of teams stopped coding against storage-engine specifics, so the platform team could change backends, add caching and enforce good practices without application rewrites: the build-vs-buy decision becomes reversible.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Introducing Quicksilver: Configuration Distribution at Internet Scale',
    source: 'Cloudflare, 2020',
    url: 'https://blog.cloudflare.com/introducing-quicksilver-configuration-distribution-at-internet-scale/',
    takeaway:
      'Replacing Kyoto Tycoon, which they had run with fsync disabled under heavy writes, with an LMDB-based replicated KV; a build decision driven by write durability and fan-out to thousands of machines.',
  },
  {
    title: 'Why ScyllaDB is moving to a new replication algorithm: Tablets',
    source: 'ScyllaDB, 2023',
    url: 'https://www.scylladb.com/2023/07/10/why-scylladb-is-moving-to-a-new-replication-algorithm-tablets',
    takeaway: 'Vendor post on why static vnode ownership makes scaling serial.',
  },
  {
    title: 'Bigtable: scaling',
    source: 'Google Cloud docs',
    url: 'https://docs.cloud.google.com/bigtable/docs/scaling',
    takeaway: 'The “up to 20 minutes under load” rebalance note.',
  },
];
