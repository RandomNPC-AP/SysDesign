import type {
  DefendExercise,
  DesignDoc,
  DesignFlaw,
  EstimationExercise,
  MultipleChoiceExercise,
  TradeoffCriterion,
  TradeoffOption,
} from '@/components/lab';

// ===========================================================================
// §3 Cloud & open-source comparison: queues vs logs
// "(verified)" = read from the vendor's docs in Dec 2026. "(unverified)" = from memory; check before relying on it.

export const criteria: TradeoffCriterion[] = [
  { key: 'model', label: 'Model', description: 'Queue (per-message) or log (offset)' },
  { key: 'ordering', label: 'Ordering', description: 'Scope of order guarantee' },
  { key: 'parallelism', label: 'Parallelism cap', description: 'What limits concurrent consumers in one group' },
  { key: 'retention', label: 'Max retention', description: 'Longest time unread/replayable data is kept' },
  { key: 'maxMsg', label: 'Max message', description: 'Per-message size limit' },
  { key: 'replay', label: 'Replay', kind: 'boolean', description: 'Can a group re-read already-consumed data' },
  { key: 'dlq', label: 'Native DLQ', kind: 'boolean', description: 'Broker-managed dead-letter routing' },
  {
    key: 'ops',
    label: 'Ops ease',
    kind: 'rating',
    description: '5 = nothing to operate, 1 = you own brokers, rebalances and upgrades',
  },
  {
    key: 'latency',
    label: 'Typical p99 publish→deliver',
    kind: 'number',
    unit: 'ms',
    higherIsBetter: false,
    description: 'Indicative order of magnitude, same-region, small messages',
  },
];

export const options: TradeoffOption[] = [
  {
    id: 'sqs-std',
    name: 'SQS Standard',
    provider: 'aws',
    category: 'Queue',
    values: {
      model: 'Queue',
      ordering: 'Best effort',
      parallelism: 'Consumers (unbounded)',
      retention: '14 d (verified)',
      maxMsg: '1 MiB (verified)',
      replay: false,
      dlq: true,
      ops: 5,
      latency: 50,
    },
    notes: (
      <>
        At-least-once delivery with occasional duplicates. The <strong>visibility timeout</strong> (default 30 s)—the
        lease window that hides an in-flight message from other workers—is the main trap: if a handler runs longer than
        30 s, SQS assumes it crashed, releases the message to a second worker, and runs it twice. Set it above p99 handler
        time or extend it periodically with heartbeats. A <strong>redrive policy</strong> (<code>maxReceiveCount</code>)
        automatically parks poison messages in a DLQ after N failed deliveries (set the DLQ’s retention <em>longer</em>{' '}
        than the source queue’s, because SQS keeps the original enqueue timestamp). <strong>Long polling</strong> (up to
        20 s) holds the receive call open until a message arrives, cutting empty polls and cost. Consumed means deleted
        (no replay), and throughput scales directly with worker count—zero partition caps or rebalances.
      </>
    ),
  },
  {
    id: 'sqs-fifo',
    name: 'SQS FIFO',
    provider: 'aws',
    category: 'Queue',
    values: {
      model: 'Queue',
      ordering: 'Per message-group ID',
      parallelism: 'One in-flight consumer per group ID',
      retention: '14 d (verified)',
      maxMsg: '1 MiB (verified)',
      replay: false,
      dlq: true,
      ops: 5,
      latency: 80,
    },
    notes: (
      <>
        Strict ordering is scoped to each <strong>message-group ID</strong> (e.g., <code>order_512</code>): only one
        worker can hold in-flight messages for a given group at a time. That means one poison message blocks every later
        message in the same group until it hits <code>maxReceiveCount</code> (head-of-line blocking at group granularity),
        and one hot group ID caps throughput just like a hot Kafka partition. Content/ID deduplication window is 5 minutes
        (unverified). Throughput ceilings depend on whether high-throughput FIFO mode is enabled (unverified: check the
        current quota table; the quotas page returned no table when this chapter was verified).
      </>
    ),
  },
  {
    id: 'kinesis',
    name: 'Kinesis Data Streams',
    provider: 'aws',
    category: 'Log',
    values: {
      model: 'Log (shards)',
      ordering: 'Per shard',
      parallelism: 'Shards: 1 MB/s or 1,000 rec/s write, 2 MB/s read per shard (verified)',
      retention: '24 h to 365 d (verified)',
      maxMsg: '10 MiB (verified)',
      replay: true,
      dlq: false,
      ops: 4,
      latency: 70,
    },
    notes: (
      <>
        Each shard (Kinesis’s name for a partition) caps writes at 1 MB/s or 1,000 records/s and caps reads at 2 MB/s{' '}
        <em>shared across all consumer apps</em> reading that shard—unless you pay extra for{' '}
        <strong>enhanced fan-out</strong>, which gives each registered consumer its own dedicated 2 MB/s HTTP/2 push pipe.
        Standard <code>GetRecords</code> polling is capped at 5 calls/s per shard, so polling faster than every 200 ms
        throttles your consumers (all verified). Retention extends from 24 h up to 365 d (verified), billed per GB-hour.
        A hot partition key triggers <code>ProvisionedThroughputExceededException</code>—the same hot-shard ceiling
        covered in <code>mastery-01-partitioning</code>.
      </>
    ),
  },
  {
    id: 'msk',
    name: 'Amazon MSK (Provisioned / Express)',
    provider: 'aws',
    category: 'Log',
    values: {
      model: 'Log',
      ordering: 'Per partition',
      parallelism: 'Partitions; Express: 1,000 to 20,000 recommended partitions per broker by size (verified)',
      retention: 'Unlimited with tiered storage (unverified)',
      maxMsg: '1 MiB default, configurable',
      replay: true,
      dlq: false,
      ops: 3,
      latency: 15,
    },
    notes: (
      <>
        Full Kafka API where AWS patches and replaces brokers, but <strong>you still own</strong> partition sizing,
        consumer lag, rebalances, and offset bugs. Standard clusters allow 90 brokers per account and 30 (ZooKeeper) or 60
        (KRaft) per cluster (verified). Express brokers publish per-size partition caps:{' '}
        <code>express.m7g.large</code> recommended 1,000 / max 1,500; <code>express.m7g.4xlarge</code> 6,000 / 8,000;{' '}
        <code>express.m7g.16xlarge</code> 20,000 / 32,000 (verified). Broker-to-broker cross-AZ replication inside MSK is
        not billed to you, but cross-AZ <em>consumer</em> reads are—unless you enable{' '}
        <strong>rack-aware follower fetching</strong> so consumers read from a replica in their own AZ (unverified:
        confirm current billing).
      </>
    ),
  },
  {
    id: 'sb',
    name: 'Azure Service Bus',
    provider: 'azure',
    category: 'Queue',
    values: {
      model: 'Queue',
      ordering: 'FIFO with sessions',
      parallelism: 'Consumers; one per session',
      retention: 'Until TTL (default very large) (unverified)',
      maxMsg: '256 KB Standard; Premium 1 MB default, up to 100 MB per entity over AMQP only (verified)',
      replay: false,
      dlq: true,
      ops: 5,
      latency: 40,
    },
    notes: (
      <>
        Enterprise queue with a built-in dead-letter sub-queue, <code>MaxDeliveryCount</code> (default 10 retries before
        DLQ), and <strong>lock duration</strong> (default 1 min—the equivalent of SQS’s visibility timeout: if a worker
        doesn’t finish or renew the lock in time, the message returns to the queue). Enabling <strong>sessions</strong>{' '}
        gives per-session FIFO ordering with one exclusive consumer per session. Message size includes both headers and
        body; Premium’s up-to-100 MB limit is configured per entity and works over AMQP only (HTTP caps at 1 MB; the legacy
        SBMP protocol is retired). Best for transactional business workflows, not 100k msgs/s firehoses (unverified
        limits).
      </>
    ),
  },
  {
    id: 'eh',
    name: 'Azure Event Hubs',
    provider: 'azure',
    category: 'Log',
    values: {
      model: 'Log',
      ordering: 'Per partition',
      parallelism: 'Partitions: 32 Standard, 100 Premium, 1,024 Dedicated per hub (verified)',
      retention: '7 d Standard, 90 d Premium/Dedicated (verified)',
      maxMsg: '1 MB Standard/Premium, 20 MB Dedicated (verified)',
      replay: true,
      dlq: false,
      ops: 4,
      latency: 30,
    },
    notes: (
      <>
        Exposes a Kafka-compatible wire protocol, but only a subset of broker features on lower tiers (e.g., advanced
        stream features like transactions/compaction are missing on lower tiers—unverified, and covered in M19). Verified
        tier caps (quotas page updated 2026-02-05): partitions per hub are 32 (Basic/Standard), 100 (Premium), and 1,024
        (Dedicated); retention is 1 d (Basic), 7 d (Standard), and 90 d (Premium/Dedicated); event size is 1 MB
        (Standard/Premium) and 20 MB (Dedicated); consumer groups per hub are 1 (Basic), 20 (Standard), 100 (Premium), and
        1,000 (Dedicated). On Standard, you buy capacity in <strong>Throughput Units (TUs)</strong>—each TU equals 1 MB/s
        or 1,000 events/s ingress and 2 MB/s egress (verified)—so adding partitions without adding TUs does not raise
        throughput. Standard partition count is fixed at creation (unverified: confirm per tier).
      </>
    ),
  },
  {
    id: 'pubsub',
    name: 'Google Pub/Sub',
    provider: 'gcp',
    category: 'Queue',
    values: {
      model: 'Queue + replay',
      ordering: 'Per ordering key (1 MBps per key, verified)',
      parallelism: 'Subscribers (unbounded); ordering key serialises',
      retention: '7 d subscription default, topic retention up to 31 d (verified)',
      maxMsg: '10 MB (verified)',
      replay: true,
      dlq: true,
      ops: 5,
      latency: 60,
    },
    notes: (
      <>
        Blends queue ergonomics (per-message acks, no partitions to size, no consumer-group rebalances) with{' '}
        <strong>seek-to-timestamp replay</strong> backed by topic retention up to 31 d (verified; subscription retention
        defaults to 7 d). Optional <strong>ordering keys</strong> enforce strict order per key, but cap publisher
        throughput at <strong>1 MBps per ordering key</strong> (verified)—so ordering reintroduces a hot-key ceiling.
        Native dead-letter topic triggers after <code>max_delivery_attempts</code> (5 to 100, default 5; verified), though
        forwarding is best-effort and may fire a couple of attempts early or late. Ack deadline (its visibility timeout)
        can be extended while work runs (unverified max). Max message size is 10 MB (verified).
      </>
    ),
  },
  {
    id: 'kafka',
    name: 'Apache Kafka (self-managed)',
    provider: 'oss',
    category: 'Log',
    values: {
      model: 'Log',
      ordering: 'Per partition',
      parallelism: 'Partitions',
      retention: 'Unlimited (disk or tiered)',
      maxMsg: '1 MB default',
      replay: true,
      dlq: false,
      ops: 1,
      latency: 10,
    },
    notes: (
      <>
        Kafka 4.0 defaults (verified): <code>acks=all</code>, <code>enable.idempotence=true</code>,{' '}
        <code>min.insync.replicas=1</code>, <code>session.timeout.ms=45000</code>, <code>max.poll.interval.ms=300000</code>
        , <code>max.poll.records=500</code>, <code>unclean.leader.election.enable=false</code> (refuses to elect an
        out-of-sync follower that would drop committed data), and <code>retention.ms</code> = 7 d. The broker-driven{' '}
        <strong>KIP-848</strong> consumer rebalance protocol is GA in 4.0, but opt-in via{' '}
        <code>group.protocol=consumer</code> (classic client-driven rebalancing remains the default). Watch the{' '}
        <code>min.insync.replicas=1</code> trap: <code>acks=all</code> alone does not protect durability when the ISR
        shrinks. Increasing partitions later remaps keys (<code>mastery-01-partitioning</code>). Client-side cooperative
        rebalancing (KIP-429) requires <code>CooperativeStickyAssignor</code>; <code>RangeAssignor</code> and{' '}
        <code>RoundRobinAssignor</code> are stop-the-world eager only.
      </>
    ),
  },
  {
    id: 'rabbit',
    name: 'RabbitMQ (quorum queues / streams)',
    provider: 'oss',
    category: 'Queue',
    values: {
      model: 'Queue (streams = log)',
      ordering: 'Per queue',
      parallelism: 'Consumers; stream partitions for super streams',
      retention: 'Until consumed (queues); size/age (streams)',
      maxMsg: '16 MiB default on 4.0+ (128 MiB before), max 512 MiB (verified)',
      replay: false,
      dlq: true,
      ops: 2,
      latency: 5,
    },
    notes: (
      <>
        <strong>Quorum queues</strong> (Raft-replicated) replace older mirrored classic queues for high availability,
        while <strong>RabbitMQ Streams</strong> add an append-only, replayable log mode on the same broker. Built-in{' '}
        <strong>credit-based flow control</strong> slows down or blocks fast publishers when broker memory/queues back
        up—propagating real backpressure upstream (<em>Release It!</em>), whereas Kafka absorbs traffic until retention
        expires. Tune consumer <strong>prefetch</strong> (how many unacked messages a worker can hold at once): setting it
        too high lets one slow consumer hoard work while idle peers starve. Always cap queue depth with{' '}
        <code>max-length</code> or TTL plus a dead-letter exchange so a dead consumer cannot OOM the broker.
      </>
    ),
  },
  {
    id: 'pulsar',
    name: 'Apache Pulsar',
    provider: 'oss',
    category: 'Log',
    values: {
      model: 'Log + queue subscriptions',
      ordering: 'Per partition / per key (Key_Shared)',
      parallelism: 'Partitions for Failover/Exclusive; unbounded for Shared',
      retention: 'Unlimited (BookKeeper + tiered)',
      maxMsg: '5 MB default (verified)',
      replay: true,
      dlq: true,
      ops: 1,
      latency: 15,
    },
    notes: (
      <>
        Splits stateless serving brokers from log storage (<strong>Apache BookKeeper</strong> “bookies”), so adding a
        broker does not trigger terabytes of partition-data rebalancing. Each subscription picks its own delivery model:{' '}
        <code>Exclusive</code> and <code>Failover</code> behave like Kafka’s one-consumer-per-partition model;{' '}
        <code>Shared</code> acts like a work queue (more consumers than partitions, no per-key order);{' '}
        <code>Key_Shared</code> preserves per-key order even when consumers outnumber partitions. Includes native retry
        and dead-letter topics per subscription. The trade-off is operational weight: you run and upgrade two distributed
        systems (brokers + bookies) instead of one.
      </>
    ),
  },
  {
    id: 'redpanda',
    name: 'Redpanda',
    provider: 'oss',
    category: 'Log',
    values: {
      model: 'Log (Kafka API)',
      ordering: 'Per partition',
      parallelism: 'Partitions',
      retention: 'Unlimited (tiered)',
      maxMsg: '1 MB default',
      replay: true,
      dlq: false,
      ops: 2,
      latency: 8,
    },
    notes: (
      <>
        Drop-in Kafka-API broker written in C++ as a single binary (no JVM garbage-collection pauses or ZooKeeper), using
        a thread-per-core architecture for lower tail latency. Because it keeps Kafka’s exact partition, offset, and
        consumer-group model, every lesson in this chapter applies verbatim. Check licensing before a build-vs-buy
        decision: older docs cite the Business Source License, while current docs govern Community Edition under the
        Redpanda Community Edition License (free in production up to 50 cores across your organisation; from v26.3,
        exceeding 50 cores without a commercial licence is an enterprise feature). Always verify the repo licence file
        before committing.
      </>
    ),
  },
];

export const matrixFootnote =
  'Indicative; verify against current vendor docs. “Verified” means read from the vendor’s documentation in Dec 2026; cells marked “unverified” and unmarked cells need a check.';

// ===========================================================================
// §4 AI-systems angle

export interface AiRow {
  concept: string;
  text: string;
}

export const aiRows: AiRow[] = [
  {
    concept: 'Inference request queues',
    text: 'An LLM gateway serving both background batch jobs and interactive user prompts is a priority-queue isolation problem (expanded in M06). Autoscale on queue depth or lag age rather than GPU utilisation: a healthy GPU worker sits near 100% utilisation by design, whereas rising queue age adds directly to user-visible time-to-first-token (TTFT).',
  },
  {
    concept: 'Visibility timeouts vs long agent runs',
    text: 'If an autonomous agent task runs for 8 minutes on a queue with a 30-second visibility timeout, the broker assumes the worker died after 30 s and hands the same task to a second worker—causing duplicate tool calls (double emails, double API charges). Fix it the same way as at-least-once consumers: extend the lock with heartbeats and require idempotency keys on every tool side effect.',
  },
  {
    concept: 'Embedding / indexing pipelines',
    text: 'RAG ingestion typically runs log → chunker → embedder → vector store. One poison document (a corrupt 200 MB PDF or invalid UTF-8) stalls its entire partition unless bounded retries park it in a DLQ. Meanwhile, topic retention is your re-embedding budget: switching embedding models requires replaying raw documents through the new model, so 24 h retention forces a slow full re-crawl from source storage.',
  },
  {
    concept: 'Training and eval data feeds',
    text: 'A distributed data-loader’s checkpoint stores per-partition offsets so training can resume cleanly after a spot-instance crash—exact consumer offset semantics—and re-read batches after a crash are the same at-least-once duplicates. Offline eval suites need to replay a fixed, ordered log slice identically against multiple candidate models, which requires retained, seekable logs.',
  },
  {
    concept: 'Token streaming and traces',
    text: 'LLM trace spans, tool invocations, and streamed tokens must arrive in per-session order, making session_id the natural partition key. One runaway “whale” agent session creates consumer-side key skew (the hot-key problem from M01), and a slow trace storage sink shows up immediately as growing lag age on the observability topic.',
  },
];

// ===========================================================================
// §5 Flawed design doc: RFC-218

export const doc: DesignDoc = {
  title: 'RFC-218: Order Event Pipeline for Search and Fraud',
  author: 'Priya Raman, Marketplace Platform',
  status: 'In review',
  date: '2026-11-10',
  reviewers: ['Search Platform', 'Fraud Engineering', 'SRE'],
  sections: [
    {
      heading: 'Context',
      blocks: [
        {
          type: 'p',
          content: [
            'Order changes must reach the search indexer and the fraud scorer within seconds. ',
            'Both services poll the orders database today, which adds read load and delay. ',
            'We will publish every order change to a Kafka topic, orders.v1, and each service will consume it in its own consumer group.',
          ],
        },
      ],
    },
    {
      heading: 'Design',
      blocks: [
        {
          type: 'p',
          content: [
            'The topic has 48 partitions keyed by order id, with replication factor three. ',
            {
              text: 'Producers set acks=all and keep the broker default min.insync.replicas, so an acknowledged order is always durable. ',
              flawId: 'acks-minisr',
            },
            'Messages are Avro with a schema registry, and the average event is about 1 KB. ',
            'Peak is estimated at 20,000 events per second across both groups.',
          ],
        },
      ],
    },
    {
      heading: 'Consumers',
      blocks: [
        {
          type: 'list',
          items: [
            [
              {
                text: 'Each consumer polls up to 500 records, hands them to a worker pool for enrichment and indexing, and relies on enable.auto.commit with the default five-second interval. ',
                flawId: 'async-autocommit',
              },
            ],
            [
              {
                text: 'When fraud scoring rejects a record as invalid, the consumer retries the same record every second until it succeeds. ',
                flawId: 'poison-retry',
              },
            ],
            ['Search runs 24 consumers and fraud runs 12, each in a Kubernetes deployment with a CPU-based autoscaler. '],
          ],
        },
      ],
    },
    {
      heading: 'Retention and rollout',
      blocks: [
        {
          type: 'p',
          content: [
            {
              text: 'Retention is set to 24 hours to control storage cost, and the search team will rebuild the index from the topic whenever the mapping changes. ',
              flawId: 'retention-replay',
            },
            'We will alert when consumer lag exceeds 10,000 records or when broker CPU stays above 80 percent. ',
            'Rollout starts with search in December, then fraud in January, behind a feature flag.',
          ],
        },
      ],
    },
  ],
};

export const flaws: DesignFlaw[] = [
  {
    id: 'acks-minisr',
    title: 'acks=all with min.insync.replicas=1 is acks=1 once the ISR shrinks',
    severity: 'critical',
    category: 'Durability',
    comment: (
      <>
        <code>acks=all</code> waits for <em>all currently in-sync replicas</em>—not all 3 configured replicas—and the ISR
        is allowed to shrink down to just the leader. With Kafka’s default <code>min.insync.replicas=1</code>, if two
        followers fall behind (a slow disk or AZ hiccup), the ISR drops to <code>{'{leader}'}</code> and the broker
        acknowledges writes after persisting a single copy. If that leader crashes, every acknowledged order from the
        unreplicated window (up to 30 s, controlled by <code>replica.lag.time.max.ms</code>) vanishes silently: at 20k
        events/s across 6 brokers, that is roughly 3,300 orders/s × 30 s ≈ 100k lost orders with zero errors logged.
        “Always durable” is false.
      </>
    ),
    fix: (
      <>
        Set <code>min.insync.replicas=2</code> alongside RF=3 and <code>acks=all</code> (keeping{' '}
        <code>enable.idempotence</code> enabled). When two replicas fail, the broker rejects new writes with{' '}
        <code>NotEnoughReplicasException</code> instead of silently risking data—so producers must buffer locally or fail
        loudly. Make this a conscious per-topic choice (orders choose durability over availability; non-critical
        clickstream may choose the reverse) and alert immediately on under-min-ISR partitions.
      </>
    ),
  },
  {
    id: 'async-autocommit',
    title: 'Auto-commit plus an asynchronous worker pool',
    severity: 'critical',
    category: 'Delivery semantics',
    comment: (
      <>
        <code>enable.auto.commit</code> fires on a 5-second timer inside <code>poll()</code> and commits the offsets of
        records <em>returned by poll</em>, not records your workers actually <em>finished</em>. Handing a 500-record batch
        to an async thread pool and calling <code>poll()</code> again marks those 500+ in-memory records as “consumed”
        before indexing completes. Any pod crash, OOM kill, or rolling deploy drops them silently—turning an order
        pipeline into accidental at-most-once delivery. Worse, an unkeyed worker pool processes events for the same{' '}
        <code>order_id</code> concurrently, so “cancelled” can overwrite “created” out of order.
      </>
    ),
    fix: (
      <>
        Turn off auto-commit and commit manually <em>after</em> processing completes—tracking per partition the highest{' '}
        <strong>contiguous</strong> completed offset (so offset 1045 is never committed while 1042 is still running; this
        is Uber’s out-of-order commit-tracker pattern). If you parallelize inside a consumer, route work into per-key or
        per-partition queues so one order’s events stay sequential. Because manual post-process commits give at-least-once
        delivery, make search and fraud writes idempotent (upsert by <code>order_id</code> + <code>event_version</code>)
        and size your worst-case duplicate window via <code>max.poll.records</code>.
      </>
    ),
  },
  {
    id: 'poison-retry',
    title: 'Infinite blocking retry with no dead-letter topic',
    severity: 'major',
    category: 'Failure isolation',
    comment: (
      <>
        A single permanently bad record (e.g., an Avro-valid order with a null currency) will fail forever. Blocking on
        that record freezes its entire partition—halting 1/48 of all orders from reaching fraud. Because the retry loop
        never returns to <code>poll()</code>, the consumer crosses <code>max.poll.interval.ms</code> (5 min default), gets
        evicted by the broker, triggers a group rebalance that pauses other pods, and hands the poison partition to
        another healthy consumer. With 48 partitions across 12 consumers (4 partitions each), the poison message walks
        across the whole group in 12 × 5 min = 1 hour—meanwhile Kubernetes CPU autoscaling sees low CPU on stalled pods
        and <em>scales the deployment down</em>.
      </>
    ),
    fix: (
      <>
        Cap retries (e.g., 3 attempts with backoff—executed off the poll thread or while calling <code>pause()</code> on
        that partition so heartbeats/polls continue), then publish the failed payload plus error metadata and original
        topic/partition/offset to a <strong>dead-letter topic (DLQ)</strong>, commit past it, and keep moving. Alert on
        DLQ publish rate and on <em>max per-partition lag age</em> (not just group total lag), and document both the DLQ
        replay runbook and the fact that parking a message breaks per-key ordering for that order.
      </>
    ),
  },
  {
    id: 'retention-replay',
    title: '24 h retention contradicts rebuilding the index from the topic',
    severity: 'major',
    category: 'Retention',
    comment: (
      <>
        The proposal mixes two incompatible requirements. A 24-hour retention window cannot rebuild a search index from
        scratch—rebuilding requires the <em>full history</em> of every live order, not just yesterday’s updates. Even
        replaying 24 hours takes longer than you think: 20k events/s × 86,400 s = 1.7B events; with 6k/s of spare consumer
        capacity above live traffic, replaying one day takes ~3.3 days—meaning retention deletes the very segments you are
        trying to replay before you finish. It also leaves only a 24 h outage deadline before unread data is deleted and{' '}
        <code>auto.offset.reset</code> forces a gap or duplicate storm. Saving 20 MB/s × 3 × 86,400 s ≈ 5 TB/day vs ~36 TB
        for 7 days is trivial compared to a data-loss incident.
      </>
    ),
    fix: (
      <>
        Raise retention to ≥ 7 days and alert whenever lag age exceeds 25% of retention. For full index rebuilds, bootstrap
        from a database snapshot (or a compacted topic / CDC pipeline—mechanics covered in{' '}
        <code>mastery-19-stream-processing</code>) and replay only the recent tail from Kafka. Always verify replay speed
        with <code>backlog ÷ (max capacity − live rate)</code> rather than assuming full capacity is free.
      </>
    ),
  },
];

// ===========================================================================
// §6.1 Estimation

export const estimate: EstimationExercise = {
  id: 'mastery-05-logs-and-queues-capacity-sizing',
  kind: 'estimate',
  difficulty: 'core',
  title: 'Size an event pipeline: consumers, storage, replay, loss window',
  prompt:
    'An event pipeline carries a peak of 60,000 msgs/s of 1.2 KB each into a Kafka topic with replication factor 3. One consumer group processes each message in 8 ms on a single thread; you size consumers for 60% utilisation at peak. Retention is 72 hours. Brokers: 30, leaders spread evenly.',
  givens: [
    'Peak 60,000 msgs/s · 1.2 KB/msg · RF 3.',
    '8 ms/msg per consumer thread · 60% target utilisation.',
    'Retention 72 h · 30 brokers.',
    'Follower lag normally 50 ms, 30 s when the ISR has shrunk to the leader.',
    'Decimal units (1 TB = 1e6 MB).',
  ],
  inputs: [
    {
      id: 'consumers',
      label: 'Minimum consumers (and partitions) at 60% utilisation',
      unit: 'consumers',
      answer: 800,
      tolerance: 1.3,
      hint: 'One consumer does 1000/8 = 125 msgs/s. At 60%: 75 msgs/s. 60,000 ÷ 75.',
    },
    {
      id: 'storage',
      label: 'Cluster storage for the retention window (all replicas)',
      unit: 'TB',
      answer: 56,
      tolerance: 1.3,
      hint: '60,000 × 1.2 KB = 72 MB/s; × 3 = 216 MB/s; × 72 × 3600 s.',
    },
    {
      id: 'replay',
      label: 'Time to replay the last 24 h of retained data with the 800 provisioned consumers, while live traffic continues',
      unit: 'hours',
      answer: 36,
      tolerance: 1.5,
      hint: 'Capacity at 100% = 800 × 125 = 100,000/s; spare = 100,000 − 60,000 = 40,000/s. Backlog = 60,000 × 86,400 = 5.18B.',
    },
    {
      id: 'atrisk',
      label: 'Acked messages at risk if one leader dies with acks=1 and the ISR already shrunk to the leader',
      unit: 'msgs',
      answer: 60_000,
      tolerance: 1.5,
      hint: 'One broker leads 1/30 of traffic = 2,000 msgs/s × 30 s.',
    },
  ],
  solution: (
    <ol className="list-decimal space-y-2 pl-4">
      <li>
        Consumers: one single-threaded consumer processes <code>1,000 ms ÷ 8 ms = 125 msgs/s</code> at 100% utilisation.
        Leaving 40% headroom (60% target) gives <code>0.6 × 125 = 75 msgs/s</code> per consumer, so you need{' '}
        <code>60,000 ÷ 75 = 800</code> consumers. Because each partition can have at most one consumer in the group,
        partitions must be ≥ 800 (round up to 1,024 for modest growth headroom). At ~1 partition per consumer,{' '}
        <strong>one poison pill stalls 1/800 of traffic</strong>, and an eager rebalance pauses all 800 partitions.
      </li>
      <li>
        Storage: raw ingress is <code>60,000 × 1.2 KB = 72 MB/s</code>; across 3 replicas that is <code>216 MB/s</code>.
        Over 72 hours (<code>259,200 s</code>), total cluster storage is <code>55.99M MB ≈ 56 TB</code>. Provisioning at
        ≤ 70% disk fill means ~80 TB raw (~2.7 TB per broker across 30 brokers).
      </li>
      <li>
        Replay: at 100% capacity, 800 consumers handle <code>800 × 125 = 100,000 msgs/s</code>. Because live traffic
        consumes <code>60,000/s</code> of that, only <code>40,000 msgs/s</code> of <strong>spare capacity</strong> is left
        to drain the 24 h backlog (<code>60,000 × 86,400 = 5.18B</code> messages).{' '}
        <code>5.18B ÷ 40,000 = 129,600 s = 36 hours</code>. Replaying 1 day takes 1.5 days—<strong>replay speed is set by
        spare capacity, not total capacity</strong>. To finish faster without starving live traffic, spin up a temporary
        second consumer group (with up to 2× the consumers on a separate offset).
      </li>
      <li>
        At risk: each of the 30 brokers leads <code>60,000 ÷ 30 = 2,000 msgs/s</code>. With followers out of the ISR for
        the <code>30 s</code> timeout window, a leader crash drops up to <code>2,000 × 30 = 60,000</code> acknowledged
        messages. Switching to <code>acks=all</code> + <code>min.insync.replicas=2</code> drops data loss to 0, at the
        cost of rejecting produce calls until a second replica rejoins the ISR.
      </li>
    </ol>
  ),
};

// ===========================================================================
// §6.2 Defend drills

export const drills: DefendExercise[] = [
  {
    id: 'mastery-05-logs-and-queues-dup-and-loss',
    kind: 'defend',
    difficulty: 'core',
    title: 'Orders processed twice, and one lost',
    prompt:
      'Your consumer reads order.created, writes to Postgres, then commits the offset. Last week a deploy produced 400 duplicate shipments; a month ago a crash produced one order that never shipped. The same consumer, the same topic. Explain both from the commit protocol, and what you change.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Commit order',
        midLevel: '“Kafka has exactly-once.”',
        signal:
          'Explains that write-then-commit is at-least-once: if a pod crashes or gets killed between the Postgres write and the offset commit, the next consumer re-reads up to max.poll.records (producing the duplicate shipments).',
        redFlag: '“Just commit more often.”',
      },
      {
        criterion: 'Lost order',
        midLevel: '“A broker bug.”',
        signal:
          'Traces the missing order to a commit-before-process path—such as enable.auto.commit advancing offsets while records sat in an async worker pool, or a finally/rebalance callback committing offsets after a swallowed write error.',
      },
      {
        criterion: 'Idempotence',
        midLevel: '“A Redis SET of processed ids with TTL” (breaks when TTL < redelivery gap).',
        signal:
          'Makes the downstream sink idempotent with a durable unique constraint on (order_id, event_version) + upsert and keys the external shipment API call by the same idempotency key—because offset commit and DB write are not atomic.',
      },
      {
        criterion: 'Boundary',
        signal:
          'Mentions Kafka transactions / transactional outbox as cross-system alternatives (deferred to M17/M19), without falsely claiming Kafka transactions deduplicate external HTTP calls like a shipping carrier.',
      },
      {
        criterion: 'Observability',
        signal:
          'Tracks duplicate-key conflict counts / offset regressions (when a consumer re-reads an already-seen offset) alongside DLQ publish rate.',
      },
    ],
    modelAnswer:
      'Writing to Postgres and then committing the Kafka offset gives at-least-once delivery. During last week’s deploy, pods were killed without draining cleanly, triggering a rebalance; the uncommitted batch (up to max.poll.records) was redelivered to surviving pods and triggered 400 duplicate shipments. The single lost order a month ago came from an earlier commit-before-process bug—most commonly enable.auto.commit firing inside poll() while work was still queued in an async thread pool, or a rebalance listener committing an offset whose DB write failed. The fix: disable auto-commit, commit manually only up to the highest contiguous completed offset, make both the Postgres insert (unique constraint on order_id + event_version) and the carrier shipment call idempotent, drain cleanly on shutdown (close() commits and leaves the group, paired with static group membership to avoid unnecessary rebalances during quick restarts), and alert on duplicate-key conflicts and DLQ spikes.',
  },
  {
    id: 'mastery-05-logs-and-queues-sqs-or-kafka',
    kind: 'defend',
    difficulty: 'staff',
    title: 'SQS or Kafka for a 40-engineer SaaS?',
    prompt:
      'Your team (Postgres, ECS, no streaming experience) needs to run async jobs: send invoices, resize images, sync to CRM, ~300 msgs/s peak. A senior engineer proposes MSK “so we can scale and replay”. Argue a position.',
    minWords: 80,
    rubric: [
      {
        criterion: 'Requirements first',
        midLevel: '“Kafka scales better.”',
        signal:
          'Identifies the specific properties that actually justify a log—retention-backed replay, multiple independent consumer groups reading the same stream, high-volume per-key ordering, or stateful stream joins—and shows none apply to independent background jobs.',
        redFlag: 'Resume-driven technology choice; choosing SQS FIFO for everything (introducing per-group head-of-line blocking).',
      },
      {
        criterion: 'Ops cost',
        midLevel: '“MSK is managed so it’s easy.”',
        signal:
          'Points out that managed Kafka still leaves the team owning partition sizing, consumer-group rebalances, manual offset commit logic, lag-age alerting, schema compatibility, and broker upgrades—all for 300 msgs/s, which is a rounding error for SQS.',
      },
      {
        criterion: 'Failure handling',
        signal:
          'Contrasts built-in queue ergonomics (SQS per-message visibility timeout, automatic retries, and maxReceiveCount DLQ routing) against Kafka, where one poison pill stalls its partition unless you build retry/DLQ machinery yourself.',
      },
      {
        criterion: 'Escape hatch',
        signal:
          'Defines concrete triggers to revisit (multiple independent teams consuming the same domain events, mandatory historical replay, or > tens of thousands of ordered msgs/s) and notes SNS → SQS fan-out or an outbox/CDC bridge (M17/M19) provides a clean migration path later.',
      },
    ],
    modelAnswer:
      'Use SQS Standard + a dead-letter queue + idempotent ECS workers keyed by job_id, with the visibility timeout set above p99 job runtime and an alarm on ApproximateAgeOfOldestMessage. None of the stated workloads (invoices, thumbnails, CRM sync) need log replay, multi-group fan-out, or strict global ordering, and 300 msgs/s is effortless for SQS with zero brokers, partitions, or rebalances to operate. Even managed MSK still makes a 40-engineer team own partition counts, poison-pill isolation, and offset semantics. Revisit only when a second independent service (like analytics) needs the same event stream—first via SNS fan-out to separate SQS queues, and only moving to Kafka if multi-day replay or high-volume per-key ordering becomes a hard requirement.',
  },
  {
    id: 'mastery-05-logs-and-queues-one-partition-lag',
    kind: 'defend',
    difficulty: 'staff',
    title: '3 a.m.: one partition at 4M lag, the other 47 at zero',
    prompt:
      'Pager: orders-indexer lag alarm. Group total lag is 4M, all of it on partition 31. CPU is low, the consumer owning 31 is up. Walk me through diagnosis, the safe fix, and how you prevent recurrence. What is the deadline?',
    minWords: 80,
    rubric: [
      {
        criterion: 'Diagnose by shape',
        midLevel: '“Restart the consumer.”',
        signal:
          'Recognises that lag concentrated on one partition with an alive, low-CPU consumer points to either head-of-line blocking (a poison pill, hung downstream HTTP call, or stuck offset commit) or extreme key skew. Distinguishes them by checking whether the committed offset is advancing, inspecting a thread dump and repeated error logs, and sampling keys on partition 31.',
      },
      {
        criterion: 'Deadline',
        midLevel: 'No deadline.',
        signal:
          'Computes the retention cliff immediately by comparing the timestamp of the oldest unread message against topic retention (e.g., oldest unread is 5 h old on a 24 h retention topic → ~19 h before the broker deletes unread data), and extends topic retention temporarily if the cliff is close.',
      },
      {
        criterion: 'Safe fix',
        signal:
          'Avoids blindly skipping or resetting offsets (which drops data). For a poison pill, inspects the exact offset, copies the record to a DLQ, seeks partition 31 to committed+1, and documents the out-of-order key; for a hot key, isolates partition 31 on a dedicated consumer or moves slow enrichment off-thread while preserving per-key order.',
        redFlag: '“Reset the group offset” / reset to latest.',
      },
      {
        criterion: 'Prevention',
        signal:
          'Replaces total-lag-only paging with max per-partition lag-age alerts (e.g., 25% of retention), adds bounded retries + a DLQ topic, aligns max.poll.interval.ms with batch processing time, writes a skip-with-DLQ runbook, and tests poison-pill injection in staging.',
      },
    ],
    modelAnswer:
      'First compare partition 31’s committed offset against its log-end offset (the newest appended offset) over 60 seconds to see whether it is completely frozen (poison pill or hung external call) or crawling slowly (hot key). Check consumer logs and a thread dump, then calculate the retention cliff from the oldest unread record’s timestamp vs. topic retention—if you are within hours of expiry, temporarily raise retention on the topic to buy time. If it is a poison pill, inspect the exact stuck record with kafka-console-consumer --partition 31 --offset <committed>, copy it safely to the DLQ, advance that group-partition offset to committed+1, and note the temporary per-key ordering break for that order. Follow up by adding bounded retries + automatic DLQ routing and alerting on max per-partition lag age instead of group-wide lag count.',
  },
];

// ===========================================================================
// §6.3 Quick-check MCQ

export const mcq: MultipleChoiceExercise = {
  id: 'mastery-05-logs-and-queues-acks-all',
  kind: 'mcq',
  difficulty: 'warmup',
  title: 'acks=all is not durability',
  prompt: (
    <>
      RF=3, <code>acks=all</code>, <code>min.insync.replicas=1</code>. Two followers fall out of the ISR and the leader then
      crashes. Which statements are true?
    </>
  ),
  options: [
    {
      id: 'lost',
      text: 'Messages acknowledged while the ISR was {leader} can be lost.',
      correct: true,
      explanation:
        'Correct: acks=all only waits for replicas currently in the ISR. With min.insync.replicas=1, the broker allowed the leader alone to acknowledge writes, so crashing that leader loses them.',
    },
    {
      id: 'notenough',
      text: 'The producer received NotEnoughReplicasException during the shrink.',
      explanation:
        'Wrong: the broker only rejects writes with NotEnoughReplicasException when the ISR size drops below min.insync.replicas (which requires setting it to at least 2).',
    },
    {
      id: 'impossible',
      text: 'Setting min.insync.replicas=2 would have made the ISR shrink impossible.',
      explanation:
        'Wrong: min.insync.replicas cannot stop slow disks or network issues from shrinking the ISR—it only changes what happens next (rejecting writes instead of silently risking data loss).',
    },
    {
      id: 'rejected',
      text: 'With min.insync.replicas=2 those writes would be rejected rather than silently at risk.',
      correct: true,
      explanation:
        'Correct: this is the durability-over-availability trade-off. Producers get NotEnoughReplicasException while ISR < 2, guaranteeing zero acknowledged writes are lost.',
    },
  ],
};

// ===========================================================================
// §7 Verified reading room

export interface Reading {
  title: string;
  source: string;
  url: string;
  extra?: { label: string; url: string };
  takeaway: string;
  note?: string;
}

export const READING_VERIFIED_ON = '2026-12-02';

export const readings: Reading[] = [
  {
    title: 'Kafka: a Distributed Messaging System for Log Processing',
    source: 'Kreps, Narkhede, Rao · NetDB 2011',
    url: 'https://people.csail.mit.edu/matei/courses/2015/6.S897/readings/kafka.pdf',
    extra: {
      label: 'Alternative copy (UMN course page)',
      url: 'https://classpages.cselabs.umn.edu/Spring-2018/csci8980/Papers/PublishSubscribe/Kafka.pdf',
    },
    takeaway:
      'The design worked because it gave up per-message broker state: a partition is an append-only file, consumers pull and own their offset, and order exists only within a partition, which is what makes the broker cheap and consumers rewindable. It also fixed the two things this chapter’s incidents grow from: parallelism equals partitions, and retention is time-bounded, so a slow consumer has a deadline.',
    note: 'The URL returned a PDF but its text could not be machine-extracted when verified; this takeaway reflects the paper as generally known. Re-read before relying on specifics.',
  },
  {
    title: 'Enabling Seamless Kafka Async Queuing with Consumer Proxy',
    source: 'Chu, Teo, Zhang · Uber Engineering, Aug 31, 2021',
    url: 'https://www.uber.com/en-US/blog/kafka-async-queuing-with-consumer-proxy/',
    takeaway:
      'Uber grew Kafka pub-sub from 1M to 12M msgs/s and hit partition scalability (a 1 s RPC handler needs 1,000 partitions for 1,000 events/s) and head-of-line blocking (a poison pill can take 10 minutes and stalls its partition). The Consumer Proxy fixes it by pushing messages over gRPC, tracking per-message acks and committing only the contiguous acknowledged range, with a DLQ topic for negative acks; it still admits duplicates on group rebalance and blocks if a poison pill is never acknowledged, so the tracker’s limits are the new failure mode.',
  },
  {
    title: 'Intelligent, automatic restarts for unhealthy Kafka consumers',
    source: 'Medda · Cloudflare, Jan 2023',
    url: 'https://blog.cloudflare.com/intelligent-automatic-restarts-for-unhealthy-kafka-consumers/',
    takeaway:
      'A connectivity-only liveness check left consumers “healthy” but idle, so they replaced it with a check that a consumer’s committed offset is advancing (or equals the latest offset). The check then caused cascading restarts: after a rebalance a replica kept a stale offset for a reassigned partition, reported unhealthy, restarted and triggered another rebalance. The fix was to clear per-partition state on rebalance, a reminder that health signals must be partition-ownership-aware.',
  },
  {
    title: 'KIP-429: Kafka Consumer Incremental Rebalance Protocol',
    source: 'Apache Kafka 2.4.0',
    url: 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-429:+Kafka+Consumer+Incremental+Rebalance+Protocol',
    takeaway:
      'Under the eager protocol every member joins with all partitions revoked, so one membership change stops the whole group. KIP-429 revokes only the partitions that must move (using consecutive rebalances and a sticky assignor, with CooperativeStickyAssignor as the supported option), at the cost of requiring a sticky assignor and a two-step rolling upgrade; KIP-848 (GA in Kafka 4.0, opt-in) later moves the protocol broker-side.',
    note: 'Loaded when verified; the last part of the page was only summarised by the fetch tool.',
  },
];

export const supplementaryReadings: Reading[] = [
  {
    title: 'Kafkaesque Days at LinkedIn, Part 1',
    source: 'Koshy · LinkedIn Engineering, May 24, 2016',
    url: 'https://www.linkedin.com/blog/engineering/archive/kafkaesque-days-at-linkedin-part-1',
    takeaway:
      'A bug in offset-cache loading returned a month-old offset that was still in range because a low-volume topic’s segment never rolled, so consumers silently re-consumed old data; a second incident combined slow log compaction, a 17-minute offset-cache load and a tombstone race, leaving consumers with no valid checkpoint. It shows auto.offset.reset is a data-loss-or-duplicates decision, that consumer lag trends matter more than spikes, and that offsets are data stored in a log that can itself break.',
    note: 'The old engineering.linkedin.com URL redirects here.',
  },
];
