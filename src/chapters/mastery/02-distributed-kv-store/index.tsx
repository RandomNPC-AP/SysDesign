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
  options,
  readings,
  supplementaryReadings,
  type Reading,
} from './data';

const CHAPTER_ID = 'mastery-02-distributed-kv-store';

export default function DistributedKvStoreChapter() {
  return (
    <Tabs
      storageKey={CHAPTER_ID}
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

const MECHANISMS = [
  {
    name: 'Failure detector (heartbeat timeout, phi threshold Φ)',
    decides: '“Is node X alive?”',
    aggressive: 'GC pauses and network blips evict healthy nodes; flapping',
    conservative: 'Requests keep going to a dead node; slow failover',
  },
  {
    name: 'Membership change (add / remove / replace)',
    decides: '“Who owns range R?”',
    aggressive: 'Every suspicion moves terabytes',
    conservative: 'A dead node’s ranges stay at RF−1 for days',
  },
  {
    name: 'Gossip (fan-out f, interval I)',
    decides: '“How fast does everyone agree?”',
    aggressive: 'Bandwidth grows with N × f; full-state digests get large',
    conservative: 'Different nodes route by different views for many rounds',
  },
  {
    name: 'Bootstrap / replace streaming (throttle)',
    decides: '“How fast do new bytes land?”',
    aggressive: 'Donor nodes’ client p99 explodes',
    conservative: 'Joining or replacing takes days; capacity arrives too late',
  },
  {
    name: 'Anti-entropy (Merkle tree depth)',
    decides: '“How precisely do we find divergence?”',
    aggressive: 'Tree memory and build cost',
    conservative: 'One divergent key streams a whole coarse leaf (overstreaming)',
  },
];

const NAIVE = [
  {
    claim: '“A node that misses 2 heartbeats is dead.”',
    why: 'A fixed timeout ignores the link’s actual jitter (cross-AZ vs same-rack) and a 10 s stop-the-world GC pause looks exactly like a crash. Phi-accrual outputs a suspicion level from the observed inter-arrival distribution instead, and the threshold becomes a tunable trade-off.',
  },
  {
    claim: '“When we detect a failure, re-replicate immediately.”',
    why: 'Detection is probabilistic; data movement is expensive and slow. Conflating suspect (route around it, hint writes: B2) with remove (re-own its ranges, stream its data) turns every false positive into a multi-TB streaming event. Dynamo-family systems keep permanent membership changes explicit and slow.',
  },
  {
    claim: '“The observer is always healthy.”',
    why: 'A paused or overloaded observer sees every peer as late. Without local-health awareness (Lifeguard; Cassandra’s local-pause guard) one sick node can accuse the whole cluster.',
  },
  {
    claim: '“We’ll add nodes when we need capacity.”',
    why: 'A new node must receive ≈ total data / (N+1) before it serves reads. At 2–16 TB per node and tens of MB/s per stream, that is hours to days, during which donors pay a streaming tax on their own p99. Bigtable, which moves no data on scale-out, still documents up to ~20 minutes under load before new nodes help.',
  },
  {
    claim: '“Denser nodes are cheaper.”',
    why: 'Fewer, fuller nodes cut the bill, and they lengthen the replace window (data per node / rebuild rate) during which some ranges sit at RF−1, and they leave no free disk for compaction and streaming.',
  },
  {
    claim: '“Gossip is free.”',
    why: 'Convergence takes ≈ log₁₊f N + ln N / f rounds. Per-node bandwidth grows with f × N × digest size, so a 5,000-node ring with full-state digests spends real bandwidth just agreeing on membership.',
  },
];

const TRADEOFFS = [
  {
    title: 'Detection speed vs false-positive cost',
    mid: '“Heartbeat every second, timeout 5 s.”',
    signal:
      'Phi-accrual per link, separate thresholds for suspect (cheap, routing only) and evict (expensive, operator or long timeout), local-health awareness for the observer, and “time to detect” = threshold time + gossip dissemination time.',
  },
  {
    title: 'Time-to-capacity vs client p99 during movement',
    mid: '“Add nodes, the system rebalances.”',
    signal:
      'Bytes to move ÷ (streams × per-stream throttle), donor-side streaming tax on p99, one-node-at-a-time joins, zero-copy streaming, and scaling before the peak because capacity arrives hours late.',
  },
  {
    title: 'Build vs buy, with numbers',
    mid: '“Build it, we need control” or “DynamoDB, it’s managed.”',
    signal:
      'Per-month request + storage cost vs nodes × instance + cross-AZ replication traffic + on-call headcount; item-size limits (400 KB / 1 MB / 512 MB); what you must own forever (membership, bootstrap, repair, upgrades); and an abstraction layer (Netflix KV DAL) that keeps the backend swappable.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'Request routers, automatic partition movement and per-tenant fairness on shared storage nodes; the control plane matters more than the data structure.',
  },
  {
    lens: 'Data / Infra',
    text: 'Bootstrapping a node streams terabytes; throttle it too low and joining takes days, too high and client p99 suffers.',
  },
  {
    lens: 'SaaS',
    text: 'The right answer is usually “use DynamoDB / Redis / Keyspaces”; the skill is justifying build vs buy with numbers.',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            A distributed KV store is easy to draw: hash the key, store it on RF nodes, read a quorum. It is hard to{' '}
            <strong>operate</strong>, because nodes join, leave, pause and fail all the time. The real design is the{' '}
            <strong>control plane</strong>: who is in the cluster, who is alive, who owns which range, and how bytes move
            when that changes. Every one of those decisions trades <strong>speed of reaction</strong> against{' '}
            <strong>cost of being wrong</strong>.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Mechanism</th>
                <th className="px-3 py-2 font-medium">What it decides</th>
                <th className="px-3 py-2 font-medium">Too aggressive</th>
                <th className="px-3 py-2 font-medium">Too conservative</th>
              </tr>
            </thead>
            <tbody>
              {MECHANISMS.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.decides}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.aggressive}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.conservative}</td>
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
          Scope: membership, failure detection, gossip, and how bytes physically move. W/R/N quorums, hinted handoff,
          sloppy quorums, tombstones and LWW are in B2; placement schemes, vnode balance and hot keys are in M01;
          consensus internals are M15 and compaction internals M13.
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
        title="Break it: Gossip Ring Lab"
        lede="Start with a preset, then change one control and watch false suspicions, time to join and client p99. In Advanced, set N_g to 2,000 with fan-out 1, then raise fan-out to 4 and watch rounds fall while per-node gossip bandwidth rises."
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
        title="Operating a KV fleet across clouds and open source"
        lede="Filter by provider or category, sort by elasticity or ops burden, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where this chapter’s control-plane problems reappear in AI/LLM infrastructure.">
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
      title="Review RFC-088"
      lede="An in-house KV store proposal headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey={`${CHAPTER_ID}-rfc088`} />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 32, 2.6, 185k, $110,220.">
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
      <Section title="Verified reading room" lede={`All URLs were verified on ${READING_VERIFIED_ON}.`}>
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
        </div>
      </div>
    </li>
  );
}
