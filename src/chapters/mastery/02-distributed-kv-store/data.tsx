import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';
import { HintTerm } from './Simulator';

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
        You never operate membership, bootstrap streaming, or anti-entropy repair at all—which is the core build-vs-buy
        argument. On-demand tables absorb up to double their previous peak immediately, because AWS keeps pre-split
        headroom behind the scenes; a launch-day spike beyond 2× within 30 minutes can still throttle unless you set
        warm throughput ahead of time. The November 2024 cut halved on-demand request prices, making on-demand cheaper
        than provisioned for many spiky workloads, while steady high-QPS traffic still favours provisioned + reserved
        capacity. The 400 KB item ceiling means large payloads belong in S3 with a pointer stored in DynamoDB.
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
        Wire-compatible with CQL so existing Cassandra client drivers keep working, while AWS hides gossip,{' '}
        <code>nodetool</code>, and manual anti-entropy repair completely. Watch the 1 MB row cap—it includes column
        names, clustering keys, TTLs, and timestamps, not just raw value bytes. Audit unsupported CQL features (such as
        materialized views or certain UDFs) before assuming a drop-in lift-and-shift.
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
        MemoryDB appends every write to a separate multi-AZ transaction log before acknowledging, which guarantees no
        acked write is lost on node failure (trading microsecond writes for single-digit ms writes while reads remain
        sub-ms). ElastiCache added durability in June 2026 with a sync mode (zero acked-write loss) and an async mode
        (microsecond writes, up to 10 s loss window); durability is node-based only. Scaling out migrates hash slots
        online, so a single multi-MB “big key” blocks the single-threaded engine and stalls migration (M01).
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
        Item ceiling is 2 MB. Even though Cosmos DB manages membership internally, raising provisioned RU/s beyond what
        existing physical partitions can serve forces background partition splits that can take hours—the managed-cloud
        version of “capacity arrives late” if you wait until traffic spikes. Placement and per-partition RU ceilings are
        in M01’s matrix and not repeated here.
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
        Runs genuine Apache Cassandra under the hood, so gossip rounds,{' '}
        <HintTerm
          term="phi-accrual"
          hint="Adaptive failure detector scoring heartbeat silence from observed peer jitter (Cassandra defaults to Φ = 8)."
        />{' '}
        convictions, and donor bootstrap streaming behave exactly like the simulator. Azure automates OS patching and
        weekly Reaper{' '}
        <HintTerm
          term="anti-entropy"
          hint="Background Merkle-tree comparison and repair across replicas to reconcile silent divergence."
        />{' '}
        repairs—and because it speaks native gossip, it can join an existing on-prem ring for hybrid migrations. You
        still own node sizing, disk-fill headroom, and scaling lead times.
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
        The replacement for Azure Cache for Redis. New Enterprise-tier creation was blocked from April 2026 with
        retirement around March 31, 2027; Basic/Standard/Premium retire September 30, 2028. Any new Azure build-vs-buy
        comparison should price Managed Redis, and account for its in-memory durability profile if acked writes cannot
        be lost.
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
        Compute and storage are decoupled: serving nodes hold no durable data on local disk because SSTables live in
        Google’s distributed filesystem (Colossus). Adding or replacing a node only reassigns tablet ownership pointers
        rather than streaming terabytes—eliminating the donor p99 streaming tax. Even without byte copies, Google
        documents up to ~20 minutes under heavy load before newly added nodes move tablets and lower latency, so short
        bursts finish before autoscaling helps. A single hot row still pins one server (M01).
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
        Cluster mode supports 1–250 shards, but you cannot toggle cluster mode on or off after creation—so plan shard
        topology up front. Scaling down fails if the remaining shards lack RAM for the current dataset, and client tail
        latency rises while slots migrate across shards.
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
        The reference architecture for this chapter. Gossip ticks every second and the phi-accrual detector convicts at
        Φ = 8 by default (~18.4 s of silence; DataStax recommends 10–12 on noisy cloud VMs to avoid false positives).
        Since 4.0, <code>num_tokens</code> dropped from 256 to 16 alongside{' '}
        <code>allocate_tokens_for_local_replication_factor</code> so rings stay balanced without shrinking rebuild
        overlap safety too far. Bootstraps run one host at a time by default (<code>cassandra.consistent.rangemovement</code>)
        because concurrent joins can shift overlapping ranges and break QUORUM consistency. Cassandra 4.0’s zero-copy
        streaming sends whole SSTables directly off disk when a file falls completely inside the transferred token
        range, avoiding row deserialization and running ~5× faster in project benchmarks.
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
        Tablets replace static vnode token ownership with small, per-table data slices that migrate independently under
        a Raft-coordinated control plane instead of gossip-only ring changes. That lets a joining node start serving
        traffic as soon as its first tablet arrives and allows parallel joins/decommissions without range-consistency
        conflicts. Treat the 6 h vs. 120 h speed figures as directional vendor benchmarks and verify on your own workload.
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
        Not a Dynamo-style gossip ring: FoundationDB is a strict-serializable ordered KV store with a dedicated cluster
        controller and background data distributor that splits and moves shards automatically. Its strict engine limits
        (100 KB max value, 10 MB and 5 s max per transaction) force higher-level layers to chunk large blobs and break
        up long scans.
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
        Included deliberately as an anti-pattern. Every etcd voter replicates the entire dataset and runs every write
        through a single Raft group, so adding nodes actually slows writes down rather than scaling throughput; default
        storage quota is 2 GB (~8 GB practical max). Use etcd for small control-plane metadata (like Kubernetes state or
        service config), never as an application KV store.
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
    text: 'Disaggregated serving systems (e.g. Mooncake-style prefill/decode split, LMCache-style offload) pool transformer attention KV-cache blocks across cluster DRAM/SSD keyed by prompt prefix hash. That pool hits M02’s exact control-plane traps: tracking cache-node membership, avoiding false failure verdicts (evicting a live node throws away gigabytes of hot prefix cache and forces expensive prefill recompute), and warming up new nodes that join at a 0% hit rate.',
  },
  {
    concept: 'Feature-store online stores',
    text: 'The online tier of an ML feature store is a low-latency KV store (DynamoDB, Redis/Valkey, Bigtable, Cassandra) queried on every inference request. When a storage donor pays a streaming tax during node bootstrap or replacement, that p99 spike shows up straight inside model-serving latency—and large dense embedding vectors frequently collide with per-item ceilings (400 KB / 1 MB).',
  },
  {
    concept: 'Training-cluster failure detection',
    text: 'Collective-communication timeouts (like NCCL watchdog timers) on a multi-node GPU training job act as a brittle fixed-timeout failure detector. Set them too tight and a transient network stall aborts a 1,000-GPU run (a massive false positive, just like auto-evict); set them too loose and one dead rank idles millions of dollars of GPUs. Detecting gray failures (a throttled GPU or flaky NIC) needs Lifeguard-style local health scoring instead of binary heartbeats.',
  },
  {
    concept: 'Vector database node rebalancing',
    text: 'Adding a query node to a sharded vector DB requires streaming multi-gigabyte HNSW/IVF index segments off production donors and loading or rebuilding graphs before the node can serve—replaying the exact time-to-capacity vs. donor-p99 trade-off, with heavy index-build CPU piled on top.',
  },
  {
    concept: 'Agent and session memory',
    text: 'Multi-turn conversation history and agent scratchpads are classic spiky KV workloads. Build-vs-buy almost always favours a managed KV store paired with object storage (S3/GCS) for large artifacts—because per-item size limits (400 KB–2 MB), not raw QPS, are usually the first wall you hit.',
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
        Two missed 1 s pings is a rigid 2 s timeout—any 3 s JVM/runtime pause or cross-AZ network blip trips it. Worse,
        a single observer’s verdict immediately changes ring ownership: every false alarm kicks off streaming a host’s
        entire dataset to new owners, and when the node responds seconds later it “rejoins automatically” and streams
        everything back. At 16 TB per node, one flapping host triggers tens of terabytes of nonstop churn. Worse still,
        a paused <em>observer</em> wakes up thinking every peer is late and accuses every host it pings. You have wired
        heartbeat jitter straight into terabyte-scale data movement.
      </>
    ),
    fix: (
      <>
        Replace the fixed timeout with an adaptive detector (<HintTerm term="phi-accrual" hint="Scores silence using each peer’s observed heartbeat arrival distribution: T = Φ · I · ln 10." />{' '}
        over observed inter-arrival times, or SWIM with indirect probes, a suspicion state, and Lifeguard-style local
        health). Decouple routing from ownership: suspicion should only tell coordinators to skip the peer and buffer
        hints (B2), while QUORUM masks the missing copy. Make ring eviction explicit—operator-triggered or gated on a
        long, multi-observer confirmation (tens of minutes)—and replace dead hosts in place rather than auto-resharding
        around them.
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
        Per-node density directly dictates how long you stay exposed after a hardware failure. Rebuilding a 16 TB node
        at a realistic 100–200 MB/s aggregate takes ~1–2 days, leaving every token range it held at 2 of 3 copies (zero
        QUORUM slack) for that entire window—if one overlapping peer fails meanwhile, affected keys become unavailable.
        Running local NVMe to 85% full also starves the storage engine: compaction needs temporary scratch space (up to
        the size of the SSTables being merged) and incoming streams need free disk, so the scale-out trigger fires only
        when disks are already too full to safely rebalance. Finally, with only 9 nodes, losing a single host wipes out
        11% of cluster throughput.
      </>
    ),
    fix: (
      <>
        Size density backwards from your target replace window, not SSD sticker price: cap data per host so a rebuild
        finishes inside your RF−1 risk budget (e.g., ≤ 4 h → ~2–4 TB/node), keep disks ≤ 50–60% full for compaction and
        streaming headroom, and trigger scale-out on projected days-to-threshold including full bootstrap time.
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
        Bootstrapping multiple nodes simultaneously shifts overlapping token ranges at the same time; Cassandra blocks
        this by default (<code>consistent.rangemovement</code>) because a key’s replica set can briefly diverge so
        QUORUM reads miss recently acknowledged writes. Running streams unthrottled also saturates disk and CPU on the
        donor nodes—which are your live production hosts ramping into Black Friday—causing client p99 latency to spike
        precisely when you are trying to add headroom. Finally, “clients pick up the ring within seconds” confuses
        gossip visibility with readiness: a joining node cannot serve reads until its multi-hour data streams finish.
      </>
    ),
    fix: (
      <>
        Add nodes serially one at a time (or adopt a Raft-coordinated tablet engine like ScyllaDB tablets that safely
        parallelizes moves), cap per-donor stream throughput against a client p99 SLO, start scaling weeks before Black
        Friday, and measure “new capacity online” from stream completion rather than instance boot.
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
        A binary <HintTerm term="Merkle tree" hint="Hash tree per token range; mismatches trigger streaming the entire leaf’s key range." />{' '}
        of depth 10 has only 2¹⁰ = 1,024 leaves. Spread across ~5.3 TB of primary ranges on a 16 TB node, every single
        leaf covers ~5 GB of keys. That means one divergent 1 KB row forces the replicas to stream a full 5 GB leaf
        (5,000,000× amplification!), and a few thousand scattered mismatches end up re-streaming nearly the entire disk.
        Repair becomes the heaviest network consumer in the cluster and fights bootstrap streams and live traffic—saving
        a few megabytes of RAM at the cost of terabytes of network transfer.
      </>
    ),
    fix: (
      <>
        Size trees by target leaf bytes, not a fixed depth: pick depth 15–20 (or split repair into smaller sub-ranges,
        each with its own tree) so each leaf covers tens of MB or less. Enable incremental repair so already-synced
        SSTables are skipped, and alert on bytes streamed per repair run as a first-class metric.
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
        <strong>Storage ceiling:</strong> <code>40 TB × 3 = 120 TB</code> total replicated bytes. Keeping 7.5 TB disks
        ≤ 50% full leaves <code>3.75 TB</code> usable per node (reserving half for compaction merges and incoming
        streams), so storage requires <code>120 / 3.75 = 32</code> nodes.
      </li>
      <li>
        <strong>Throughput ceiling:</strong> QUORUM touches 2 replicas per op → <code>600,000 × 2 = 1.2M</code>{' '}
        replica-ops/s at peak. Dividing by <code>60,000</code> safe replica-ops/s per host gives <code>20</code> nodes.
        Storage dominates: <code>max(32, 20) = 32</code> nodes. (Call this out explicitly: a storage-bound fleet tempts
        teams to pack denser disks, which directly stretches the replace window in step 3.)
      </li>
      <li>
        <strong>Replace window:</strong> Each of the 32 nodes holds <code>120 TB / 32 = 3.75 TB</code>. Streaming{' '}
        <code>3,750,000 MB</code> at <code>400 MB/s</code> takes <code>9,375 s ≈ 2.6 h</code>—the window during which
        the dead host’s ranges run at RF−1 (2 of 3 copies, zero QUORUM slack).
      </li>
      <li>
        <strong>DynamoDB on-demand:</strong> 30 days = <code>2,592,000 s</code>. Writes (20% of 300k/s):{' '}
        <code>60,000/s × 2.592e6 = 155,520 M</code> × $0.625 = <strong>$97,200</strong>. Strong reads (80% of 300k/s):{' '}
        <code>240,000/s × 2.592e6 = 622,080 M</code> × $0.125 = <strong>$77,760</strong>. Storage (logical, replicas
        included): <code>40,000 GB × $0.25 = $10,000</code>. Total ≈ <strong>$184,960/month</strong>.
      </li>
      <li>
        <strong>Self-hosted:</strong> Instances <code>32 × $2,000 = $64,000</code>; engineers <code>$40,000</code>;
        cross-AZ replication: <code>60,000 writes/s × 1 KB × 2 remote copies = 120 MB/s</code> →{' '}
        <code>120 × 2.592e6 / 1,000 = 311,040 GB × $0.02 ≈ $6,220</code>. Total ≈ <strong>$110,220/month</strong>.
      </li>
      <li>
        <strong>Staff sanity check:</strong> Self-hosting looks ~40% cheaper on paper, but (a) switching reads that
        tolerate eventual consistency halves DynamoDB’s $77.8k read line, (b) provisioned + reserved capacity for steady
        traffic cuts DynamoDB’s request spend sharply, (c) 2 engineers is a bare floor (a sustainable 24/7 on-call
        rotation takes 4–6 people), and (d) self-hosting inherits upgrades, repair tuning, multi-day scaling lead times,
        and pager risk. At this scale it is roughly a wash: build/self-host only for a hard requirement managed stores
        can’t meet (sub-ms p99, item limits, 10× scale unit economics, data residency), and wrap the store in a KV
        abstraction layer so you stay free to move later.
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
          'A single fixed timeout cannot fit both low-jitter same-rack links, noisier cross-AZ links, and stop-the-world GC pauses. Phi-accrual adapts to each peer’s observed inter-arrival distribution (outputting a continuous score Φ instead of binary dead/alive); SWIM adds randomized indirect probes and a suspicion window so a slow node can refute before eviction.',
        redFlag: '“Lower the timeout to 1 s so failover is faster.”',
      },
      {
        criterion: 'Observer health',
        midLevel: '—',
        signal:
          'A paused or overloaded observer wakes up seeing every healthy peer as late. Adding Lifeguard-style local-health awareness (stretching timeouts when the observer itself is behind) or a local-pause guard prevents one sick node from accusing the ring (>50× fewer false positives in HashiCorp’s Lifeguard results).',
      },
      {
        criterion: 'Action on suspicion',
        midLevel: '“Re-replicate its data to other nodes.”',
        signal:
          'Separate cheap routing from expensive data movement: suspicion only tells coordinators to skip the peer and buffer hints (B2), while QUORUM masks one missing replica. Ownership eviction must be explicit, slow, and multi-observer—and dead hosts should be replaced in place rather than auto-resharded.',
      },
      {
        criterion: 'Quantified trade-off',
        midLevel: '—',
        signal:
          'End-to-end detection time = Φ silence threshold + gossip dissemination (≈ log₁₊f N + ln N / f rounds). Balance false-positive cost (TB streamed + donor p99 spikes if evicted) against slow-detection cost (extra latency on requests hitting a dead peer, mostly masked by QUORUM).',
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
          'Work out the byte transfer: adding node 13 streams ≈ 36 TB / 13 ≈ 2.8 TB. With ~8–12 donors at 25 MB/s (~200–300 MB/s), each join takes ~3–4 hours—and because joins must serialize one at a time, 6 new nodes take ~18–24 hours before any throttle tuning. It fits inside 3 days only if you start immediately.',
      },
      {
        criterion: 'Donor impact',
        midLevel: '—',
        signal:
          'Streaming consumes disk and CPU on donors already running at 70% CPU, so cranking the throttle trades faster join time for elevated client p99. Schedule joins during off-peak troughs, watch per-donor p99 as the stop-signal, and enable zero-copy SSTable streaming if the engine supports it.',
      },
      {
        criterion: 'Alternatives',
        midLevel: '—',
        signal:
          'Consider faster levers if the window is tight: vertical scaling (rolling in-place upgrades to larger instances), fronting read-heavy hot keys with a cache tier (M03), or shedding non-critical traffic. Note the managed contrast too: pre-warm DynamoDB warm throughput or scale Bigtable a day ahead (rebalancing still takes ~20 min under load).',
      },
      {
        criterion: 'Risk',
        midLevel: '—',
        signal:
          'Do not run concurrent bootstraps (overlapping range moves break consistency); verify disk headroom on both donors and joiners; and never count a new node as “live capacity” until its bootstrap streams finish and it switches to NORMAL.',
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
          'Price both options end-to-end: managed request + storage cost (comparing on-demand vs. provisioned + reserved capacity at steady 2M ops/s) against self-hosted instances, cross-AZ replication bandwidth, and a real 24/7 on-call rotation—showing explicitly where the cost curves cross.',
        redFlag: '“We need full control” with no requirement attached.',
      },
      {
        criterion: 'What you own forever',
        midLevel: '—',
        signal:
          'Building or self-hosting means owning the entire control plane permanently: gossip and phi-accrual tuning, bootstrap/replace runbooks, Merkle-tree anti-entropy repair, rolling upgrades, multi-day capacity lead times, and 3 a.m. incidents—every single trap highlighted in RFC-088 Kestrel.',
      },
      {
        criterion: 'Fit',
        midLevel: '—',
        signal:
          'Match the store to the workload: session data is short-lived (TTL-bound) and latency-sensitive, so a managed in-memory KV with durability options (MemoryDB, ElastiCache durable mode, or Azure Managed Redis) often fits better than a disk-backed Dynamo ring. Verify 1–20 KB values against item ceilings (well under 400 KB / 1 MB / 512 MB).',
      },
      {
        criterion: 'Keep the option',
        midLevel: '—',
        signal:
          'Make the choice reversible: introduce a thin KV Data Abstraction Layer (like Netflix KV DAL—mapping logical namespaces to backing stores and chunking large values) so callers never couple to a vendor SDK and you can migrate backends later if scale truly justifies it.',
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
