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
  supplementaryReading,
  type Reading,
} from './data';

export default function PartitioningChapter() {
  return (
    <Tabs
      storageKey="mastery-01-partitioning"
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

const SCHEMES = [
  {
    name: 'hash(key) mod N',
    placement: 'Arithmetic over node count',
    buy: 'Trivial routing, uniform for uniform keys',
    pay: 'Changing N remaps ≈ 1 − 1/N′ of keys',
  },
  {
    name: 'Key-range',
    placement: 'Sorted boundaries',
    buy: 'Efficient range scans, natural split/merge',
    pay: 'Sequential keys (time, auto-increment) make the last range permanently hot',
  },
  {
    name: 'Consistent hashing (+ vnodes)',
    placement: 'Tokens on a ring',
    buy: 'Adding a node moves ≈ 1/N′ of keys',
    pay: 'Range scans scatter; few tokens = lumpy ownership; one node dying dumps its arcs on neighbours',
  },
  {
    name: 'Fixed logical partitions (P ≫ N)',
    placement: 'hash(key) mod P, directory maps partition → node',
    buy: 'Moves whole partitions, never re-hashes; P chosen once',
    pay: 'P is hard to change later; partition size grows with data',
  },
  {
    name: 'Directory / entity-based (tenant, workspace)',
    placement: 'Lookup table',
    buy: 'Co-locates a tenant’s data; transactions stay single-shard',
    pay: 'The whale tenant; the directory itself becomes a critical dependency',
  },
];

const NAIVE = [
  {
    claim: '“Hash mod N, we’ll add nodes later.”',
    why: '16 → 24 hosts keeps only keys where h mod 16 = h mod 24 (1/3 of them). In a cache tier that is a 67% cold-miss wave (stampede mechanics: M03). In a database it’s a full rewrite while serving traffic.',
  },
  {
    claim: '“More shards fix hot spots.”',
    why: 'Adding shards lowers the mean load. The hottest key’s load does not change. DynamoDB’s own design caps a single partition (≈1,000 WCU / 3,000 RCU), and split-for-heat can isolate one item but never divide it.',
  },
  {
    claim: '“Range partition by time, it’s great for scans.”',
    why: 'Every write targets the newest range. Auto-split moves the boundary, and the next second of writes lands on the new last range again (DynamoDB calls it a “line of heat” and declines to split it).',
  },
  {
    claim: '“Shard by tenant, done.”',
    why: 'Tenant sizes follow a power law. One tenant at 30% of traffic can’t fit any single shard, and splitting it breaks the “single-shard transaction per tenant” property you sharded for.',
  },
  {
    claim: '“Add a global secondary index for the other access pattern.”',
    why: 'A global index is a second partitioned table keyed by the indexed attribute. Low-cardinality attributes (creator_id, status, country) make it the hot spot, it’s updated asynchronously, and in DynamoDB a throttled GSI back-pressures writes to the base table.',
  },
  {
    claim: '“Consistent hashing is balanced.”',
    why: 'With one token per node, max/mean ownership is ~ln N-ish lumpy, and a failed node’s entire arc goes to one successor, doubling its load.',
  },
];

const TRADEOFFS = [
  {
    title: 'Scan locality vs. load uniformity',
    body: 'Range keys give cheap ordered scans and hot tails; hashed keys give uniform load and N-way scatter-gather for every range query.',
    signal:
      'Composite keys (hash(entity) + time) that are uniform across entities but sorted within one, and naming the query that pays the fan-out.',
  },
  {
    title: 'Rebalance blast radius vs. operational simplicity',
    body: 'mod-N vs fixed logical partitions vs dynamic split/merge; how many bytes move, how many nodes participate, how long the stale routing map misroutes.',
    signal:
      '“Pick logical partitions ≫ nodes up front (Notion: 480 logical over 32 physical), throttle migration bandwidth against p99, and treat the routing map as versioned config.”',
  },
  {
    title: 'Hot-key mitigation vs. read/write amplification',
    body: 'Salting divides writes by k and multiplies the reads of that key by k; split-for-heat stops at one key; tenant sub-partitioning breaks tenant-local transactions.',
    signal:
      'Detect hot keys continuously (sampled top-k), apply mitigation per key rather than globally, and pick write-salting for write-hot keys and caching/replicas (M03/B2) for read-hot keys.',
  },
];

const LENSES = [
  {
    lens: 'FAANG',
    text: 'A celebrity key at 1M QPS pins one shard. The answer is salting/splitting and adaptive capacity, not “add shards”.',
  },
  {
    lens: 'Data / Infra',
    text: 'Time-range keys make “now” the permanent hot partition, and global secondary indexes are their own (hot, async) partitioned table.',
  },
  {
    lens: 'SaaS',
    text: 'Shard by tenant_id and the whale tenant outgrows its shard; a bigger Postgres box often beats sharding below a few TB.',
  },
];

function CoreTab() {
  return (
    <>
      <Section title="The mental model">
        <Prose>
          <p>
            Partitioning answers two questions for every request: <strong>which partition owns this key</strong> (the
            placement function) and <strong>which machine currently hosts that partition</strong> (the routing map). Get
            the first wrong and load is skewed forever. Get the second wrong and every capacity change turns into a mass
            data migration. A partitioned system is only as fast as its <strong>hottest partition</strong>, not its
            average one, and the smallest thing you can move or split is <strong>one key</strong>.
          </p>
        </Prose>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Scheme</th>
                <th className="px-3 py-2 font-medium">Placement</th>
                <th className="px-3 py-2 font-medium">Buys you</th>
                <th className="px-3 py-2 font-medium">Costs you</th>
              </tr>
            </thead>
            <tbody>
              {SCHEMES.map((r) => (
                <tr key={r.name} className="border-b border-zinc-800/60 align-top last:border-0">
                  <td className="px-3 py-2 font-medium text-zinc-100">{r.name}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.placement}</td>
                  <td className="px-3 py-2 text-emerald-300/90">{r.buy}</td>
                  <td className="px-3 py-2 text-zinc-300">{r.pay}</td>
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
          Scope: how load and data spread across partitions. How copies are kept (replica counts, quorums, failover, “a
          hot key is hot on every replica”) is in B1/B2; cache stampedes are M03; membership and gossip are M02.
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
        title="Break it: Shard Ring Lab"
        lede="Start with a preset, then change one control and watch max/mean load and keys moved. Try Consistent hash with V = 1 in Advanced and kill a shard to watch its whole arc land on one successor."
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
        title="Partitioning across clouds and open source"
        lede="Filter by provider or category, sort by resharding or ops burden, expand rows for the quirks."
      >
        <TradeoffMatrix criteria={criteria} options={options} footnote={matrixFootnote} />
      </Section>

      <Section title="AI-systems angle" lede="Where this chapter’s concepts reappear in AI/LLM infrastructure.">
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-3 py-2 font-medium">Concept</th>
                <th className="px-3 py-2 font-medium">Where it shows up</th>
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
      title="Review RFC-217"
      lede="A sharding proposal headed for approval. Find the four sentences a Staff reviewer would block it on."
    >
      <DesignDocCritique doc={doc} flaws={flaws} storageKey="mastery-01-partitioning-rfc217" />
    </Section>
  );
}

// ---------------------------------------------------------------------------

function DrillsTab() {
  return (
    <>
      <Section title="Back-of-the-envelope" lede="Answers validate as you type. Accepts 12, 1.2e1, 11.5, 45.">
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
