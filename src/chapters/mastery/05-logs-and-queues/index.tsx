import { useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, Compass, ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { cn } from '@/lib/cn';
import { HintTerm, Simulator } from './Simulator';
import {
  READING_VERIFIED_ON,
  aiRows,
  criteria,
  doc,
  drills,
  estimate,
  flaws,
  matrixFootnote,
  mcq,
  options,
  readings,
  supplementaryReadings,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-05-logs-and-queues';

export default function LogsAndQueuesChapter() {
  return (
    <Tabs
      storageKey={`${CHAPTER_ID}-tabs`}
      tabs={[
        { id: 'core', label: 'Core & Simulator', content: <CoreTab /> },
        { id: 'cloud', label: 'Cloud & AI Map', content: <CloudTab /> },
        { id: 'critique', label: 'Design Doc Critique', content: <CritiqueTab /> },
        { id: 'drills', label: 'Interview Drills', content: <DrillsTab /> },
        { id: 'blogs', label: 'Real-World Blogs', content: <BlogsTab /> },
      ]}
    />
  );
}

// ---------------------------------------------------------------------------
// Core tab data

const WHY_CARDS = [
  {
    label: 'The wall',
    tone: 'text-rose-300',
    text: 'Synchronous service chains couple caller and callee in time. During traffic spikes or a downstream indexer crash, upstream requests pile up, callers time out, and events drop unless every producer builds its own buffer and retry loop.',
  },
  {
    label: 'The fix',
    tone: 'text-emerald-300',
    text: 'Insert a durable append-only log. Producers write once in order, partitioned consumer groups read independently at their own pace, and disk retention turns the broker into a replayable buffer when downstream services crash or need backfills.',
  },
  {
    label: 'When not to use it',
    tone: 'text-amber-300',
    text: 'Skip Kafka when you only distribute async tasks (emails, thumbnails, webhooks) without multi-consumer replay or strict per-key ordering. Managed queues like SQS or Pub/Sub with a DLQ handle per-message retries with zero brokers to operate.',
  },
];

const EVENT_STEPS = [
  {
    step: '01',
    title: 'Event emitted',
    tag: 'order_512',
    body: (
      <>
        Checkout writes <code className="font-mono text-zinc-200">{'{ key: "order_512", status: "paid" }'}</code> to the
        producer instead of calling search and fraud synchronously.
      </>
    ),
  },
  {
    step: '02',
    title: 'Key hashed to lane',
    tag: 'Partition 2',
    body: (
      <>
        The producer hashes <code className="font-mono text-zinc-200">order_512</code> to{' '}
        <strong className="text-zinc-100">Partition 2</strong> (<code className="font-mono text-zinc-200">hash % P</code>
        ), so all events for that order land in one ordered lane.
      </>
    ),
  },
  {
    step: '03',
    title: 'Append & replicate',
    tag: 'offset 1042',
    body: (
      <>
        Partition 2’s leader appends at <span className="font-mono tabular-nums text-zinc-100">offset 1042</span> and
        replicates to the ISR; <code className="font-mono text-zinc-200">acks=all</code> +{' '}
        <code className="font-mono text-zinc-200">min.insync.replicas=2</code> acks only after 2+ copies persist.
      </>
    ),
  },
  {
    step: '04',
    title: 'Process then commit',
    tag: 'offset 1043',
    body: (
      <>
        The consumer group worker owning Partition 2 processes the batch, finishes its idempotent DB write, and commits{' '}
        <span className="font-mono tabular-nums text-zinc-100">offset 1043</span> <em>after</em> side effects succeed.
      </>
    ),
  },
];

const QUEUE_VS_LOG = [
  {
    aspect: 'Unit of state',
    queue: 'Per-message: in-flight, acked, deleted',
    log: 'Per-consumer-group offset into an append-only, retained sequence',
  },
  {
    aspect: 'After consumption',
    queue: 'Message is gone',
    log: 'Message stays until retention expires; any group can re-read it',
  },
  {
    aspect: 'Ordering',
    queue: 'None (standard) or per message-group (FIFO)',
    log: 'Total order within a partition, none across partitions',
  },
  {
    aspect: 'Parallelism limit',
    queue: 'Number of consumers you run',
    log: 'Number of partitions (a partition has at most one consumer per group)',
  },
  {
    aspect: 'Failure handling per message',
    queue: 'Visibility timeout, redelivery, maxReceiveCount → DLQ',
    log: 'None built in: the offset is a single high-water mark, so one bad message blocks everything behind it',
  },
  {
    aspect: 'Replay / new consumer',
    queue: 'Not possible',
    log: 'Seek to offset or timestamp; bounded by retention',
  },
  {
    aspect: 'Backpressure',
    queue: 'Queue depth grows; some brokers block publishers',
    log: 'The log absorbs everything until retention deletes unread data',
  },
];

type MechanicCategory = 'All' | 'Core & Parallelism' | 'Delivery & Rebalancing' | 'Durability & Retention';

interface MechanicCard {
  id: string;
  title: string;
  category: Exclude<MechanicCategory, 'All'>;
  teaser: string;
  definition: ReactNode;
  example: ReactNode;
  catchAtScale: ReactNode;
}

const MECHANIC_CATEGORIES: MechanicCategory[] = [
  'All',
  'Core & Parallelism',
  'Delivery & Rebalancing',
  'Durability & Retention',
];

const MECHANICS: MechanicCard[] = [
  {
    id: 'log-vs-queue',
    title: 'Log vs. Queue semantics',
    category: 'Core & Parallelism',
    teaser: 'Queues track and delete individual messages; logs keep an immutable file and track one read cursor per group.',
    definition: (
      <>
        A <strong>queue</strong> (SQS, RabbitMQ classic, Service Bus) tracks each message’s lifecycle individually—locked
        while in-flight, deleted once acknowledged. A <strong>log</strong> (Kafka, Kinesis, Event Hubs) is an append-only
        file on disk where the broker never deletes a message on read; each consumer group stores a single numeric cursor
        (its <em>offset</em>) pointing to the next unread record.
      </>
    ),
    example: (
      <>
        Checkout publishes <code className="font-mono text-zinc-200">order_512</code>. In SQS, whichever worker locks and
        acks it deletes it—fraud and analytics cannot read the same queue. In Kafka,{' '}
        <code className="font-mono text-zinc-200">order_512</code> sits at{' '}
        <span className="font-mono tabular-nums text-zinc-200">offset 1042</span>: the{' '}
        <code className="font-mono text-zinc-200">search</code> group commits{' '}
        <span className="font-mono tabular-nums text-zinc-200">1043</span>,{' '}
        <code className="font-mono text-zinc-200">fraud</code> independently reads{' '}
        <span className="font-mono tabular-nums text-zinc-200">900</span>, and a brand-new{' '}
        <code className="font-mono text-zinc-200">audit</code> group can seek back to{' '}
        <span className="font-mono tabular-nums text-zinc-200">0</span> to replay the retained window.
      </>
    ),
    catchAtScale: (
      <>
        Because a log tracks only one high-water mark per partition instead of per-message state, the broker has no built-in
        visibility timeout or per-message redelivery. You cannot skip offset{' '}
        <span className="font-mono tabular-nums text-zinc-200">1042</span> and commit{' '}
        <span className="font-mono tabular-nums text-zinc-200">1043</span>—one stuck record stalls everything behind it.
      </>
    ),
  },
  {
    id: 'partitions-skew',
    title: 'Partitions as parallelism cap (C > P) & consumer-side key skew',
    category: 'Core & Parallelism',
    teaser: 'Extra consumers beyond P sit idle, and one hot key can pin one consumer at 300% while group average looks fine.',
    definition: (
      <>
        A topic is split into <span className="font-mono text-zinc-200">P</span> ordered partitions. Within a single
        consumer group, Kafka assigns each partition to <strong>at most one consumer</strong> so per-key order is preserved.
        That makes <span className="font-mono text-zinc-200">P</span> the hard upper bound on active consumers.
      </>
    ),
    example: (
      <>
        With <span className="font-mono tabular-nums text-zinc-200">P = 12</span> partitions and{' '}
        <span className="font-mono tabular-nums text-zinc-200">C = 24</span> consumers,{' '}
        <span className="font-mono tabular-nums text-zinc-200">12</span> consumers receive zero partitions and sit
        completely idle. Even at <span className="font-mono tabular-nums text-zinc-200">C = P = 12</span>, if one whale
        merchant sends <span className="font-mono tabular-nums text-zinc-200">50%</span> of traffic keyed by{' '}
        <code className="font-mono text-zinc-200">merchant_id</code>, all of it hashes to one partition: that single
        consumer hits <span className="font-mono tabular-nums text-zinc-200">300%</span> load while the other{' '}
        <span className="font-mono tabular-nums text-zinc-200">11</span> coast, making average group utilisation look
        healthy at ~<span className="font-mono tabular-nums text-zinc-200">40%</span>. (Adding partitions later remaps{' '}
        <code className="font-mono text-zinc-200">hash(key) % P</code> and breaks per-key ordering—see{' '}
        <code className="font-mono text-zinc-200">mastery-01-partitioning</code>.)
      </>
    ),
    catchAtScale: (
      <>
        You cannot shrink partition count later, and piling too many partitions onto a cluster (indicative soft cap ~
        <span className="font-mono tabular-nums text-zinc-200">4,000</span> partition replicas per broker) slows leader
        elections, controller work, and recovery. When handlers make slow{' '}
        <span className="font-mono tabular-nums text-zinc-200">1 s</span> RPC calls,{' '}
        <span className="font-mono tabular-nums text-zinc-200">1,000 msgs/s</span> demands{' '}
        <span className="font-mono tabular-nums text-zinc-200">1,000</span> partitions—the exact wall that pushed Uber to
        decouple concurrency with a Consumer Proxy.
      </>
    ),
  },
  {
    id: 'commit-timing',
    title: 'Offset commit timing (before / after / auto & max.poll.records)',
    category: 'Delivery & Rebalancing',
    teaser: 'Commit-before risks silent loss; commit-after risks duplicates; auto-commit with async pools silently drops work.',
    definition: (
      <>
        Writing to an external database and committing a Kafka offset are two separate systems—they cannot be atomic without
        a transactional protocol (reserved for <code className="font-mono text-zinc-200">mastery-19-stream-processing</code>
        ). Therefore, <em>when</em> your consumer commits the offset determines whether a crash loses messages or duplicates
        them.
      </>
    ),
    example: (
      <>
        A worker calls <code className="font-mono text-zinc-200">poll()</code> and receives{' '}
        <code className="font-mono text-zinc-200">max.poll.records = 500</code> events (offsets{' '}
        <span className="font-mono tabular-nums text-zinc-200">1000–1499</span>).{' '}
        <strong>Commit-before-process</strong> advances the cursor to{' '}
        <span className="font-mono tabular-nums text-zinc-200">1500</span> right away; crashing at{' '}
        <span className="font-mono tabular-nums text-zinc-200">1120</span> silently loses{' '}
        <span className="font-mono tabular-nums text-zinc-200">380</span> events (<strong>at-most-once</strong>).{' '}
        <strong>Commit-after-process</strong> writes all <span className="font-mono tabular-nums text-zinc-200">500</span>{' '}
        to Postgres first, then commits <span className="font-mono tabular-nums text-zinc-200">1500</span>; crashing right
        before the commit redelivers all <span className="font-mono tabular-nums text-zinc-200">500</span> (
        <strong>at-least-once</strong>). <strong>enable.auto.commit</strong> commits every{' '}
        <span className="font-mono tabular-nums text-zinc-200">5 s</span> inside{' '}
        <code className="font-mono text-zinc-200">poll()</code>: if you hand the batch to an async thread pool and loop back
        to <code className="font-mono text-zinc-200">poll()</code>, Kafka marks records committed while they are still
        unprocessed in memory—silent at-most-once plus out-of-order execution.
      </>
    ),
    catchAtScale: (
      <>
        Production pipelines default to <strong>at-least-once</strong> (manual commit after processing) and make every
        downstream write <strong>idempotent</strong>—for example, an upsert keyed on{' '}
        <code className="font-mono text-zinc-200">(order_id, event_version)</code>. Keep{' '}
        <code className="font-mono text-zinc-200">max.poll.records</code> modest because it directly sets your worst-case
        crash replay batch.
      </>
    ),
  },
  {
    id: 'rebalancing-livelock',
    title: 'Eager vs. Cooperative rebalancing & max.poll.interval eviction livelock',
    category: 'Delivery & Rebalancing',
    teaser: 'Eager stops every consumer on a membership change; slow batches past max.poll.interval cause infinite eviction loops.',
    definition: (
      <>
        A <strong>rebalance</strong> reassigns partitions whenever a consumer crashes, joins, or deploys.{' '}
        <code className="font-mono text-zinc-200">session.timeout.ms</code> detects dead processes via missed heartbeats;{' '}
        <code className="font-mono text-zinc-200">max.poll.interval.ms</code> evicts a live consumer whose processing loop
        takes too long between <code className="font-mono text-zinc-200">poll()</code> calls.
      </>
    ),
    example: (
      <>
        Consumer 4 dies in a <span className="font-mono tabular-nums text-zinc-200">12</span>-pod group. Its partitions go
        unread for <span className="font-mono tabular-nums text-zinc-200">45 s</span> (
        <code className="font-mono text-zinc-200">session.timeout.ms</code>) before rebalancing starts. Under{' '}
        <strong>Eager</strong> (<code className="font-mono text-zinc-200">RangeAssignor</code>), all{' '}
        <span className="font-mono tabular-nums text-zinc-200">11</span> healthy pods revoke their partitions and freeze for
        the entire rebalance pause; under <strong>Cooperative</strong> (
        <code className="font-mono text-zinc-200">CooperativeStickyAssignor</code> / KIP-429), healthy pods keep reading
        untouched partitions while only Consumer 4’s partitions move. Separately, if{' '}
        <code className="font-mono text-zinc-200">max.poll.records = 1,000</code> and each record takes{' '}
        <span className="font-mono tabular-nums text-zinc-200">500 ms</span> (
        <span className="font-mono tabular-nums text-zinc-200">500 s</span> batch) while{' '}
        <code className="font-mono text-zinc-200">max.poll.interval.ms = 300 s</code>, the consumer gets kicked out at{' '}
        <span className="font-mono tabular-nums text-zinc-200">300 s</span> before committing—the next consumer pulls the
        exact same batch, times out too, and throughput drops to <span className="font-mono tabular-nums text-zinc-200">0</span>.
      </>
    ),
    catchAtScale: (
      <>
        Rolling-deploying <span className="font-mono tabular-nums text-zinc-200">48</span> pods under Eager rebalancing can
        trigger <span className="font-mono tabular-nums text-zinc-200">48</span> back-to-back stop-the-world pauses. Always
        use Cooperative rebalancing (or KIP-848), static group membership for brief restarts, and ensure{' '}
        <code className="font-mono text-zinc-200">max.poll.records × worst-case cost &lt; max.poll.interval.ms</code>.
      </>
    ),
  },
  {
    id: 'poison-dlq',
    title: 'Poison pills, Dead-Letter Queues (DLQ) & the ordering trade-off',
    category: 'Delivery & Rebalancing',
    teaser: 'Retrying a corrupt message forever walks across every consumer; parking it in a DLQ breaks per-key ordering.',
    definition: (
      <>
        A <strong>poison pill</strong> is a single record that will never succeed (invalid payload, missing required field,
        unhandled enum). Because a log consumer advances one contiguous offset per partition, one poison pill blocks every
        valid event queued behind it.
      </>
    ),
    example: (
      <>
        Record <span className="font-mono tabular-nums text-zinc-200">offset 1042</span> (
        <code className="font-mono text-zinc-200">order_512</code>) has a null currency and throws an exception. If the
        consumer retries in a blocking loop forever, it stops calling <code className="font-mono text-zinc-200">poll()</code>
        , gets evicted after <span className="font-mono tabular-nums text-zinc-200">60 s</span>, and Partition 2 hands{' '}
        <span className="font-mono tabular-nums text-zinc-200">1042</span> to the next consumer—within{' '}
        <span className="font-mono text-zinc-200">C × 60 s</span> the whole group stalls. Capping retries (e.g.,{' '}
        <span className="font-mono tabular-nums text-zinc-200">3</span> attempts) and forwarding{' '}
        <span className="font-mono tabular-nums text-zinc-200">1042</span> to a <strong>DLQ topic</strong> lets the worker
        commit <span className="font-mono tabular-nums text-zinc-200">1043</span> and drain the partition.
      </>
    ),
    catchAtScale: (
      <>
        Moving <code className="font-mono text-zinc-200">order_512</code>’s <code className="font-mono text-zinc-200">created</code>{' '}
        event to a DLQ allows its later <code className="font-mono text-zinc-200">paid</code> and{' '}
        <code className="font-mono text-zinc-200">shipped</code> events to overtake it—<strong>breaking per-key order</strong>
        . Decide explicitly per topic: either park to a DLQ and make consumers tolerate out-of-order events, or halt the
        partition and page an engineer.
      </>
    ),
  },
  {
    id: 'acks-isr',
    title: 'acks, ISR & min.insync.replicas (reject vs. lose choice)',
    category: 'Durability & Retention',
    teaser: 'acks=all only waits for in-sync replicas; with min.insync.replicas=1 it silently degrades to acks=1 on shrink.',
    definition: (
      <>
        The <strong>ISR (In-Sync Replicas)</strong> is the subset of a partition’s replicas that are caught up with the
        leader within <code className="font-mono text-zinc-200">replica.lag.time.max.ms</code> (default{' '}
        <span className="font-mono tabular-nums text-zinc-200">30 s</span>). Producer{' '}
        <code className="font-mono text-zinc-200">acks</code> and broker{' '}
        <code className="font-mono text-zinc-200">min.insync.replicas</code> together choose between write availability and
        zero data loss when followers fall behind. (Leader failover mechanics are in{' '}
        <code className="font-mono text-zinc-200">ddia-05-replication</code>.)
      </>
    ),
    example: (
      <>
        With RF = <span className="font-mono tabular-nums text-zinc-200">3</span>, suppose two followers slow down and drop
        out of the ISR, leaving <code className="font-mono text-zinc-200">ISR = {'{leader}'}</code> (size{' '}
        <span className="font-mono tabular-nums text-zinc-200">1</span>). Under the Kafka default{' '}
        <code className="font-mono text-zinc-200">min.insync.replicas=1</code>, even{' '}
        <code className="font-mono text-zinc-200">acks=all</code> succeeds after writing only to the leader—if that broker
        dies, up to <span className="font-mono tabular-nums text-zinc-200">30 s</span> of acknowledged writes vanish
        silently (at <span className="font-mono tabular-nums text-zinc-200">60k msgs/s</span> across{' '}
        <span className="font-mono tabular-nums text-zinc-200">6</span> brokers,{' '}
        <span className="font-mono tabular-nums text-zinc-200">10k/s × 30 s = 300k</span> lost messages). Setting{' '}
        <code className="font-mono text-zinc-200">min.insync.replicas=2</code> forces the broker to reject writes with{' '}
        <code className="font-mono text-zinc-200">NotEnoughReplicasException</code> instead.
      </>
    ),
    catchAtScale: (
      <>
        This is a per-topic CAP decision: durable order/billing topics use{' '}
        <code className="font-mono text-zinc-200">acks=all</code> +{' '}
        <code className="font-mono text-zinc-200">min.insync.replicas=2</code> (accepting write unavailability if 2 of 3
        replicas fail), while high-volume telemetry topics may accept <code className="font-mono text-zinc-200">acks=1</code>{' '}
        for lower latency and uninterrupted ingest.
      </>
    ),
  },
  {
    id: 'retention-replay',
    title: 'Retention as lag deadline & replay budget (backlog ÷ spare capacity)',
    category: 'Durability & Retention',
    teaser: 'Retention decides when unread data gets deleted and how long a rewind takes while live traffic keeps arriving.',
    definition: (
      <>
        Log retention (e.g., <span className="font-mono tabular-nums text-zinc-200">7 days</span>) is two operational
        contracts at once: the <strong>lag deadline</strong> before unread messages expire off disk, and the{' '}
        <strong>replay budget</strong> available to rewind a consumer group after a bug or outage.
      </>
    ),
    example: (
      <>
        Live traffic is <span className="font-mono tabular-nums text-zinc-200">60,000 msgs/s</span> and your consumer group
        has <span className="font-mono tabular-nums text-zinc-200">100,000 msgs/s</span> of total capacity, leaving{' '}
        <span className="font-mono tabular-nums text-zinc-200">40,000 msgs/s</span> of <strong>spare capacity</strong>.
        Replaying a <span className="font-mono tabular-nums text-zinc-200">24 h</span> backlog (
        <span className="font-mono tabular-nums text-zinc-200">5.18B</span> messages) while live traffic continues takes{' '}
        <span className="font-mono tabular-nums text-zinc-200">5.18B ÷ 40,000 = 36 hours</span>—1.5× longer than the window
        itself. Meanwhile, if a stalled consumer falls behind at rate{' '}
        <code className="font-mono text-zinc-200">a = 1 − μ/λ</code>, the oldest unread message ages linearly until it hits
        the <strong>retention cliff</strong> (<code className="font-mono text-zinc-200">retention ÷ a</code>), where disk
        cleanup deletes unread segments and triggers <code className="font-mono text-zinc-200">auto.offset.reset</code> (
        <code className="font-mono text-zinc-200">earliest</code> = huge duplicate wave;{' '}
        <code className="font-mono text-zinc-200">latest</code> = silent data gap).
      </>
    ),
    catchAtScale: (
      <>
        Shrinking retention to <span className="font-mono tabular-nums text-zinc-200">24 h</span> to save a few terabytes of
        cheap disk leaves zero margin for a weekend outage or a slow backfill. Alert on <strong>lag age</strong> as a
        fraction of retention (e.g., <span className="font-mono tabular-nums text-zinc-200">25%</span>), not raw message
        count, and use a temporary second consumer group when replaying large windows.
      </>
    ),
  },
];

const NAIVE = [
  {
    claim: '“Add consumers to catch up.”',
    why: 'In a partitioned log, every consumer beyond the partition count P sits completely idle because at most one consumer per group can read a given partition. Worse, if keys are skewed, one consumer owns the hot partition: average group utilisation looks calm at 40% while that single consumer is pinned at 300% and lag keeps climbing. Uber hit this exact wall with 1-second RPC handlers—serving 1,000 events/s required a 1,000-partition topic.',
  },
  {
    claim: '“Commit offsets automatically.”',
    why: 'enable.auto.commit commits whatever records poll() last returned on a 5-second timer—not the records your code actually finished processing. If you hand polled batches to an async thread pool and immediately call poll() again, a pod crash or OOM silently drops everything still queued in memory (accidental at-most-once delivery) while also scrambling per-key order.',
  },
  {
    claim: '“Retry until it works.”',
    why: 'One permanently bad message (corrupt payload, null currency) blocks its entire partition forever. Worse, a blocking retry loop stops calling poll(), which trips max.poll.interval.ms (default 5 min), evicts the consumer, triggers a group rebalance, and hands the same poison message to the next healthy consumer—walking the stall across the entire fleet. Cloudflare saw cascading restarts from a closely related stale-partition-state bug.',
  },
  {
    claim: '“acks=all means durable.”',
    why: 'acks=all only waits for whichever replicas are currently in the ISR (In-Sync Replicas). Under Kafka’s default min.insync.replicas=1, if two followers fall behind and drop out of the ISR, the ISR shrinks to just the leader—so acks=all silently behaves like acks=1 and loses acknowledged writes if that leader dies. True durability requires acks=all AND min.insync.replicas ≥ 2, which trades away write availability when the ISR shrinks.',
  },
  {
    claim: '“Retention is a storage cost knob.”',
    why: 'Retention is both your replay budget and the hard lag deadline before unread data is permanently deleted. If a broken consumer stays down longer than retention, the broker deletes unread segments and forces auto.offset.reset—either jumping to the end (silent data loss) or rewinding to the earliest surviving offset (massive duplicate wave, as in LinkedIn’s offset-reset incidents).',
  },
  {
    claim: '“Every rebalance is a short blip.”',
    why: 'Under the classic eager protocol, any consumer join or crash revokes all partitions from every healthy consumer in the group (a stop-the-world pause). On top of that, an abrupt pod crash leaves its partitions unread for session.timeout.ms (e.g., 45 s) before rebalancing even starts—and a rolling deploy of C pods can trigger up to C pauses in a row.',
  },
  {
    claim: '“Use Kafka because it’s the standard.”',
    why: 'For a 40-engineer SaaS running independent background jobs (invoices, emails, resizing), SQS or Pub/Sub plus a DLQ gives you per-message retries, automatic scaling with workers, zero rebalances, and zero brokers to patch. Kafka only earns its operational complexity when you genuinely need multi-group fan-out of the same stream, retention-backed replay, stream processing, or high-volume per-key ordering.',
  },
];

const TRADEOFFS = [
  {
    title: 'Delivery semantics = commit timing',
    mid: '“Kafka gives exactly-once.”',
    signal:
      'Commit-before-process is at-most-once (a crash silently loses up to one poll batch); commit-after-process is at-least-once (a crash redelivers up to one batch). Because offset commit and an external DB write cannot be atomic without a transaction (deferred to M19), default to commit-after plus idempotent writes (dedup key or conditional upsert) and bound the duplicate window with max.poll.records.',
  },
  {
    title: 'Throughput and ordering vs failure isolation (partitions)',
    mid: '“More partitions, more throughput.”',
    signal:
      'Partitions cap consumer parallelism and define per-key order, and the count can never be reduced. Too few caps throughput and lets one poison pill stall 1/P of traffic; too many inflates per-broker partition counts (slower failover, heavier controller load, longer rebalances). Size P from peak rate × per-msg cost ÷ target utilisation plus 2–4× headroom—or use a queue / consumer proxy (Uber) when slow per-message RPCs dominate.',
  },
  {
    title: 'Durability vs availability, and retention vs cost',
    mid: '“acks=all.”',
    signal:
      'acks=1 exposes up to follower-lag seconds of acknowledged writes on leader loss. acks=all with minISR=1 silently degrades to acks=1 the moment the ISR shrinks to the leader. acks=all with minISR=2 prevents loss, but rejects writes with NotEnoughReplicas when ISR < 2. State this explicitly as a per-topic CAP call, and price retention both in disk (bytes/s × RF × seconds) and in maximum survivable consumer outage.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Partition counts, rebalance storms and ISR shrink are the incidents; Uber moved from 1M to 12M msgs/s and hit partition-scaling and head-of-line blocking walls.',
  },
  {
    lens: 'Data / Infra',
    text: 'Retention is the replay budget, consumer lag is the freshness SLO of every downstream table, and lag must be read as age and trend, not as a count.',
  },
  {
    lens: 'SaaS',
    text: 'SQS or Pub/Sub plus a DLQ is the default; Kafka’s ops cost needs a replay, fan-out-to-many-groups or per-key-ordering requirement.',
  },
];

// ---------------------------------------------------------------------------
// CoreTab (exact order: Why This Exists → Follow One Event → Mental Model →
//          How the Mechanics Work → Naive Failures & 3 Trade-offs → Simulator)

function CoreTab() {
  return (
    <>
      <Section title="Why this exists">
        <div className="grid gap-3 md:grid-cols-3">
          {WHY_CARDS.map((c) => (
            <div key={c.label} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className={cn('text-sm font-medium', c.tone)}>{c.label}</p>
              <p className="mt-1 leading-relaxed text-zinc-300">{c.text}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Follow one event"
        lede="Trace order_512 from producer hash to durable leader append and post-process offset commit."
      >
        <div className="grid gap-2 md:grid-cols-4">
          {EVENT_STEPS.map((s, idx) => (
            <div key={s.step} className="relative rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] tabular-nums text-sky-400">
                  {s.step} · {s.title}
                </span>
                {idx < EVENT_STEPS.length - 1 && (
                  <ArrowRight className="hidden size-3.5 text-zinc-600 md:inline" />
                )}
              </div>
              <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-200">{s.tag}</p>
              <p className="mt-1.5 leading-relaxed text-zinc-400">{s.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="The mental model">
        <Prose>
          <p>
            A <strong>queue</strong> and a <strong>log</strong> both decouple a producer from a consumer in time, but they
            make opposite promises. Everything interesting follows from three facts: <strong>(1)</strong> an offset is a
            single number, so commit timing decides at-most-once vs at-least-once; <strong>(2)</strong> parallelism is
            capped by partition count, and partition count is hard to change later; <strong>(3)</strong> the log is a
            bounded buffer, so consumer lag has a deadline.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium" />
                <th className="px-3 py-2 font-medium">Queue (SQS, RabbitMQ classic, Service Bus)</th>
                <th className="px-3 py-2 font-medium">Log (Kafka, Kinesis, Event Hubs, Pulsar)</th>
              </tr>
            </thead>
            <tbody>
              {QUEUE_VS_LOG.map((r) => (
                <tr key={r.aspect} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.aspect}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.queue}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.log}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          {LENSES.map((l) => (
            <div key={l.lens} className="rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs">
              <p className="font-medium text-zinc-100">{l.lens}</p>
              <p className="mt-0.5 leading-relaxed text-zinc-400">{l.text}</p>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Scope: only the producer-visible consequence of replication (acks, ISR, min.insync.replicas, the loss window);
          leader failover and fencing are in <code className="font-mono">ddia-05-replication</code>. Changing partition
          count remaps <code className="font-mono">hash(key) % P</code> and breaks per-key ordering (
          <code className="font-mono">mastery-01-partitioning</code>). Exactly-once, transactions, compaction, CDC and the
          outbox are in <code className="font-mono">mastery-17</code> /{' '}
          <code className="font-mono">mastery-19-stream-processing</code>.
        </p>
      </Section>

      <Section
        title="How the mechanics work"
        lede="Filter by topic and expand any card for a plain-English definition, a concrete example with numbers, and what breaks at scale."
      >
        <MechanicsDeck />
      </Section>

      <Section title="Why naive solutions fail at scale">
        <ol className="space-y-2">
          {NAIVE.map((n, i) => (
            <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm">
              <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{i + 1}</span>
              <div>
                <p className="font-medium text-zinc-100">{n.claim}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{n.why}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="The 3 trade-offs interviewers actually probe">
        <div className="grid gap-3 md:grid-cols-3">
          {TRADEOFFS.map((t) => (
            <div key={t.title} className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 text-xs">
              <p className="text-sm font-medium text-zinc-100">{t.title}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">
                <span className="text-zinc-500">Mid-level: </span>
                {t.mid}
              </p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-violet-300">Senior/Staff signal: </span>
                {t.signal}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Break it: Log Lab"
        lede="Run one of the 60-second missions or presets, then adjust controls to watch lag age, the retention cliff, and per-consumer load bars."
      >
        <Simulator />
      </Section>
    </>
  );
}

function MechanicsDeck() {
  const [category, setCategory] = useState<MechanicCategory>('All');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({ 'log-vs-queue': true });

  const visible = category === 'All' ? MECHANICS : MECHANICS.filter((m) => m.category === category);
  const allOpen = visible.length > 0 && visible.every((m) => openIds[m.id]);

  const toggleCard = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAllVisible = () => {
    setOpenIds((prev) => {
      const next = { ...prev };
      for (const m of visible) next[m.id] = !allOpen;
      return next;
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {MECHANIC_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              aria-pressed={category === cat}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs transition-colors',
                category === cat
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-200'
                  : 'border-zinc-800 bg-zinc-900/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
              )}
            >
              {cat}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={toggleAllVisible}
          className="text-xs text-zinc-400 transition-colors hover:text-zinc-200"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="space-y-2">
        {visible.map((m) => {
          const isOpen = !!openIds[m.id];
          return (
            <div key={m.id} className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <button
                type="button"
                onClick={() => toggleCard(m.id)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-900/70"
              >
                <div className="flex min-w-0 items-start gap-2">
                  {isOpen ? (
                    <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-sky-400" />
                  ) : (
                    <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-100">{m.title}</p>
                    {!isOpen && <p className="mt-0.5 text-xs text-zinc-500">{m.teaser}</p>}
                  </div>
                </div>
                <span className="shrink-0 rounded border border-zinc-800 bg-zinc-950/60 px-2 py-0.5 text-[10px] text-zinc-400">
                  {m.category}
                </span>
              </button>

              {isOpen && (
                <div className="grid gap-3 border-t border-zinc-800/80 px-3.5 py-3 text-xs md:grid-cols-3">
                  <div>
                    <p className="font-medium text-sky-300">Plain-English definition</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.definition}</p>
                  </div>
                  <div>
                    <p className="font-medium text-emerald-300">How it works (concrete example)</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.example}</p>
                  </div>
                  <div>
                    <p className="font-medium text-amber-300">The catch at scale</p>
                    <p className="mt-1 leading-relaxed text-zinc-300">{m.catchAtScale}</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CloudTab

function CloudTab() {
  return (
    <>
      <Section
        title="Queues and logs across clouds and open source"
        lede="Filter by provider or category (Queue / Log), sort by ops ease or latency, and expand rows for real-world gotchas."
      >
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3.5 text-xs">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-zinc-100">
            <Compass className="size-3.5 text-emerald-400" /> Rule of thumb
          </p>
          <ul className="space-y-1.5 text-zinc-300">
            <li className="flex gap-2">
              <span className="font-mono text-emerald-400">1.</span>
              <span>
                <strong>Simple async task queues → SQS / Pub/Sub + DLQ:</strong> when workers only run independent jobs
                (emails, thumbnails, webhooks) without replay or multi-group fan-out, skip Kafka’s partitions,{' '}
                <HintTerm hint="Stop-the-world or incremental partition reassignment pause triggered whenever a consumer crashes, joins, or deploys.">
                  rebalance pauses
                </HintTerm>
                , and broker ops.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-emerald-400">2.</span>
              <span>
                <strong>Replay or multiple independent consumers → Kafka / Kinesis / Event Hubs:</strong> pick a
                partitioned log when several teams read the same event stream at their own pace, when downstream indexes
                must rewind and rebuild, or when strict per-key ordering at high volume is required.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-emerald-400">3.</span>
              <span>
                <strong>Safe Kafka baseline:</strong> always pair <code className="font-mono text-zinc-200">acks=all</code>{' '}
                with <code className="font-mono text-zinc-200">min.insync.replicas ≥ 2</code> (so a shrinking{' '}
                <HintTerm hint="In-Sync Replicas: the set of followers caught up with the partition leader within replica.lag.time.max.ms (default 30 s).">
                  ISR
                </HintTerm>{' '}
                rejects writes instead of silently losing them), commit offsets explicitly <em>after</em> idempotent side
                effects succeed, and route any{' '}
                <HintTerm hint="A malformed or permanently failing message that stalls its partition unless capped by retries and parked in a dead-letter topic.">
                  poison pill
                </HintTerm>{' '}
                to a DLQ.
              </span>
            </li>
          </ul>
        </div>

        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where queue and log failure modes reappear in AI/LLM infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up</th>
              </tr>
            </thead>
            <tbody>
              {aiRows.map((r) => (
                <tr key={r.concept} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium whitespace-nowrap text-zinc-100">{r.concept}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-300">{r.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// CritiqueTab

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-218"
      lede={
        <>
          An order-event pipeline headed for approval. Find the four sentences a Staff reviewer would block it on — watch
          for <HintTerm hint="In-Sync Replicas: followers caught up with the leader. With min.insync.replicas=1, acks=all degrades to acks=1 when the ISR shrinks to 1.">ISR</HintTerm>{' '}
          durability traps, auto-commit data loss,{' '}
          <HintTerm hint="A permanently failing record that blocks its partition and triggers max.poll.interval.ms evictions across consumers if retried forever.">
            poison pills
          </HintTerm>{' '}
          causing repeated{' '}
          <HintTerm hint="Time partitions sit unassigned while the consumer group re-elects owners after an eviction or crash.">
            rebalance pauses
          </HintTerm>
          , and impossible retention budgets.
        </>
      }
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// DrillsTab

function DrillsTab() {
  return (
    <>
      <Section title="Quick check">
        <ExerciseCard exercise={mcq} />
      </Section>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 800, 56, 36, 60k.">
        <ExerciseCard exercise={estimate} />
      </Section>
      <Section title="Defend your answer" lede="Write your answer first, then score yourself against the rubric.">
        {drills.map((d) => (
          <ExerciseCard key={d.id} exercise={d} />
        ))}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------
// BlogsTab

function BlogsTab() {
  return (
    <>
      <Section title="Verified reading room" lede={`URLs were loaded on ${READING_VERIFIED_ON}; caveats are noted per link.`}>
        <ol className="space-y-3">
          {readings.map((r, i) => (
            <ReadingCard key={r.url} reading={r} index={i + 1} />
          ))}
        </ol>
      </Section>
      <Section title="Supplementary">
        <ul className="space-y-3">
          {supplementaryReadings.map((r) => (
            <ReadingCard key={r.url} reading={r} />
          ))}
        </ul>
      </Section>
    </>
  );
}

function ReadingCard({ reading, index }: { reading: Reading; index?: number }) {
  return (
    <li className="list-none rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-start gap-3">
        {index !== undefined && <span className="font-mono text-xs leading-5 tabular-nums text-zinc-600">{index}</span>}
        <div className="min-w-0 flex-1">
          <a
            href={reading.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-300 hover:text-sky-200"
          >
            {reading.title}
            <ExternalLink className="size-3.5 opacity-70" />
          </a>
          <p className="text-[11px] text-zinc-500">{reading.source}</p>
          <p className="mt-0.5 font-mono text-[10px] break-all text-zinc-600">{reading.url}</p>
          {reading.extra && (
            <a
              href={reading.extra.url}
              target="_blank"
              rel="noreferrer"
              className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
            >
              {reading.extra.label}
              <ExternalLink className="size-3 opacity-70" />
            </a>
          )}
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="text-zinc-500">Takeaway: </span>
            {reading.takeaway}
          </p>
          {reading.note && <p className="mt-1 text-[11px] leading-relaxed text-amber-300/80">{reading.note}</p>}
        </div>
      </div>
    </li>
  );
}
