import { ExternalLink } from 'lucide-react';
import { DesignDocCritique, ExerciseCard, TradeoffMatrix } from '@/components/lab';
import { Prose, Section } from '@/components/ui/Section';
import { Tabs } from '@/components/ui/Tabs';
import { Simulator } from './Simulator';
import {
  READING_VERIFIED_ON,
  aiRows,
  criteria,
  decoys,
  doc,
  drills,
  estimate,
  flaws,
  matrixFootnote,
  options,
  readings,
  supplementaryReading,
  type Reading,
} from './data';

export default function ReplicationTopologiesChapter() {
  return (
    <Tabs
      storageKey="ddia-06-replication"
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

const TOPOLOGIES = [
  {
    name: 'Single-leader',
    who: 'One node per partition',
    buy: 'No write conflicts; simple ordering',
    pay: 'Write latency for remote clients; failover window; lost tail of async writes',
  },
  {
    name: 'Multi-leader',
    who: 'One leader per region/device',
    buy: 'Local write latency; region-independent write availability',
    pay: 'Concurrent writes conflict, and every resolution strategy is either lossy or pushes merge logic into the app',
  },
  {
    name: 'Leaderless',
    who: 'Any W of N replicas',
    buy: 'No failover at all; tunable latency and consistency per request',
    pay: 'Quorums are not linearizable; repair is your job; tail latency is the W-th slowest replica',
  },
];

const NAIVE = [
  {
    claim: '“Just make it synchronous.”',
    why: 'Synchronous replication to all followers makes availability the product of every replica’s availability, and makes write p99 the max of N latencies. At N=3 with a 1% per-replica tail, about 3% of writes hit the tail. Cross-region sync adds a full RTT (70–150 ms) to every commit.',
  },
  {
    claim: '“Async + automatic failover.”',
    why: 'Failover promotes a follower that is missing the last lag × write_rate writes. Those writes are either lost or come back as conflicts when the old leader rejoins (GitHub 2018: 954 un-replicated writes on one cluster, 24h11m of degradation). Aggressive timeouts trigger false failovers during GC pauses or gray network failures (Cloudflare 2020).',
  },
  {
    claim: '“Active-active with last-write-wins.”',
    why: 'LWW is silent data loss by design. The conflict window equals replication lag, and lag balloons exactly when you need it least: during failover, partitions and hot-key bursts. Clock skew turns causally ordered writes into lost writes.',
  },
  {
    claim: '“W + R > N, so we’re strongly consistent.”',
    why: 'This is false under sloppy quorums, concurrent writes, partially failed writes that are never rolled back, and reads that race with read repair. LOCAL_QUORUM only overlaps within one region.',
  },
  {
    claim: '“Repair will catch up.”',
    why: 'Read repair only fixes keys that get read. Without scheduled anti-entropy, cold keys drift, and tombstones older than the GC grace period resurrect deleted data.',
  },
];

const TRADEOFFS = [
  {
    title: 'Durability vs. write latency (and where the ack waits)',
    body: 'Sync vs. semi-sync vs. async; W in a quorum; which failure domains the acks span.',
    signal: '“W=2 is meaningless if both acks can come from the same AZ. Ack placement matters more than ack count.”',
  },
  {
    title: 'Availability under partition vs. the guarantee you advertised',
    body: 'Failover timeouts, fencing, sloppy quorums, multi-leader acceptance during partition.',
    signal:
      'Naming the exact guarantee lost (linearizability, read-your-writes, uniqueness invariants) and the blast radius in writes/second × seconds.',
  },
  {
    title: 'Conflict semantics vs. application complexity',
    body: 'LWW (lossy) vs. siblings/version vectors (app merges) vs. CRDTs (only for mergeable types) vs. avoiding conflicts via per-key home region.',
    signal: '“Invariants like stock ≥ 0 or unique usernames can’t be merged after the fact. They need a single owner or consensus.”',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            Replication keeps a copy of the same data on several machines. Copying bytes is the easy part. The hard part
            is deciding <strong>who is allowed to accept a write, when that write counts as durable, and what a reader
            is allowed to see</strong> while copies disagree. Copies always disagree for some window, caused by network
            delay, apply queues, failed nodes or partitions. The three topologies are three answers to “who accepts
            writes”:
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Topology</th>
                <th className="px-3 py-2 font-medium">Who accepts writes</th>
                <th className="px-3 py-2 font-medium">What you buy</th>
                <th className="px-3 py-2 font-medium">What you pay</th>
              </tr>
            </thead>
            <tbody>
              {TOPOLOGIES.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 last:border-0">
                  <td className="px-3 py-2 font-medium whitespace-nowrap text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.who}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{r.buy}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.pay}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Prose>
          <p>
            The 2nd edition explicitly treats <strong>offline-first clients and sync engines</strong> (mobile apps,
            collaborative editors) as multi-leader replication where each device is a leader. That is why CRDTs and
            operational transforms sit in this chapter.
          </p>
        </Prose>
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
              <p className="mt-1 leading-relaxed text-zinc-400">{t.body}</p>
              <p className="mt-2 leading-relaxed text-zinc-300">
                <span className="text-violet-300">Senior signal: </span>
                {t.signal}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="Break it: Topology Switchboard"
        lede="Start with a preset, then switch topology and watch the same failure play out differently. All constants are indicative."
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
        title="Replicated stores across clouds"
        lede="Filter by provider or replication model, sort by RPO or failover time, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where this chapter’s concepts reappear in AI/LLM infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up in AI/LLM infra</th>
                <th className="px-3 py-2 font-medium">Senior-level gotcha</th>
              </tr>
            </thead>
            <tbody>
              {aiRows.map((r) => (
                <tr key={r.concept} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.concept}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-300">{r.where}</td>
                  <td className="px-3 py-2 leading-relaxed text-zinc-400">{r.gotcha}</td>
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
      title="Review RFC-2291"
      lede="An active-active proposal that already has two approvals. Find the four things a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey="ddia-06-replication-rfc-2291" />
      <details className="rounded-md border border-zinc-800 px-3 py-2 text-xs">
        <summary className="cursor-pointer text-zinc-400 select-none hover:text-zinc-200">
          Decoys: plausible sentences that are not blocking flaws
        </summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-zinc-400">
          {decoys.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </details>
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section
        title="Back-of-the-envelope"
        lede="Answers validate as you type. Accepts 240, 2.4e2, 12.4k, $12,442, 2.97%."
      >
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
      <Section title="Verified reading room" lede={`All URLs were fetched and verified on ${READING_VERIFIED_ON}.`}>
        <ol className="space-y-3">
          {readings.map((r, i) => (
            <ReadingCard key={r.url} reading={r} index={i + 1} />
          ))}
        </ol>
      </Section>
      <Section title="Simulator math source">
        <ul>
          <ReadingCard reading={supplementaryReading} />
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
          {reading.note && <p className="font-mono text-[10px] break-all text-zinc-600">{reading.note}</p>}
          <p className="mt-2 text-xs leading-relaxed text-zinc-300">
            <span className="text-zinc-500">Takeaway: </span>
            {reading.takeaway}
          </p>
        </div>
      </div>
    </li>
  );
}
