import { ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { Simulator } from './Simulator';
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

const NAIVE = [
  {
    claim: '“Add consumers to catch up.”',
    why: 'In a log, consumers beyond P sit idle, and with skewed keys one consumer owns the hot partition: the group looks 40% utilised while one consumer is at 300% and lag grows. Uber hit this with 1-second RPC handlers: serving 1,000 events/s needed a 1,000-partition topic.',
  },
  {
    claim: '“Commit offsets automatically.”',
    why: 'enable.auto.commit commits what poll() returned, not what you finished. Hand records to a thread pool and a crash loses everything that was in flight (silent at-most-once).',
  },
  {
    claim: '“Retry until it works.”',
    why: 'A message that can never succeed (bad schema, null field) blocks its partition forever, and a blocking retry loop that does not call poll() exceeds max.poll.interval.ms, evicts the consumer, and the poison message walks to the next consumer in the group. Cloudflare saw cascading restarts from a related stale-state bug.',
  },
  {
    claim: '“acks=all means durable.”',
    why: 'acks=all waits for the in-sync replicas. With min.insync.replicas=1 (the default) and an ISR that has shrunk to the leader, it behaves like acks=1. Durability needs acks=all and min.insync.replicas ≥ 2, and you pay with write availability when the ISR shrinks.',
  },
  {
    claim: '“Retention is a storage cost knob.”',
    why: 'Retention is the replay budget and the lag deadline. If a consumer is down longer than retention, unread data is deleted and the consumer resets by auto.offset.reset to duplicates or to a silent gap (LinkedIn’s offset-reset incidents).',
  },
  {
    claim: '“Every rebalance is a short blip.”',
    why: 'Eager rebalancing revokes all partitions from all consumers (stop-the-world). A crashed consumer costs session.timeout.ms of dead partitions before the rebalance even starts. A rolling deploy of C pods can trigger up to C rebalances.',
  },
  {
    claim: '“Use Kafka because it’s the standard.”',
    why: 'For a 40-engineer SaaS with independent workers, SQS + DLQ has no partitions, no rebalances, no offsets, per-message retry and 0 brokers to patch. Kafka earns its cost only with replay, multi-group fan-out of the same stream, stream joins or strict per-key ordering at high volume.',
  },
];

const TRADEOFFS = [
  {
    title: 'Delivery semantics = commit timing',
    mid: '“Kafka gives exactly-once.”',
    signal:
      'Commit-before-process is at-most-once (loses up to a batch on crash), commit-after is at-least-once (duplicates up to a batch), so consumers must be idempotent (dedup key or conditional write). Offset commit and side effect cannot be atomic without a transaction (deferred to M19); size the duplicate window from max.poll.records.',
  },
  {
    title: 'Throughput and ordering vs failure isolation (partitions)',
    mid: '“More partitions, more throughput.”',
    signal:
      'Partitions bound consumer parallelism and per-key order; too few caps scale and makes a poison pill stall 1/P of the stream; too many raises per-broker partition count (recovery time, controller load, end-to-end latency, rebalance duration); the count cannot be reduced. Pick P from R × cost / target utilisation plus 2–4× headroom, and know that a queue or a consumer proxy removes the cap for per-message-latency-bound work (Uber).',
  },
  {
    title: 'Durability vs availability, and retention vs cost',
    mid: '“acks=all.”',
    signal:
      'acks=1: loss window = follower lag. acks=all with minISR=1: same as acks=1 once the ISR is the leader. acks=all with minISR=2: zero loss, but produce is rejected with NotEnoughReplicas when the ISR < 2. State it as a CAP-style choice per topic, and price retention as bytes/s × RF × seconds and as the maximum outage a consumer can survive.',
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

function CoreTab() {
  return (
    <>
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
          leader failover and fencing are B1. Changing partition count remaps hash(key) % P and breaks per-key ordering
          (M01). Exactly-once, transactions, compaction, CDC and the outbox are M17 / M19.
        </p>
      </Section>

      <Section title="Why naive solutions fail at scale">
        <ol className="space-y-2">
          {NAIVE.map((n, i) => (
            <li key={n.claim} className="flex gap-3 rounded-md border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-sm">
              <span className="font-mono text-xs leading-5 text-zinc-600">{i + 1}</span>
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
        lede="Start with a preset, then change one control and watch lag age, the retention cliff and the per-consumer bars. Try C > P, then switch Model to Queue in Advanced."
      >
        <Simulator />
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------

function CloudTab() {
  return (
    <>
      <Section
        title="Queues and logs across clouds and open source"
        lede="Filter by provider or category (Queue / Log), sort by ops ease or latency, expand rows for the quirks."
      >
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

function CritiqueTab() {
  return (
    <Section
      title="Review RFC-218"
      lede="An order-event pipeline headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------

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
        {index !== undefined && <span className="font-mono text-xs leading-5 text-zinc-600">{index}</span>}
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
