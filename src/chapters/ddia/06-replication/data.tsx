import type {
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  DefendExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §3 Cloud & open-source comparison

export const criteria: TradeoffCriterion[] = [
  { key: 'topology', label: 'Write topology', description: 'SL / ML / LL / consensus' },
  {
    key: 'xRegionRpo',
    label: 'Cross-region RPO',
    kind: 'number',
    unit: 's',
    higherIsBetter: false,
    description: 'Typical. Data you can lose on regional failover; 0 = synchronous',
  },
  {
    key: 'failoverRto',
    label: 'Failover time',
    kind: 'number',
    unit: 's',
    higherIsBetter: false,
    description: 'Typical. Detection + promotion + client reconnect, indicative',
  },
  { key: 'conflict', label: 'Conflict handling', description: 'What happens on concurrent writes' },
  { key: 'strongest', label: 'Strongest read guarantee' },
  {
    key: 'consistency',
    label: 'Consistency',
    kind: 'rating',
    higherIsBetter: true,
    description: '5 = externally consistent / linearizable everywhere',
  },
  {
    key: 'opsBurden',
    label: 'Ops burden',
    kind: 'rating',
    higherIsBetter: false,
    description: '5 = you run repair, failover, fencing yourself',
  },
];

export const options: TradeoffOption[] = [
  {
    id: 'aurora',
    name: 'Aurora (PostgreSQL/MySQL) + Global Database',
    provider: 'aws',
    category: 'Single-leader',
    values: {
      topology: 'SL compute over quorum storage (6 copies / 3 AZs, write 4/6, read 3/6)',
      xRegionRpo: 1,
      failoverRto: 30,
      conflict: 'n/a (single writer)',
      strongest: 'Linearizable on writer; replicas typically < 100 ms behind',
      consistency: 4,
      opsBurden: 2,
    },
    notes:
      'Storage quorum tolerates AZ+1 loss for reads, AZ loss for writes. Global Database storage replication is typically < 1 s cross-region. Managed switchover is RPO 0; unplanned failover can lose the lag tail. Write forwarding from secondaries adds a cross-region RTT and has session-consistency knobs. Failover drops connections; RDS Proxy shortens client reconnect.',
  },
  {
    id: 'rds-maz-cluster',
    name: 'RDS Multi-AZ DB cluster',
    provider: 'aws',
    category: 'Single-leader',
    values: {
      topology: 'SL + 2 readable standbys, semi-sync (1 of 2 acks)',
      xRegionRpo: null,
      failoverRto: 35,
      conflict: 'n/a',
      strongest: 'Linearizable on writer',
      consistency: 4,
      opsBurden: 2,
    },
    notes:
      'Semi-sync means one standby always has the commit, so it is RPO 0 within a region. Commit latency includes a cross-AZ ack. Compare the classic Multi-AZ instance (standby not readable, failover 60–120 s).',
  },
  {
    id: 'ddb-gt-mrec',
    name: 'DynamoDB Global Tables (MREC)',
    provider: 'aws',
    category: 'Multi-leader',
    values: {
      topology: 'ML, every region writable',
      xRegionRpo: 2,
      failoverRto: 0,
      conflict: 'LWW per item (latest timestamp wins)',
      strongest: 'Strongly consistent reads within one region only',
      consistency: 2,
      opsBurden: 1,
    },
    notes:
      'RPO equals replication delay, usually a few seconds and more during regional events. LWW silently drops concurrent cross-region updates. Conditional writes and transactions are only ACID within the region you call. Route all writes for an item to one home region if correctness matters.',
  },
  {
    id: 'ddb-gt-mrsc',
    name: 'DynamoDB Global Tables (MRSC)',
    provider: 'aws',
    category: 'Consensus',
    values: {
      topology: 'Sync to ≥ 1 other region before ack',
      xRegionRpo: 0,
      failoverRto: 0,
      conflict: 'Prevented (strong)',
      strongest: 'Strongly consistent reads in any region',
      consistency: 5,
      opsBurden: 1,
    },
    notes:
      'Exactly 3 regions (3 replicas, or 2 + witness), within one region set. No transaction APIs, no TTL, no LSIs; replicas can’t be added after creation. Every write pays inter-region latency. Verify current limits; AWS has been relaxing them.',
  },
  {
    id: 'azsql-bc',
    name: 'Azure SQL DB Business Critical + failover groups',
    provider: 'azure',
    category: 'Single-leader',
    values: {
      topology: 'SL; Always On AG with 4 replicas in-region (sync quorum), async geo-secondaries',
      xRegionRpo: 5,
      failoverRto: 60,
      conflict: 'n/a',
      strongest: 'Linearizable on primary; one free readable secondary',
      consistency: 4,
      opsBurden: 2,
    },
    notes:
      'In-region commit waits for a quorum of sync secondaries. Geo-replication is async; Microsoft targets RPO ≤ 5 s (indicative). Microsoft-managed failover-group policy has a grace period (≥ 1 h), so automatic geo-failover is deliberately slow. Use customer-managed failover if you need minutes.',
  },
  {
    id: 'cosmos-single',
    name: 'Cosmos DB (single write region)',
    provider: 'azure',
    category: 'Single-leader',
    values: {
      topology: 'SL across regions, 4 replicas per region',
      xRegionRpo: 300,
      failoverRto: 60,
      conflict: 'n/a',
      strongest: 'Strong (only if regions within ~5,000 mi), else Bounded staleness',
      consistency: 4,
      opsBurden: 1,
    },
    notes:
      'Five consistency levels. Bounded staleness across regions needs K ≥ 100,000 writes or T ≥ 300 s, which effectively sets your RPO. Strong and bounded-staleness reads cost about 2× RU vs session/eventual (indicative; check pricing). Session is the default and gives read-your-writes per session token.',
  },
  {
    id: 'cosmos-multi',
    name: 'Cosmos DB (multi-region writes)',
    provider: 'azure',
    category: 'Multi-leader',
    values: {
      topology: 'ML, all regions writable',
      xRegionRpo: 5,
      failoverRto: 0,
      conflict: 'LWW on _ts (default), or custom merge stored procedure, or conflict feed',
      strongest: 'Session / Consistent prefix (Strong not available)',
      consistency: 2,
      opsBurden: 2,
    },
    notes:
      'Conflicts on insert/replace/delete are possible. With a custom policy, unresolved conflicts land in the conflicts feed, and someone has to drain it. LWW on a numeric path can use your own version field instead of _ts.',
  },
  {
    id: 'spanner',
    name: 'Cloud Spanner (multi-region)',
    provider: 'gcp',
    category: 'Consensus',
    values: {
      topology: 'Paxos per split; leader region; TrueTime commit wait',
      xRegionRpo: 0,
      failoverRto: 10,
      conflict: 'Prevented (serializable / external consistency)',
      strongest: 'Externally consistent everywhere',
      consistency: 5,
      opsBurden: 1,
    },
    notes:
      'Writes need a Paxos majority, which can span regions (tens of ms in multi-region configs). Commit wait ≈ TrueTime ε (low single-digit ms). Stale reads (bounded or exact staleness) are served by the nearest replica without contacting the leader. Put the leader region near your writers.',
  },
  {
    id: 'cloudsql',
    name: 'Cloud SQL HA + cross-region replicas',
    provider: 'gcp',
    category: 'Single-leader',
    values: {
      topology: 'SL; sync regional disk to standby zone; async cross-region read replicas',
      xRegionRpo: 5,
      failoverRto: 60,
      conflict: 'n/a',
      strongest: 'Linearizable on primary',
      consistency: 3,
      opsBurden: 3,
    },
    notes:
      'HA standby isn’t readable, and failover takes about 60 s. Cross-region DR is a manual or scripted promotion of an async replica, so RPO equals lag. Enterprise Plus edition shortens planned-maintenance downtime, not unplanned failover.',
  },
  {
    id: 'bigtable',
    name: 'Bigtable multi-cluster replication',
    provider: 'gcp',
    category: 'Multi-leader',
    values: {
      topology: 'ML; any cluster accepts writes, async between clusters',
      xRegionRpo: 10,
      failoverRto: 0,
      conflict: 'Per-cell timestamp; concurrent writes converge, effectively LWW',
      strongest: 'Read-your-writes only with single-cluster routing',
      consistency: 2,
      opsBurden: 2,
    },
    notes:
      'Multi-cluster routing app profiles fail over automatically but break read-your-writes. CheckAndMutate / ReadModifyWrite require single-cluster routing. Replication delay is usually seconds and can be minutes after cluster outages.',
  },
  {
    id: 'patroni',
    name: 'PostgreSQL + Patroni (+ etcd)',
    provider: 'oss',
    category: 'Single-leader',
    values: {
      topology: 'SL; streaming replication; optional synchronous_mode',
      xRegionRpo: 1,
      failoverRto: 30,
      conflict: 'n/a',
      strongest: 'Linearizable on leader',
      consistency: 4,
      opsBurden: 4,
    },
    notes:
      'The DCS (etcd/Consul) is the arbiter, and its health decides failover (see Cloudflare 2020). maximum_lag_on_failover (default 1 MB) prevents promoting a far-behind replica. synchronous_mode_strict trades availability for RPO 0. Fence the old primary via the leader lock TTL plus watchdog.',
  },
  {
    id: 'mysql-gr',
    name: 'MySQL Group Replication / InnoDB Cluster',
    provider: 'oss',
    category: 'Consensus',
    values: {
      topology: 'Paxos-based group; single-primary (recommended) or multi-primary',
      xRegionRpo: 0,
      failoverRto: 10,
      conflict: 'Multi-primary: certification, first committer wins, the other rolls back',
      strongest: 'Linearizable-ish with group_replication_consistency=AFTER/BEFORE',
      consistency: 4,
      opsBurden: 3,
    },
    notes:
      'Max 9 members. Flow control throttles the primary when members lag, so write throughput is bounded by the slowest member. Multi-primary mode rejects conflicting transactions at commit, so apps see unexpected rollbacks under contention.',
  },
  {
    id: 'cassandra',
    name: 'Apache Cassandra / ScyllaDB',
    provider: 'oss',
    category: 'Leaderless',
    values: {
      topology: 'LL; tunable CL (ONE, LOCAL_QUORUM, QUORUM, ALL); per-DC RF',
      xRegionRpo: 1,
      failoverRto: 0,
      conflict: 'Per-cell LWW by write timestamp; LWT (Paxos) for CAS',
      strongest: 'LWT/Paxos for single-partition CAS; quorums otherwise',
      consistency: 2,
      opsBurden: 5,
    },
    notes:
      'No failover, but you own repair. Hints are kept only for max_hint_window (default 3 h). Repair must finish within gc_grace_seconds (default 10 days) or deleted data resurrects. LOCAL_QUORUM overlaps only within a DC. Client-supplied timestamps with skewed clocks drop writes.',
  },
  {
    id: 'cockroach',
    name: 'CockroachDB',
    provider: 'oss',
    category: 'Consensus',
    values: {
      topology: 'Raft per range; leaseholder serves reads',
      xRegionRpo: 0,
      failoverRto: 9,
      conflict: 'Prevented (serializable)',
      strongest: 'Serializable; follower reads are stale (~4.8 s by default, indicative)',
      consistency: 5,
      opsBurden: 3,
    },
    notes:
      'Multi-region tables (REGIONAL BY ROW, GLOBAL) choose between local writes and global reads. Survival goal ZONE vs REGION decides whether writes cross regions. Clock skew beyond max-offset (default 500 ms) makes nodes self-terminate.',
  },
  {
    id: 'redis',
    name: 'Redis / Valkey replication + Sentinel',
    provider: 'oss',
    category: 'Single-leader',
    values: {
      topology: 'SL async; WAIT for best-effort sync',
      xRegionRpo: 1,
      failoverRto: 15,
      conflict: 'n/a',
      strongest: 'None durable (async)',
      consistency: 1,
      opsBurden: 3,
    },
    notes:
      'Sentinel failover loses the async tail. min-replicas-to-write + min-replicas-max-lag bound the split-brain write window but don’t remove it. WAIT doesn’t make writes durable: a failed-over replica that lacked the write still wins.',
  },
];

export const matrixFootnote =
  'All RPO/RTO figures are indicative typical values from vendor docs or experience. Verify against current documentation and your own failover drills.';

// ===========================================================================
// §6 AI-systems angle

export interface AiRow {
  concept: string;
  where: string;
  gotcha: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Read-your-writes / sticky routing',
    where:
      'Prefix/KV-cache-aware inference routing (vLLM prefix caching, disaggregated prefill/decode à la Mooncake, LMCache). A multi-turn conversation must return to the replica holding its KV cache, or it pays a full prefill.',
    gotcha:
      'Cache affinity is the ML version of session stickiness. On replica failure, the fallback is recomputation (latency spike), not data loss. Load-balance on cache hit rate × queue depth, not round-robin.',
  },
  {
    concept: 'Leaderless replication + tunable consistency',
    where:
      'Vector databases: Weaviate uses leaderless replication with ONE/QUORUM/ALL and read repair; Qdrant has replication_factor + write_consistency_factor.',
    gotcha:
      'Upserting embeddings at CL=ONE then querying at ONE yields "my just-indexed doc isn’t retrievable" bugs in RAG. HNSW index rebuilds on a lagging replica can return different top-k results, so eval scores vary by replica.',
  },
  {
    concept: 'Async follower staleness',
    where: 'Online feature stores (Redis/DynamoDB read replicas) feeding real-time models.',
    gotcha:
      'Replica lag becomes training/serving skew: the model sees features older than the label-time features it trained on. Monitor feature freshness per replica, not just DB lag.',
  },
  {
    concept: 'Multi-leader counters / CRDTs',
    where: 'Global token budgets and rate limits for LLM APIs enforced per region.',
    gotcha:
      'Region-local G-counters converge, but they overshoot the budget by up to rate × replication window × regions. That’s acceptable for soft quotas; for hard spend caps use escrow (per-region allocations).',
  },
  {
    concept: 'Multi-leader sync engines',
    where: 'Agent memory / chat history synced across devices and regions.',
    gotcha:
      'Concurrent edits to the same conversation or memory need merge semantics (append-only logs or CRDT lists). LWW drops user messages.',
  },
  {
    concept: 'Single-leader config replication',
    where: 'Model registry / routing config / prompt versions pushed to fleets.',
    gotcha:
      'A stale follower serving an old model or prompt version during a rollout gives mixed-version eval results. Version-stamp every response.',
  },
];

// ===========================================================================
// §4 Flawed design doc

export const doc: DesignDoc = {
  title: 'RFC-2291: Active-active carts and inventory holds (us-east-1 + eu-west-1)',
  author: 'Priya N. (Commerce Platform)',
  status: 'In review',
  date: '2026-11-18',
  reviewers: ['Storage SRE', 'Checkout', 'Staff reviewer'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'EU shoppers see 180 ms p99 on cart writes because every write crosses the Atlantic to our single Postgres primary in us-east-1. ',
            'Checkout conversion in the EU trails the US by 2.1 points. ',
            'We will move carts and inventory holds to a leaderless Cassandra cluster with a replica set in each region, ',
            'so every region accepts writes locally.',
          ],
        },
      ],
    },
    {
      heading: 'Design',
      blocks: [
        {
          type: 'list',
          items: [
            [
              'Each region runs RF=3, six replicas total. ',
              {
                flawId: 'quorum-claim',
                text: 'Reads and writes use LOCAL_QUORUM (W=2, R=2, N=3), so W+R>N and every read returns the latest write in either region.',
              },
            ],
            [
              'To keep checkout available during node loss, ',
              'we enable hinted handoff with the default three-hour hint window.',
            ],
            [
              {
                flawId: 'lww-inventory',
                text: 'Inventory holds decrement an `available` counter column per SKU in the shopper’s local region; concurrent updates resolve by last-write-wins on the app server timestamp, and conflicts will be rare because GeoDNS pins shoppers to their nearest region.',
              },
            ],
            [
              'Cart items are stored as a map keyed by item id, ',
              'so independent adds from two devices merge naturally.',
            ],
          ],
        },
      ],
    },
    {
      heading: 'Client behaviour',
      blocks: [
        {
          type: 'list',
          items: [
            [
              {
                flawId: 'retry-storm',
                text: 'On a write timeout, the cart SDK retries up to five times with a fixed 100 ms delay, and the API gateway independently applies the same policy, so transient replica slowness never surfaces to shoppers.',
              },
            ],
            ['AddItem appends a line item ', 'with a server-generated UUID.'],
          ],
        },
      ],
    },
    {
      heading: 'Failover',
      blocks: [
        {
          type: 'list',
          items: [
            [
              'If a region fails health checks for 30 s, GeoDNS (TTL 60 s) shifts its shoppers to the other region. ',
              'Both regions are writable, so no promotion step is needed.',
            ],
          ],
        },
      ],
    },
    {
      heading: 'Operations',
      blocks: [
        {
          type: 'list',
          items: [
            [
              {
                flawId: 'repair-cadence',
                text: 'Removing a cart item writes a tombstone; to limit compaction and streaming load, we will run full anti-entropy repair once per quarter and rely on read repair in between.',
              },
            ],
            ['We alert when LOCAL_QUORUM write p99 exceeds 25 ms.'],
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
            'Dual-write from the Postgres service for two weeks, ',
            'compare reads, ',
            'then cut over region by region.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'quorum-claim',
    title: 'LOCAL_QUORUM overlap is per-region, not global',
    severity: 'critical',
    category: 'Consistency',
    comment: (
      <>
        W+R&gt;N holds for N=3 <strong>within one DC</strong>. A shopper whose write lands in us-east and whose next
        read is served in eu-west (failover, a VPN, a mobile handoff, GeoDNS flapping) reads from a quorum that never
        overlapped the write. Even inside one region, enabling hinted handoff makes this a sloppy quorum when nodes are
        down, and quorum overlap doesn’t give linearizability anyway: concurrent writes, and partial writes that
        “failed” but landed on one replica and later spread via read repair, both break it. The doc promises a
        guarantee the system can’t give, and downstream teams will design against it.
      </>
    ),
    fix: (
      <>
        State the real guarantee: “read-your-writes within a region while the session is pinned”. Either carry a
        session/causal token and route reads to the write region, or use <code>EACH_QUORUM</code> (or LWT) for the few
        operations that need it, and accept the cross-region RTT on those.
      </>
    ),
  },
  {
    id: 'lww-inventory',
    title: 'LWW on a counter for an invariant, with a hot-key assumption',
    severity: 'critical',
    category: 'Conflict resolution',
    comment: (
      <>
        Inventory is a hot key by nature: during a drop or flash sale, the same SKU is decremented from both regions
        within the replication window (one-way delay ~40 ms plus apply lag), and in “rare conflict” terms that is
        guaranteed, not rare. Read-modify-write with LWW loses decrements, so you oversell. App-server clocks skewed by
        tens of ms extend the window further. GeoDNS pinning stops holding exactly during the failover described later
        in the doc, when every shopper of the failed region writes into the survivor while the unreplicated tail is
        still in flight. A CRDT counter wouldn’t save you either: it converges, but <code>available ≥ 0</code> is an
        invariant, and invariants need a single owner or consensus.
      </>
    ),
    fix: 'Give each SKU a home region (single-leader per key) and do conditional decrements via LWT/Paxos there, or escrow: pre-split stock into per-region allocations that are rebalanced asynchronously. Keep active-active for the cart, not for stock.',
  },
  {
    id: 'retry-storm',
    title: 'Non-idempotent retries, multiplied across layers, with no jitter',
    severity: 'major',
    category: 'Overload',
    comment: (
      <>
        In a leaderless store, a timeout isn’t a failure. The write may have landed on one or two replicas, and
        there’s no rollback. AddItem with a <em>server-generated</em> UUID makes every retry a new line item, so
        shoppers get duplicate items. The SDK and gateway each retry 5× (6 attempts each), which is up to 36×
        amplification on a slow replica. A fixed 100 ms delay synchronizes the herd, which is the textbook retry storm
        (AWS Builders’ Library).
      </>
    ),
    fix: 'Use a client-generated idempotency key (item id from the client) so the write is an upsert. Retry at one layer only, with capped exponential backoff, full jitter and a retry token bucket. Consider speculative retry / hedged reads instead of blind write retries.',
  },
  {
    id: 'repair-cadence',
    title: 'Quarterly repair vs. a 10-day tombstone GC grace',
    severity: 'major',
    category: 'Durability / correctness',
    comment: (
      <>
        Cassandra’s <code>gc_grace_seconds</code> defaults to 10 days. If a replica missed a tombstone (it was down
        longer than the 3 h hint window, or the hint was dropped) and repair doesn’t run within gc_grace, the other
        replicas purge the tombstone and the stale replica’s old value comes back. Removed cart items reappear: the
        Dynamo shopping-cart anomaly, self-inflicted. Read repair only fixes keys that get read, and abandoned carts are
        rarely read.
      </>
    ),
    fix: 'Run incremental repair continuously (Reaper or a managed equivalent) and complete a full cycle comfortably inside gc_grace. Alert on repair age. Rebuild (not hint-replay) any node down longer than max_hint_window.',
  },
];

/** Plausible-looking but defensible sentences (spec §4). Shown after the review is complete. */
export const decoys = [
  'The map-keyed cart merge: reasonable for adds.',
  'The 30 s / TTL 60 s failover: slow, but a defensible choice.',
  'The dual-write rollout: risky, but out of scope for this chapter.',
];

// ===========================================================================
// §5.1 Estimation

export const estimate: EstimationExercise = {
  id: 'ddia-06-replication-estimate-geo-quorum',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Geo-replicated cart store: replication cost and outage blast radius',
  prompt:
    'You run the cart store from RFC-2291 as Cassandra with RF=3 in each of two regions and 12 nodes per region. Size the replication cost and the blast radius of one node outage.',
  givens: [
    'Peak 120,000 writes/s globally: 60 % originate in US, 40 % in EU.',
    '2 KB per write on the wire, including overhead.',
    'Each write is forwarded once per remote DC (the remote coordinator fans out locally).',
    'Inter-region transfer: $0.02/GB; 30-day month = 2,592,000 s.',
    'One EU node is down for 2 h (inside the 3 h hint window).',
    'Per-replica response tail: P(latency > 20 ms) = 1 % independently.',
  ],
  inputs: [
    {
      id: 'xregion',
      label: 'Cross-region replication traffic, both directions combined',
      unit: 'MB/s',
      answer: 240,
      tolerance: 1.5,
      hint: '(72k + 48k) writes/s × 2 KB. Each write crosses once.',
    },
    {
      id: 'cost',
      label: 'Monthly inter-region transfer cost',
      unit: '$',
      answer: 12_442,
      tolerance: 1.5,
      hint: '240 MB/s × 2,592,000 s = 622 TB',
    },
    {
      id: 'perNode',
      label: 'Replica writes/s per EU node (normal)',
      unit: 'writes/s',
      answer: 30_000,
      tolerance: 1.5,
      hint: 'Every write lands on 3 EU replicas: 120k × 3 / 12',
    },
    {
      id: 'hints',
      label: 'Hints stored during the 2 h outage',
      unit: 'GB',
      answer: 432,
      tolerance: 1.5,
      hint: 'P(down node is a replica) = 3/12; 120k × 0.25 × 7,200 s × 2 KB',
    },
    {
      id: 'pW3',
      label: 'P(a W=3-of-3 write exceeds 20 ms)',
      unit: '%',
      answer: 2.97,
      tolerance: 1.3,
      hint: '1 − 0.99³',
    },
    {
      id: 'pW2',
      label: 'P(a W=2-of-3 write exceeds 20 ms)',
      unit: '%',
      answer: 0.03,
      tolerance: 2,
      hint: 'Needs ≥ 2 of 3 slow: 3q²(1−q) + q³',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        US-originated writes = 72,000/s × 2 KB = 144 MB/s US→EU. EU-originated = 48,000/s × 2 KB = 96 MB/s EU→US.{' '}
        <strong>Total 240 MB/s (≈ 1.9 Gbit/s).</strong> A mid-level answer multiplies by remote RF (×3 = 720 MB/s).
        Knowing that the coordinator forwards one copy per remote DC is the senior signal.
      </li>
      <li>
        240 MB/s × 2,592,000 s = 622,080 GB/month × $0.02 = <strong>≈ $12.4k/month</strong>, before any
        repair/streaming traffic, which can double it during rebuilds.
      </li>
      <li>
        Each region stores every write 3×: 360,000 replica writes/s ÷ 12 nodes ={' '}
        <strong>30,000 writes/s per node</strong>.
      </li>
      <li>
        The down node is one of the 3 replicas for 3/12 = 25 % of keys. 120,000 × 0.25 × 7,200 s = 216 M hints × 2 KB
        = <strong>432 GB</strong> held on the 11 surviving nodes (~39 GB each). At an indicative 4 MB/s hint replay per
        sender, the drain takes ~9,800 s ≈ <strong>2.7 h</strong>, and the returning node takes ~44 MB/s of replay on
        top of 60 MB/s of live load. Reads at <code>LOCAL_ONE</code> that hit it are stale for hours.{' '}
        <code>LOCAL_QUORUM</code> hides this. Outages longer than 3 h need a rebuild/repair, not hints.
      </li>
      <li>
        Tail: W=3 waits for the slowest of 3, so <code>1 − 0.99³ = 2.97 %</code> of writes exceed 20 ms, and{' '}
        <strong>the quorum’s p99 is worse than a single replica’s p99</strong>. W=2 needs 2 of 3 slow:{' '}
        <code>3(0.01)²(0.99) + 0.01³ ≈ 0.0298 %</code>.{' '}
        <strong>The quorum’s p99 is far better than a single replica’s.</strong> This is why “W=ALL for safety” is a
        tail-latency anti-pattern, and why hedged/speculative requests work.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §5.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'ddia-06-replication-defend-quorum-linearizable',
    kind: 'defend',
    difficulty: 'staff',
    title: 'You configured W + R > N. Are reads linearizable?',
    prompt: 'You configured W + R > N. Are reads linearizable?',
    rubric: [
      {
        criterion: 'Core claim',
        midLevel: '“Yes, read and write sets overlap, so you always see the latest write.”',
        signal: '“No. Overlap is necessary, not sufficient.”',
        redFlag: '“Use QUORUM everywhere and we’re strongly consistent.”',
      },
      {
        criterion: 'Failure cases',
        midLevel: 'None named.',
        signal:
          'Names ≥ 3: sloppy quorum + hinted handoff; concurrent writes resolved by LWW (one is lost); a write that failed the quorum but landed on one replica (no rollback, it may later win); a read racing with an in-flight write, where reader A sees new and a later reader B sees old (no synchronous read repair / ABD write-back); clock-skewed LWW timestamps.',
      },
      {
        criterion: 'Remedy',
        midLevel: '—',
        signal:
          'Synchronous read repair before returning (ABD-style) gives linearizable reads/writes for registers but not CAS. CAS/uniqueness needs consensus (Cassandra LWT/Paxos, DynamoDB MRSC, Spanner). Pick per operation.',
      },
    ],
    modelAnswer:
      'W+R>N guarantees a read quorum intersects the write quorum of the last successful write, but “latest” is undefined with concurrent writers, failed writes aren’t undone, and sloppy quorums break intersection. Linearizability also needs a read that observes a value to ensure later reads can’t see an older one (write-back before returning). For compare-and-set or uniqueness, use consensus.',
  },
  {
    id: 'ddia-06-replication-defend-active-active-conflicts',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Active-active across 3 regions for orders and inventory',
    prompt:
      'We’re going active-active across 3 regions for orders and inventory. How do you handle write conflicts?',
    rubric: [
      {
        criterion: 'Strategy',
        midLevel: '“Last-write-wins with timestamps” or “use a CRDT”.',
        signal:
          'Avoid conflicts first: per-entity home region (single-leader per key) with local reads elsewhere; active-active only for data that merges (carts, presence, likes).',
        redFlag: '“Conflicts are rare because users are geo-routed.”',
      },
      {
        criterion: 'Invariants',
        midLevel: 'Not discussed.',
        signal:
          'Separates mergeable state from invariants (stock ≥ 0, unique username, balance ≥ 0). Invariants need a single owner, consensus, or escrow (pre-allocated per-region quota).',
      },
      {
        criterion: 'Failover interaction',
        midLevel: 'Not discussed.',
        signal:
          'Ownership must move on regional failure with an epoch/fencing token. The unreplicated tail of the old home becomes conflicts on heal, so a reconciliation job and audit log are needed. Conflicts spike exactly when routing changes.',
      },
      {
        criterion: 'Observability',
        midLevel: '—',
        signal:
          'Measures conflict rate/s and siblings per key, and alerts on LWW-discarded writes (e.g., Cosmos conflict feed depth).',
      },
    ],
  },
  {
    id: 'ddia-06-replication-defend-failover-timeout',
    kind: 'defend',
    difficulty: 'staff',
    title: 'Leader failover: walk through it and pick the detection timeout',
    prompt:
      'Your single-leader DB’s leader dies. Walk me through failover. How do you pick the detection timeout?',
    rubric: [
      {
        criterion: 'Timeout',
        midLevel: '“Heartbeat every 1 s, fail over after 3 misses.”',
        signal:
          'Frames it as a trade-off: unavailability = T_d + election vs. false-failover rate from GC pauses and gray failures. Sets T_d above the observed p99.9 pause and network blip, and notes each false failover itself loses lag × write rate writes.',
        redFlag: '“Make the timeout as short as possible to minimise downtime.”',
      },
      {
        criterion: 'Arbiter',
        midLevel: 'Single monitor.',
        signal:
          'Majority-based arbiter spanning failure domains (etcd/Raft, or Orchestrator with Raft) placed so the minority side can’t promote. Acknowledges the arbiter is itself a dependency (Cloudflare 2020: a partial switch failure made etcd read-only and triggered promotions).',
      },
      {
        criterion: 'Data safety',
        midLevel: '“Promote the most up-to-date replica.”',
        signal:
          'Lag-aware promotion (maximum_lag_on_failover), semi-sync for RPO 0 in-region, and an explicit decision on cross-region: GitHub 2018 promoted a cross-country primary after a 43 s partition and spent 24 h reconciling un-replicated writes. Prefer a human-in-the-loop for cross-region promotion, or require the leader to be fully caught up.',
      },
      {
        criterion: 'Fencing & clients',
        midLevel: '—',
        signal:
          'STONITH / epoch-fenced writes so the old leader can’t accept writes. Clients: DNS TTL and connection-pool drain, and a read-only degraded mode during the failover window. Run failover game days regularly.',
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
    title: 'October 21 post-incident analysis',
    source: 'GitHub, 2018',
    url: 'https://github.blog/news-insights/company-news/oct21-post-incident-analysis/',
    note: '301-redirects to https://blog.github.com/news-insights/company-news/oct21-post-incident-analysis/',
    takeaway:
      'A 43-second loss of connectivity let Orchestrator’s Raft quorum promote West Coast MySQL primaries, so the East Coast cluster held several seconds of un-replicated writes (954 on one busy cluster) while new writes landed cross-country. Automated cross-region failover in an async single-leader setup turned a sub-minute blip into 24h11m of degradation and manual reconciliation, which is why “lag-aware, fenced, often human-approved” cross-region promotion is the Staff default.',
  },
  {
    title: 'A Byzantine failure in the real world',
    source: 'Cloudflare, 2020',
    url: 'https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/',
    takeaway:
      'A partially failed switch dropped traffic between only some etcd nodes, so Raft kept re-electing, etcd went read-only, and the cluster manager promoted synchronous replicas. One promoted primary had no replicas left to absorb reads and needed rebuilds, which stretched a ~6-minute network fault into 6h33m of API/dashboard impact. Gray failures in the failover arbiter are a real failure mode, and post-failover read capacity must be planned, not assumed.',
  },
  {
    title: 'Dynamo: Amazon’s Highly Available Key-value Store',
    source: 'DeCandia et al., SOSP 2007',
    url: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    takeaway:
      'Dynamo chose always-writable carts over consistency, using consistent hashing, tunable N/R/W, sloppy quorums with hinted handoff, Merkle-tree anti-entropy and vector-clock siblings merged by the application. It worked because the business tolerated anomalies like deleted cart items resurfacing. It’s the template for every leaderless store and the clearest example of pushing conflict resolution to the app.',
  },
  {
    title: 'How Discord Stores Trillions of Messages',
    source: 'Discord, 2023',
    url: 'https://discord.com/blog/how-discord-stores-trillions-of-messages',
    takeaway:
      'On Cassandra, hot channel partitions plus quorum reads meant one slow node raised latency cluster-wide, compounded by compaction backlog and GC pauses. Moving to ScyllaDB (177 → 72 nodes, historical-read p99 40–125 ms → 15 ms) and adding Rust data services with request coalescing and channel-consistent routing fixed it. Replication multiplies copies, not capacity, for a hot key, so hot keys must be absorbed in front of the quorum.',
  },
  {
    title: 'Timeouts, retries, and backoff with jitter',
    source: 'AWS Builders’ Library (Marc Brooker)',
    url: 'https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter',
    note: 'Legacy URL https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/ 301-redirects here',
    takeaway:
      'Retries at every layer multiply load (5 layers × 3 retries ≈ 243×), so AWS retries at one layer, caps retries with a local token bucket, adds jitter to break synchronization, and only retries idempotent operations (client tokens, as in EC2 RunInstances). In replicated stores, where a timed-out write may have partly succeeded, this is the difference between graceful degradation and a self-inflicted retry storm.',
  },
];

export const supplementaryReading: Reading = {
  title: 'Probabilistically Bounded Staleness for Practical Partial Quorums',
  source: 'Bailis et al., VLDB 2012',
  url: 'https://arxiv.org/pdf/1204.6082',
  takeaway: 'Simulator math source (supplementary): the basis for the P_stale(t) formula in the leaderless simulator.',
};
