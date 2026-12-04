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
        At-least-once with occasional duplicates. The <strong>visibility timeout</strong> (default 30 s) is the trap: if a
        handler runs longer, the message reappears and runs twice; set it above p99 handler time or extend it with
        heartbeats. Redrive policy <code>maxReceiveCount</code> moves poison messages to a DLQ (set the DLQ’s retention{' '}
        <em>longer</em> than the source queue’s, because the original enqueue timestamp is kept). Long polling (up to 20 s)
        cuts empty receives. No replay: consumed = deleted. Scales with consumers, so none of Kafka’s partition cap or
        rebalances.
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
        Ordering is per <strong>message-group ID</strong>; a poison message blocks its group until it hits{' '}
        <code>maxReceiveCount</code>, which is head-of-line blocking at group granularity. One hot group ID caps
        throughput like a hot partition. Deduplication window is 5 minutes (unverified). Throughput limits depend on
        high-throughput mode (unverified: check the current quota table; the quotas page returned no table when this
        chapter was verified).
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
        Per-shard write 1 MB/s or 1,000 records/s; read 2 MB/s shared by all consumers of the shard unless enhanced
        fan-out (dedicated 2 MB/s per consumer, extra cost); <code>GetRecords</code> is limited to 5 calls/s per shard, so
        polling consumers must not be sub-200 ms (all verified). Retention 24 h to 365 d (verified), so unlike Kafka the
        retention extension costs money per GB-hour. Hot shard = throttling (
        <code>ProvisionedThroughputExceededException</code>), the same hot-key problem as M01.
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
        Kafka API, you still own partition counts, consumer lag and rebalances; AWS owns brokers and patching. Standard: 90
        brokers per account and 30 (ZooKeeper) or 60 (KRaft) per cluster (verified). Express brokers publish per-size
        partition guidance: <code>express.m7g.large</code> recommended 1,000 / max 1,500;{' '}
        <code>express.m7g.4xlarge</code> 6,000 / 8,000; <code>express.m7g.16xlarge</code> 20,000 / 32,000 (verified).
        Cross-AZ replication traffic is not billed to you inside MSK but cross-AZ <em>consumer</em> reads are, unless you
        enable follower fetching (rack-aware) (unverified: confirm billing).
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
        Queue with built-in DLQ sub-queue, <code>MaxDeliveryCount</code> (default 10) and <strong>lock duration</strong>{' '}
        (default 1 min; the visibility-timeout equivalent). Sessions give per-session FIFO and exclusive consumer. Message
        size counts properties and body; Premium’s large-message limit is set per entity and only applies over AMQP
        (HTTP is 1 MB; the SBMP protocol is retired). Use for transactional business messaging, not for 100k msgs/s
        streams (unverified limits).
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
        Kafka-protocol endpoint, but a subset: no broker-side features such as transactions/compaction on lower tiers
        (unverified). Partitions per hub: Basic/Standard 32, Premium 100, Dedicated 1,024; retention 1 d Basic, 7 d
        Standard, 90 d Premium/Dedicated; Standard/Premium event size 1 MB, Dedicated 20 MB; consumer groups per hub:
        Basic 1, Standard 20, Premium 100, Dedicated 1,000 (all verified, quotas page updated 2026-02-05). A Standard TU
        is 1 MB/s or 1,000 events/s ingress and 2 MB/s egress (verified), so throughput is bought in TUs, not just
        partitions. Standard partition count is fixed at creation (unverified: confirm per tier).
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
        Per-message ack (queue semantics) <em>plus</em> seek-to-timestamp replay and topic retention up to 31 d
        (verified); subscription retention defaults to 7 d. Ordering keys limit publisher throughput to{' '}
        <strong>1 MBps per ordering key</strong> (verified): ordering is a hot-key cap again. Dead-letter topic with{' '}
        <code>max_delivery_attempts</code> (5 to 100, default 5; verified); forwarding is best-effort, so it can happen a
        few attempts early or late. Ack deadline is extendable (unverified max). Message size 10 MB (verified). No
        partitions to size, which is the point: it trades Kafka’s control for no rebalances.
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
        4.0 defaults, verified: <code>acks=all</code>, <code>enable.idempotence=true</code>,{' '}
        <code>min.insync.replicas=1</code>, <code>session.timeout.ms=45000</code>, <code>max.poll.interval.ms=300000</code>,{' '}
        <code>max.poll.records=500</code>, <code>unclean.leader.election.enable=false</code>, <code>retention.ms</code> = 7
        d, and the KIP-848 consumer rebalance protocol is GA in 4.0 but must be enabled with{' '}
        <code>group.protocol=consumer</code> (classic remains the default). Note the <code>min.insync.replicas=1</code>{' '}
        default: <code>acks=all</code> alone is not durability. Changing partition count remaps keys (M01). Cooperative
        rebalancing (KIP-429) needs <code>CooperativeStickyAssignor</code>; <code>RangeAssignor</code> and{' '}
        <code>RoundRobinAssignor</code> are eager-only.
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
        Quorum queues (Raft) replace mirrored classic queues for HA; streams give a Kafka-like log on the same broker.
        Built-in <strong>credit-based flow control</strong> blocks fast publishers when queues back up, so back pressure
        reaches the producer (Release It!), unlike a Kafka log that absorbs until retention. Consumer{' '}
        <strong>prefetch</strong> is the throughput/fairness knob: a large prefetch lets one slow consumer hoard
        messages. Unbounded queue growth is the failure mode; set <code>max-length</code> or TTL and a dead-letter
        exchange.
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
        Storage (BookKeeper) is separate from brokers, so adding brokers does not rebalance data; subscription types decide
        semantics: <code>Exclusive</code>/<code>Failover</code> behave like a Kafka partition consumer, <code>Shared</code>{' '}
        behaves like a queue (consumers can exceed partitions, no per-key order), <code>Key_Shared</code> gives per-key
        order with more consumers than partitions. Built-in retry letter topic and DLQ per subscription. Cost is operating
        two systems (brokers and bookies).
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
        Kafka-API-compatible, single binary (no JVM or ZooKeeper), thread-per-core; same partition, offset and
        consumer-group model, so every lesson here carries over. Licence matters for a build-vs-buy decision: older docs
        describe the Community Edition under the Business Source License; current docs call it the Redpanda Community
        Edition License (free in production up to 50 cores across the organisation, and from 26.3 more than 50 cores
        without a licence counts as an enterprise feature). Read the licence in the repo before committing to it.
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
    text: 'An LLM gateway with a batch lane and a real-time lane is a priority-queue problem (see M06). Queue depth (not CPU) is the autoscaling signal, because a GPU worker at 100% is normal and a growing queue is the symptom. Lag age is time-in-queue, which adds directly to time-to-first-token.',
  },
  {
    concept: 'Visibility timeouts vs long agent runs',
    text: 'An agent task that runs 8 minutes on a queue with a 30 s visibility timeout is delivered to a second worker and executes its tool calls twice (double emails, double charges). The fix is heartbeat extension plus idempotency keys on every tool call, the same at-least-once rule as consumer offsets.',
  },
  {
    concept: 'Embedding / indexing pipelines',
    text: 'Documents flow log → chunk → embed → vector store. A poison document (huge PDF, bad encoding) stalls its partition unless there is a DLQ; retention is the re-embedding budget: changing the embedding model means replaying the source log through the new model, so a 24 h retention makes the model change impossible without a full re-crawl.',
  },
  {
    concept: 'Training and eval data feeds',
    text: 'A data-loader’s checkpoint stores per-partition offsets; resume-after-crash is exactly consumer offset commit, and duplicates in a training epoch are the at-least-once duplicates here. Eval pipelines replay a fixed log slice against candidate models, which needs seekable, retained, ordered data.',
  },
  {
    concept: 'Token streaming and traces',
    text: 'Per-session ordering matters (tokens, tool events, trace spans), so session id is the partition key; a “whale” session is the hot-key case from M01, and slow downstream trace storage appears as lag on the observability topic.',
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
        <code>acks=all</code> means <em>all in-sync replicas</em>, and the ISR is allowed to be just the leader. With the
        default <code>min.insync.replicas=1</code>, if two followers fall behind (a slow disk, an AZ blip) the ISR becomes{' '}
        <code>{'{leader}'}</code> and the producer is acked after one copy. A leader crash then loses every acknowledged
        order from the last up-to-30 s (<code>replica.lag.time.max.ms</code>): at 20k events/s over 6 brokers that is
        roughly 3,300 orders/s × 30 s ≈ 100k lost orders, with no error anywhere. “Always durable” is false.
      </>
    ),
    fix: (
      <>
        Set <code>min.insync.replicas=2</code> with RF=3 and <code>acks=all</code> (keep <code>enable.idempotence</code>);
        accept that writes are rejected with <code>NotEnoughReplicas</code> if two replicas are lost, and make producers
        buffer or fail loudly. Decide per topic: orders choose durability over availability; clickstream may not. Alert on
        under-min-ISR partitions.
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
        Auto-commit fires inside <code>poll()</code> and commits the offsets of records <em>returned</em>, not records{' '}
        <em>finished</em>. Handing the batch to a worker pool means up to 500 records per consumer (plus whatever is queued
        in the pool) are marked consumed while still in memory; a pod OOM or deploy loses them silently, which is
        at-most-once for an order pipeline. The pool also reorders events for the same order id, so “cancelled” can be
        indexed before “created”.
      </>
    ),
    fix: (
      <>
        Disable auto-commit; commit after the batch is durably processed, per partition, only up to the highest contiguous
        completed offset (Uber’s out-of-order commit tracker is the pattern). Use a pool keyed by partition or order id to
        preserve per-key order. The consumer then becomes at-least-once, so make index writes idempotent (upsert by order id
        and version) and size the duplicate window as <code>max.poll.records</code>.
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
        One malformed record (a schema-valid order with a null currency) will retry forever. The partition stops, 1/48 of
        orders stop reaching fraud, and because the loop never calls <code>poll()</code> the consumer exceeds{' '}
        <code>max.poll.interval.ms</code> (5 min default), is evicted, a rebalance pauses everyone, and the poison moves to
        the next consumer. With 48/12 = 4 partitions per consumer, the whole group can be down in 12 × 5 min = an hour,
        while CPU-based autoscaling sees idle pods and <em>scales down</em>.
      </>
    ),
    fix: (
      <>
        Bound retries (3 with backoff, off the poll thread or using <code>pause()</code>), then route the record to a
        dead-letter topic with the error and original coordinates, commit, and move on. Alert on DLQ rate and on{' '}
        <em>per-partition</em> lag age, not just total lag; document the replay-from-DLQ procedure and that DLQ’d records
        lose per-key order.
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
        The doc has two incompatible plans. Retention of 24 h cannot rebuild an index: a rebuild needs the{' '}
        <em>full history</em> of every live order, and even replaying one day is not free: 1.7B events/day at 20k/s, with
        6k/s of spare consumer capacity, replays in ~3.3 days, longer than the 24 h retention that is simultaneously
        deleting the data being replayed. Also, 24 h is the longest outage the consumers can survive; past that, unread
        data is deleted and the consumer resets by <code>auto.offset.reset</code>. Storage savings: 20 MB/s × 3 × 86,400 s
        ≈ 5 TB per day versus ~36 TB for 7 days, a rounding error against an incident.
      </>
    ),
    fix: (
      <>
        Set retention to ≥ 7 days and alert at lag age = 25% of retention. For full rebuilds, snapshot the orders database
        (or use a compacted topic / CDC, reserved for M19) and replay only the tail from the topic; budget replay time as{' '}
        <code>window ÷ (capacity − live rate)</code> and test it.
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
        Consumers: per-consumer rate <code>1000/8 = 125 msgs/s</code>; target <code>0.6 × 125 = 75</code>;{' '}
        <code>60,000 ÷ 75 = 800</code>. Partitions must be ≥ 800; with headroom round to 1,024 (2.5× not needed unless
        growth is expected). Each consumer owns ~1 partition, so <strong>a poison pill stalls 1/800 of traffic</strong>,
        and a crash pauses 800 partitions under eager.
      </li>
      <li>
        Storage: <code>72 MB/s × 3 = 216 MB/s</code>; <code>× 259,200 s = 55.99M MB ≈ 56 TB</code>; provision at ≤ 70% disk
        fill: 80 TB, i.e. ~2.7 TB per broker across 30 brokers.
      </li>
      <li>
        Replay: <code>capacity = 800 × 125 = 100,000/s</code>, <code>spare = 40,000/s</code>,{' '}
        <code>backlog = 60,000 × 86,400 = 5.18B</code>, <code>time = 129,600 s = 36 h</code>. Insight: replaying 1 day
        takes 1.5 days, and the live stream keeps appending, so <strong>replay speed is spare capacity, not total
        capacity</strong>. Mitigate with a temporary second consumer group (separate group, 2× the consumers) rather than
        rewinding the live one.
      </li>
      <li>
        At risk: <code>60,000 ÷ 30 = 2,000 msgs/s</code> led by the dead broker × <code>30 s</code> ={' '}
        <code>60,000</code> acknowledged messages. With <code>min.insync.replicas=2</code>: 0 at risk, but produce is
        rejected while the ISR is below 2.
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
          'Write-then-commit is at-least-once: a crash between the two redelivers up to max.poll.records.',
        redFlag: '“Just commit more often.”',
      },
      {
        criterion: 'Lost order',
        midLevel: '“A broker bug.”',
        signal:
          'A lost order implies a commit-before-process path somewhere: auto-commit with async handoff, or a commit in a finally/rebalance listener after a failed write.',
      },
      {
        criterion: 'Idempotence',
        midLevel: '“A Redis SET of processed ids with TTL” (breaks when TTL < redelivery gap).',
        signal:
          'Make the write idempotent: unique constraint on (order_id, event_version) and upsert; the side effect (shipment) keyed by the same id; dedup at the sink, since the commit and the DB write cannot be atomic.',
      },
      {
        criterion: 'Boundary',
        signal:
          'Names Kafka transactions / outbox as the cross-system alternative and defers them, without claiming they remove duplicates at external side effects.',
      },
      {
        criterion: 'Observability',
        signal: 'A metric for redeliveries (offset regressions) and for DLQ rate.',
      },
    ],
    modelAnswer:
      'Commit-after-write is at-least-once. A deploy without draining triggers a rebalance, and the uncommitted batch (up to max.poll.records) is redelivered to another consumer: that is the 400 duplicate shipments. The lost order came from an earlier path that committed before the write completed (auto-commit with a thread pool). The fix: manual commit after contiguous completion, an idempotent sink (unique constraint on order id + version, shipment keyed by the same id), graceful shutdown (close() commits and leaves the group; static membership for restarts), and an alert on duplicate-key conflicts.',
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
          'Lists the properties that would force a log: replay, many independent consumers of the same stream, per-key ordering at volume, stream processing; finds none in the stated need.',
        redFlag: 'Resume-driven technology choice; a FIFO queue for everything (per-group head-of-line blocking).',
      },
      {
        criterion: 'Ops cost',
        midLevel: '“MSK is managed so it’s easy.”',
        signal:
          'Counts partitions, rebalances, offset management, upgrades, lag alerting, schema management, on-call; 300 msgs/s is one broker’s rounding error.',
      },
      {
        criterion: 'Failure handling',
        signal:
          'SQS gives per-message retry, visibility timeout and a maxReceiveCount DLQ; a Kafka consumer needs all of that built (retry topic, DLQ, blocking-retry pitfalls).',
      },
      {
        criterion: 'Escape hatch',
        signal:
          'Defines a trigger to revisit (a second consumer needs the same events, a need to replay, > N k msgs/s), and notes the outbox/CDC publisher can add a log later (M19).',
      },
    ],
    modelAnswer:
      'SQS standard + DLQ + idempotent handlers (keyed by job id), a visibility timeout above p99 handler time, and an alarm on ApproximateAgeOfOldestMessage. Revisit when the analytics team needs the same events: add SNS fan-out to SQS queues first, and a log only if replay is required.',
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
          'One partition, healthy consumer → head-of-line blocking (poison, slow external call, a stuck commit) or a hot key; differentiates by checking whether the consumer’s offset is moving, a thread dump, logs for the same exception, and the per-key distribution of the lag.',
      },
      {
        criterion: 'Deadline',
        midLevel: 'No deadline.',
        signal:
          'Computes the retention cliff: lag age vs retention, e.g. oldest unread = 5 h, retention 24 h, so ~19 h before data is deleted; decides urgency from it.',
      },
      {
        criterion: 'Safe fix',
        signal:
          'Skipping the offset loses data: route the bad record to the DLQ (copy then seek past it) or hotfix the consumer; if a hot key, temporarily add a dedicated consumer for partition 31 or move work off-thread.',
        redFlag: '“Reset the group offset” / reset to latest.',
      },
      {
        criterion: 'Prevention',
        signal:
          'Per-partition lag-age alert (not total lag), a DLQ with bounded retries, max.poll.interval coherent with batch time, a runbook for skip-with-DLQ, and a load test with a poison record.',
      },
    ],
    modelAnswer:
      'Check committed vs log-end offset and whether the committed offset moves. Find the offending record with kafka-console-consumer --partition 31 --offset <committed>. Copy it to the DLQ, seek/reset that group-partition to committed+1, and record the loss of order for that key. If the retention cliff is near, extend retention on the topic temporarily. Follow-up change: bounded retry + DLQ, and a per-partition lag-age alert.',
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
      explanation: 'With min.insync.replicas=1, acks=all only waited for the leader.',
    },
    {
      id: 'notenough',
      text: 'The producer received NotEnoughReplicasException during the shrink.',
      explanation: 'Wrong: that requires min.insync.replicas ≥ 2.',
    },
    {
      id: 'impossible',
      text: 'Setting min.insync.replicas=2 would have made the ISR shrink impossible.',
      explanation: 'Wrong: it makes producers fail instead; the ISR still shrinks.',
    },
    {
      id: 'rejected',
      text: 'With min.insync.replicas=2 those writes would be rejected rather than silently at risk.',
      correct: true,
      explanation: 'Durability over availability: produce fails with NotEnoughReplicas while the ISR is below 2, and nothing acknowledged is lost.',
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
